import {
	LOCALES,
	getPublicEntry,
	isPubliclyVisibleData,
	type Locale,
	type PublicCollection,
} from "../../emdash/index.ts";
import {
	type InquiryDependencies,
	type InquiryNotificationResult,
	type InquiryNotificationStatus,
	type InquiryPublicSubjectCollection,
	type InquiryRateLimitInput,
	type InquiryRateLimiter,
	type InquiryRateLimitResult,
	type InquirySubmissionRecord,
	type InquirySubmissionStore,
	type PublicSubjectDirectory,
	type PublicSubjectVerification,
} from "./contracts.ts";
import { isInquiryPublicCollection } from "./validation.ts";

export interface InquiryRateLimitPolicy {
	readonly windowMs: number;
	readonly maxPerClient: number;
	readonly maxGlobal: number;
	readonly maxTrackedClients: number;
}

export const DEFAULT_INQUIRY_RATE_LIMIT_POLICY: InquiryRateLimitPolicy = {
	windowMs: 10 * 60 * 1000,
	maxPerClient: 5,
	maxGlobal: 600,
	maxTrackedClients: 5000,
};

/**
 * Local/in-isolate inquiry store. This is deliberately a bounded development
 * adapter; production deployment must inject a durable controlled store.
 */
export class InMemoryInquiryStore implements InquirySubmissionStore {
	readonly #records = new Map<string, InquirySubmissionRecord>();
	readonly #maxRecords: number;
	readonly #ttlMs: number;
	readonly #now: () => Date;

	constructor(options: { readonly maxRecords?: number; readonly ttlMs?: number; readonly now?: () => Date } = {}) {
		this.#maxRecords = options.maxRecords ?? 500;
		this.#ttlMs = options.ttlMs ?? 24 * 60 * 60 * 1000;
		this.#now = options.now ?? (() => new Date());
	}

	#prune(): void {
		const cutoff = this.#now().getTime() - this.#ttlMs;
		for (const [id, record] of this.#records) {
			const createdAt = Date.parse(record.createdAt);
			if (!Number.isFinite(createdAt) || createdAt < cutoff) this.#records.delete(id);
		}
		while (this.#records.size >= this.#maxRecords) {
			const oldest = this.#records.keys().next().value as string | undefined;
			if (!oldest) break;
			this.#records.delete(oldest);
		}
	}

	async save(record: InquirySubmissionRecord): Promise<void> {
		this.#prune();
		this.#records.set(record.id, record);
	}

	async markNotification(
		submissionId: string,
		status: Exclude<InquiryNotificationStatus, "pending">,
	): Promise<void> {
		const existing = this.#records.get(submissionId);
		if (!existing) return;
		this.#records.set(submissionId, { ...existing, notificationStatus: status });
	}

	get(submissionId: string): InquirySubmissionRecord | null {
		return this.#records.get(submissionId) ?? null;
	}
}

/**
 * Bounded in-isolate sliding-window limiter. A durable distributed limiter
 * must replace this adapter in production; tests exercise the same contract.
 */
export class InMemoryInquiryRateLimiter implements InquiryRateLimiter {
	readonly #policy: InquiryRateLimitPolicy;
	readonly #byClient = new Map<string, number[]>();
	#global: number[] = [];

	constructor(policy: Partial<InquiryRateLimitPolicy> = {}) {
		this.#policy = { ...DEFAULT_INQUIRY_RATE_LIMIT_POLICY, ...policy };
	}

	#pruneTimestamps(timestamps: number[], threshold: number): number[] {
		let index = 0;
		while (index < timestamps.length && timestamps[index] <= threshold) index += 1;
		return index === 0 ? timestamps : timestamps.slice(index);
	}

	#pruneClients(threshold: number): void {
		for (const [client, timestamps] of this.#byClient) {
			const active = this.#pruneTimestamps(timestamps, threshold);
			if (active.length === 0) this.#byClient.delete(client);
			else if (active.length !== timestamps.length) this.#byClient.set(client, active);
		}
		while (this.#byClient.size > this.#policy.maxTrackedClients) {
			const oldest = this.#byClient.keys().next().value as string | undefined;
			if (!oldest) break;
			this.#byClient.delete(oldest);
		}
	}

	async consume(input: InquiryRateLimitInput): Promise<InquiryRateLimitResult> {
		const threshold = input.now - this.#policy.windowMs;
		this.#pruneClients(threshold);
		this.#global = this.#pruneTimestamps(this.#global, threshold);

		const clientEvents = this.#byClient.get(input.clientKeyHash) ?? [];
		const waitClient =
			clientEvents.length >= this.#policy.maxPerClient
				? (clientEvents[0] ?? input.now) + this.#policy.windowMs - input.now
				: 0;
		const waitGlobal =
			this.#global.length >= this.#policy.maxGlobal
				? (this.#global[0] ?? input.now) + this.#policy.windowMs - input.now
				: 0;
		if (waitClient > 0 || waitGlobal > 0) {
			return {
				allowed: false,
				retryAfterSeconds: Math.max(1, Math.ceil(Math.max(waitClient, waitGlobal) / 1000)),
			};
		}

		clientEvents.push(input.now);
		this.#byClient.delete(input.clientKeyHash);
		this.#byClient.set(input.clientKeyHash, clientEvents);
		this.#global.push(input.now);
		return { allowed: true };
	}
}

