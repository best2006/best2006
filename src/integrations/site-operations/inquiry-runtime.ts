import brandConfigJson from "../../../site-config/brand.json" with { type: "json" };
import {
	DEFAULT_INQUIRY_RATE_LIMIT_POLICY,
	createPublicSubjectDirectory,
	type InquiryRateLimitPolicy,
} from "../../lib/content/inquiry/adapters.ts";
import type {
	InquiryDependencies,
	InquiryNotificationResult,
	InquiryNotificationStatus,
	InquiryNotifier,
	InquiryRateLimitInput,
	InquiryRateLimiter,
	InquiryRateLimitResult,
	InquirySubmissionRecord,
	InquirySubmissionStore,
	PublicSubjectDirectory,
} from "../../lib/content/inquiry/contracts.ts";
import { SITE_CONFIG_KEY } from "../../plugins/site-operations/constants.ts";
import {
	markInquiryNotificationStatus,
	saveInquiryWithAudit,
} from "../../plugins/site-operations/inquiries.ts";
import type {
	InquiryAuditRecord,
	InquiryNotificationRecord,
	RateLimitBucket,
	SiteOperationsRepository,
} from "../../plugins/site-operations/types.ts";

const brandConfig = brandConfigJson as unknown as {
	readonly legal?: { readonly privacyPolicyVersion?: string };
};

const FALLBACK_POLICY_VERSION = "placeholder-policy-v1";
const RATE_LIMIT_CAS_ATTEMPTS = 12;
const RATE_LIMIT_CLEANUP_BATCH = 25;
export const DEFAULT_INTERNAL_NOTIFICATION_TARGET = "internal:admin-inbox";

function configuredBrandPolicyVersion(): string {
	const configured = brandConfig.legal?.privacyPolicyVersion?.trim();
	return configured && configured.length <= 100 ? configured : FALLBACK_POLICY_VERSION;
}

/**
 * Consent policy versions accepted by the public inquiry API: the site brand
 * policy version plus the verified enterprise site-config policy version once
 * the controlled site initialization has stored one.
 */
export async function resolveAcceptedConsentVersions(
	repository?: Pick<SiteOperationsRepository, "siteConfig">,
): Promise<string[]> {
	const versions: string[] = [configuredBrandPolicyVersion()];
	if (repository) {
		const config = await repository.siteConfig.get(SITE_CONFIG_KEY);
		if (
			config &&
			config.status === "verified" &&
			typeof config.privacyPolicyVersion === "string"
		) {
			const version = config.privacyPolicyVersion.trim();
			if (version.length > 0 && version.length <= 100 && !versions.includes(version)) {
				versions.push(version);
			}
		}
	}
	return versions;
}

/**
 * Durable inquiry submission store backed by EmDash plugin storage.
 * Every submission is written together with its append-only submission audit;
 * duplicate ids are rejected with a conflict instead of overwriting.
 */
export class DurableInquiryStore implements InquirySubmissionStore {
	readonly #repository: SiteOperationsRepository;
	readonly #now?: () => Date;
	readonly #randomId?: () => string;

	constructor(
		repository: SiteOperationsRepository,
		options: { readonly now?: () => Date; readonly randomId?: () => string } = {},
	) {
		this.#repository = repository;
		this.#now = options.now;
		this.#randomId = options.randomId;
	}

	async save(record: InquirySubmissionRecord): Promise<void> {
		await saveInquiryWithAudit(this.#repository, record, {
			...(this.#now ? { now: this.#now } : {}),
			...(this.#randomId ? { randomId: this.#randomId } : {}),
		});
	}

	async markNotification(
		submissionId: string,
		status: Exclude<InquiryNotificationStatus, "pending">,
	): Promise<void> {
		await markInquiryNotificationStatus(
			this.#repository,
			submissionId,
			status,
			this.#now ?? (() => new Date()),
		);
	}
}

/**
 * Durable fixed-window inquiry rate limiter using compare-and-set counters in
 * plugin storage. Repository failures propagate so the inquiry service fails
 * closed (503) instead of silently allowing unthrottled submissions.
 */
export class DurableInquiryRateLimiter implements InquiryRateLimiter {
	readonly #repository: SiteOperationsRepository;
	readonly #policy: InquiryRateLimitPolicy;

	constructor(
		repository: SiteOperationsRepository,
		policy: Partial<InquiryRateLimitPolicy> = {},
	) {
		this.#repository = repository;
		this.#policy = { ...DEFAULT_INQUIRY_RATE_LIMIT_POLICY, ...policy };
	}