/**
 * No-op notification port. It intentionally never reports "sent": no real
 * notification provider is configured or claimed by BE-02.
 */
export class NoopInquiryNotifier {
	async deliver(_record: InquirySubmissionRecord): Promise<InquiryNotificationResult> {
		return { status: "not_configured" };
	}
}

export interface PublicEntryLookupResult {
	readonly entry: { readonly data: unknown } | null;
	readonly error?: unknown;
}

export type PublicEntryLookup = (
	collection: PublicCollection,
	slug: string,
	locale: Locale,
) => Promise<PublicEntryLookupResult>;

const defaultPublicEntryLookup: PublicEntryLookup = async (collection, slug, locale) => {
	const result = await getPublicEntry<Record<string, unknown>>(collection, slug, locale);
	return { entry: result.entry, error: result.error };
};

export function createPublicSubjectDirectory(options: {
	readonly lookup?: PublicEntryLookup;
} = {}): PublicSubjectDirectory {
	const lookup = options.lookup ?? defaultPublicEntryLookup;
	return {
		async verify(
			collection: InquiryPublicSubjectCollection,
			slug: string,
		): Promise<PublicSubjectVerification> {
			if (!isInquiryPublicCollection(collection)) return { status: "not_found" };
			let sawError = false;
			for (const locale of LOCALES) {
				try {
					const result = await lookup(collection as PublicCollection, slug, locale);
					if (result.error) {
						sawError = true;
						continue;
					}
					if (result.entry) {
						// Defense in depth: re-check the public visibility guard even if a
						// loader returned a draft, scheduled, prohibited, or pending entry.
						if (
							isPubliclyVisibleData(
								collection as PublicCollection,
								result.entry.data,
							)
						) {
							return { status: "public" };
						}
					}
				} catch {
					sawError = true;
				}
			}
			return sawError ? { status: "error" } : { status: "not_found" };
		},
	};
}

function consoleLogger(): NonNullable<InquiryDependencies["logger"]> {
	return {
		info(message, meta) {
			console.info(message, meta ?? {});
		},
		warn(message, meta) {
			console.warn(message, meta ?? {});
		},
		error(message, meta) {
			console.error(message, meta ?? {});
		},
	};
}

export interface RuntimeInquiryDependencyOverrides {
	readonly acceptedConsentVersions?: readonly string[];
	readonly store?: InquirySubmissionStore;
	readonly rateLimiter?: InquiryRateLimiter;
	readonly notifier?: InquiryDependencies["notifier"];
	readonly subjectDirectory?: PublicSubjectDirectory;
	readonly now?: () => Date;
	readonly createId?: () => string;
	readonly logger?: InquiryDependencies["logger"];
	readonly maxBodyBytes?: number;
}

export function createRuntimeInquiryDependencies(
	overrides: RuntimeInquiryDependencyOverrides = {},
): InquiryDependencies {
	return {
		acceptedConsentVersions:
			overrides.acceptedConsentVersions && overrides.acceptedConsentVersions.length > 0
				? overrides.acceptedConsentVersions
				: ["placeholder-policy-v1"],
		store: overrides.store ?? new InMemoryInquiryStore(),
		rateLimiter: overrides.rateLimiter ?? new InMemoryInquiryRateLimiter(),
		notifier: overrides.notifier ?? new NoopInquiryNotifier(),
		subjectDirectory: overrides.subjectDirectory ?? createPublicSubjectDirectory(),
		now: overrides.now,
		createId: overrides.createId,
		logger: overrides.logger ?? consoleLogger(),
		maxBodyBytes: overrides.maxBodyBytes,
	};
}