	async #increment(
		key: string,
		scope: RateLimitBucket["scope"],
		limit: number,
		nowMs: number,
		windowStart: number,
		windowEnd: number,
		retryAfterSeconds: number,
	): Promise<boolean> {
		for (let attempt = 0; attempt < RATE_LIMIT_CAS_ATTEMPTS; attempt += 1) {
			const current = await this.#repository.rateLimits.getVersioned(key);
			if (!current) {
				const bucket: RateLimitBucket = {
					scope,
					key,
					windowStart,
					expiresAt: windowEnd,
					count: 1,
					updatedAt: new Date(nowMs).toISOString(),
				};
				if (limit < 1) return false;
				const created = await this.#repository.rateLimits.compareAndSet(key, null, bucket);
				if (created.applied) return true;
				continue;
			}
			if (current.value.count >= limit) return false;
			const updated: RateLimitBucket = {
				...current.value,
				scope,
				key,
				windowStart,
				expiresAt: windowEnd,
				count: current.value.count + 1,
				updatedAt: new Date(nowMs).toISOString(),
			};
			const written = await this.#repository.rateLimits.compareAndSet(
				key,
				current.revision,
				updated,
			);
			if (written.applied) return true;
		}
		throw new Error(`Inquiry rate limit contention (${retryAfterSeconds}s)`);
	}

	async #cleanupExpired(windowStart: number): Promise<void> {
		try {
			const expired = await this.#repository.rateLimits.query({
				where: { expiresAt: { lte: windowStart } },
				orderBy: { expiresAt: "asc" },
				limit: RATE_LIMIT_CLEANUP_BATCH,
			});
			for (const item of expired.items) {
				try {
					await this.#repository.rateLimits.delete(item.id);
				} catch {
					// Best-effort cleanup; stale buckets never authorize a request.
				}
			}
		} catch {
			// Best-effort cleanup; never fail a legitimate submission on pruning.
		}
	}

	async consume(input: InquiryRateLimitInput): Promise<InquiryRateLimitResult> {
		const policy = this.#policy;
		const windowStart = Math.floor(input.now / policy.windowMs) * policy.windowMs;
		const windowEnd = windowStart + policy.windowMs;
		const retryAfterSeconds = Math.max(1, Math.ceil((windowEnd - input.now) / 1000));

		const clientKey = `client:${input.clientKeyHash}:${windowStart}`;
		const clientAllowed = await this.#increment(
			clientKey,
			"client",
			policy.maxPerClient,
			input.now,
			windowStart,
			windowEnd,
			retryAfterSeconds,
		);
		if (!clientAllowed) return { allowed: false, retryAfterSeconds };

		const globalKey = `global:${windowStart}`;
		const globalAllowed = await this.#increment(
			globalKey,
			"global",
			policy.maxGlobal,
			input.now,
			windowStart,
			windowEnd,
			retryAfterSeconds,
		);
		if (!globalAllowed) return { allowed: false, retryAfterSeconds };

		await this.#cleanupExpired(windowStart);
		return { allowed: true };
	}
}

/**
 * Internal notification sink. Delivery means the notification record was
 * durably stored in plugin storage under `inquiry_notifications`; no external
 * channel is claimed. A best-effort audit entry is appended afterwards.
 */
export class InternalInquiryNotifier implements InquiryNotifier {
	readonly #repository: SiteOperationsRepository;
	readonly #target: string;
	readonly #now: () => Date;

	constructor(
		repository: SiteOperationsRepository,
		options: {
			readonly target?: string;
			readonly now?: () => Date;
		} = {},
	) {
		this.#repository = repository;
		this.#target = options.target ?? DEFAULT_INTERNAL_NOTIFICATION_TARGET;
		this.#now = options.now ?? (() => new Date());
	}

	async deliver(record: InquirySubmissionRecord): Promise<InquiryNotificationResult> {
		const timestamp = this.#now().toISOString();
		const notificationId = `ntf_${record.id}`;
		const providerReference = `internal:${record.id}`;
		const notification: InquiryNotificationRecord = {
			notificationId,
			inquiryId: record.id,
			channel: "internal",
			target: this.#target,
			status: "sent",
			providerReference,
			createdAt: timestamp,
			deliveredAt: timestamp,
		};
		try {
			const existing = await this.#repository.inquiryNotifications.get(notificationId);
			if (existing) {
				return existing.status === "sent"
					? { status: "sent", providerReference: existing.providerReference ?? providerReference }
					: { status: "failed", reasonCode: "internal_notification_conflict" };
			}
			await this.#repository.inquiryNotifications.put(notificationId, notification);
		} catch {
			return { status: "failed", reasonCode: "internal_notification_persist_failed" };
		}

		const audit: InquiryAuditRecord = {
			auditId: `aud_ntf_${record.id}`,
			inquiryId: record.id,
			action: "notification_recorded",
			actorId: "system:internal-notifier",
			createdAt: timestamp,
		};
		try {
			await this.#repository.inquiryAudit.put(audit.auditId, audit);
		} catch {
			// The notification itself is already durable; audit append is best-effort.
		}
		return { status: "sent", providerReference };
	}
}

export interface DurableInquiryDependencyOptions {
	readonly repository: SiteOperationsRepository;
	readonly subjectDirectory?: PublicSubjectDirectory;
	readonly now?: () => Date;
	readonly createId?: () => string;
	readonly randomId?: () => string;
	readonly logger?: InquiryDependencies["logger"];
	readonly rateLimitPolicy?: Partial<InquiryRateLimitPolicy>;
	readonly notificationTarget?: string;
}

/**
 * Build the production inquiry dependencies on top of the durable EmDash
 * plugin-storage repository. The caller supplies the repository so tests use
 * the exact same implementation against a real SQLite database.
 */
export async function createDurableInquiryDependencies(
	options: DurableInquiryDependencyOptions,
): Promise<InquiryDependencies> {
	const acceptedConsentVersions = await resolveAcceptedConsentVersions(options.repository);
	const context = {
		...(options.now ? { now: options.now } : {}),
		...(options.randomId ? { randomId: options.randomId } : {}),
	};
	return {
		acceptedConsentVersions,
		store: new DurableInquiryStore(options.repository, context),
		rateLimiter: new DurableInquiryRateLimiter(options.repository, options.rateLimitPolicy),
		notifier: new InternalInquiryNotifier(options.repository, {
			...(options.notificationTarget ? { target: options.notificationTarget } : {}),
			...(options.now ? { now: options.now } : {}),
		}),
		subjectDirectory: options.subjectDirectory ?? createPublicSubjectDirectory(),
		...(options.now ? { now: options.now } : {}),
		...(options.createId ? { createId: options.createId } : {}),
		...(options.logger ? { logger: options.logger } : {}),
	};
}
