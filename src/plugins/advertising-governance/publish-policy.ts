import {
	evaluateCaseSourceReadiness,
	evaluateCommonPublishReadiness,
	evaluateProductImagePublishPolicy,
	type CaseSourceReadinessInput,
	type ContentOrigin,
	type PublishCheckIssue,
} from "../../lib/content/evidence.ts";
import {
	normalizeLinkedProjectSnapshot,
	type LinkedProjectSnapshot,
	type TrustedProjectCaseRelation,
} from "./project-case-relations.ts";

export const GOVERNED_PUBLIC_COLLECTIONS = [
	"products",
	"cases",
	"solutions",
	"services",
	"knowledge",
] as const;

export type GovernedPublicCollection = (typeof GOVERNED_PUBLIC_COLLECTIONS)[number];

export const SUPPORTED_PUBLIC_LOCALES = ["zh-cn", "en", "es", "ru", "ar"] as const;
export type SupportedPublicLocale = (typeof SUPPORTED_PUBLIC_LOCALES)[number];

export const DETAIL_IMAGE_EXCEPTION_MARKER = "detail_images_exception_approved";
export const HUMAN_REVIEW_APPROVAL_MARKER = "human_review_approved";

export const MAX_PUBLISH_REJECTION_REASON_LENGTH = 500;

const VALID_CONTENT_ORIGINS: ReadonlySet<string> = new Set([
	"enterprise_authored",
	"ai_assisted_draft",
	"template_draft",
	"demo_draft",
]);
const VALID_LOCALE_SET: ReadonlySet<string> = new Set(SUPPORTED_PUBLIC_LOCALES);
const FORBIDDEN_AUTHORIZATION_PATTERN =
	/\b(?:no[_-]?public|non[_-]?public|private[_-]?only|internal[_-]?only|revoked|denied|prohibited)\b/i;
const PUBLIC_AUTHORIZATION_PATTERN =
	/(?:^|[\s,;|/])public(?:[_-](?:use|display|reuse|web|site))?(?:$|[\s,;|/])/i;
const CHANNEL_AUTHORIZATION_PATTERN =
	/(?:^|[\s,;|])(?:web|website|site|online|public[_-](?:web|site))(?=$|[\s,;|])/i;
const ALL_LOCALES_PATTERN = /(?:^|[\s,;|])(?:all(?:[_-]locales)?|\*)(?=$|[\s,;|])/i;
const DETAIL_IMAGE_EXCEPTION_PATTERN =
	/(?:^|[\s,;|])(?:detail[_-]images[_-]exception[_-]approved|detail[_-]images[_-]exception(?:=|:)[_-]?approved)(?=$|[\s,;|])/i;
const HUMAN_REVIEW_APPROVAL_PATTERN =
	/(?:^|[\s,;|])(?:human[_-]review[_-]approved|reviewer[_-]approval[_-]recorded|reviewed[_-]approved)(?=$|[\s,;|])/i;

export interface PublishPolicyInput {
	readonly collection: string;
	readonly data: unknown;
	readonly locale?: unknown;
	readonly now?: Date;
	/**
	 * Host-resolved, read-only project_cases relation result. Production hooks
	 * build this only by invoking the injected trusted resolver port; the
	 * policy never derives relation membership from content data.
	 */
	readonly trustedCaseRelation?: TrustedProjectCaseRelation;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
	return Object.prototype.hasOwnProperty.call(record, key);
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0;
}

function isSupportedLocale(value: unknown): value is SupportedPublicLocale {
	return typeof value === "string" && VALID_LOCALE_SET.has(value);
}

function isVerifiedAtValid(value: unknown, now: Date): boolean {
	if (!isNonEmptyString(value)) return false;
	const parsed = Date.parse(value);
	if (!Number.isFinite(parsed)) return false;
	return parsed <= now.getTime() + 5 * 60 * 1000;
}

function isExpiryValid(value: unknown, now: Date): boolean {
	if (value === undefined || value === null || value === "") return true;
	if (!isNonEmptyString(value)) return false;
	const parsed = Date.parse(value);
	return Number.isFinite(parsed) && parsed > now.getTime();
}

/**
 * Evidence references must be concrete, non-empty references. Empty strings,
 * null, empty objects and other malformed runtime values do not count as
 * evidence merely because an array has a non-zero length.
 */
export function hasValidEvidenceReferences(value: unknown): boolean {
	if (!Array.isArray(value) || value.length === 0) return false;
	return value.every((entry) => {
		if (isNonEmptyString(entry)) return true;
		if (!isRecord(entry)) return false;
		return ["id", "ref", "uri", "url", "source", "record_id"].some(
			(key) => hasOwn(entry, key) && isNonEmptyString(entry[key]),
		);
	});
}

/**
 * Authorization scope grammar used by the native publish policy.
 *
 * Accepted examples:
 *   `public web zh-cn/en`
 *   `public_use web es`
 *   `public web all-locales`
 *
 * The scope must explicitly permit public web use and the entry's supported
 * locale. Negative/revoked markers fail closed.
 */
export function isAuthorizationScopeValid(scope: unknown, locale: unknown): boolean {
	if (!isNonEmptyString(scope) || !isSupportedLocale(locale)) return false;
	const normalized = scope.trim();
	if (FORBIDDEN_AUTHORIZATION_PATTERN.test(normalized)) return false;
	if (!PUBLIC_AUTHORIZATION_PATTERN.test(normalized)) return false;
	if (!CHANNEL_AUTHORIZATION_PATTERN.test(normalized)) return false;
	if (ALL_LOCALES_PATTERN.test(normalized)) return true;
	const localePattern = new RegExp(`(?:^|[^a-z])${locale}(?=$|[^a-z])`, "i");
	return localePattern.test(normalized);
}

export function authorizationScopeAllowsDetailImageException(scope: unknown): boolean {
	return typeof scope === "string" && DETAIL_IMAGE_EXCEPTION_PATTERN.test(scope.trim());
}

export function authorizationScopeHasHumanReviewApproval(scope: unknown): boolean {
	return typeof scope === "string" && HUMAN_REVIEW_APPROVAL_PATTERN.test(scope.trim());
}

function isValidMediaValue(value: unknown): boolean {
	if (!isRecord(value)) return false;
	if (!isNonEmptyString(value.id)) return false;
	if (hasOwn(value, "src") && value.src !== undefined && !isNonEmptyString(value.src)) return false;
	if (hasOwn(value, "provider") && value.provider !== undefined && typeof value.provider !== "string") {
		return false;
	}
	if (hasOwn(value, "width") && value.width !== undefined) {
		if (typeof value.width !== "number" || !Number.isFinite(value.width)) return false;
	}
	if (hasOwn(value, "height") && value.height !== undefined) {
		if (typeof value.height !== "number" || !Number.isFinite(value.height)) return false;
	}
	return true;
}

function isValidImageRepeaterRow(row: unknown): boolean {
	if (!isRecord(row) || !isValidMediaValue(row.image)) return false;
	if (hasOwn(row, "alt") && row.alt !== undefined && row.alt !== null && typeof row.alt !== "string") {
		return false;
	}
	if (
		hasOwn(row, "caption") &&
		row.caption !== undefined &&
		row.caption !== null &&
		typeof row.caption !== "string"
	) {
		return false;
	}
	return true;
}

function isPortableTextImageBlock(block: Record<string, unknown>): boolean {
	for (const key of ["media", "image", "asset"]) {
		if (isValidMediaValue(block[key])) return true;
	}
	const asset = block.asset;
	return (
		isRecord(asset) &&
		["id", "_ref", "src", "url"].some((key) => hasOwn(asset, key) && isNonEmptyString(asset[key]))
	);
}

function inspectPortableTextImages(value: unknown): { count: number; invalid: boolean } {
	let count = 0;
	let invalid = false;

	const visit = (node: unknown): void => {
		if (Array.isArray(node)) {
			for (const item of node) visit(item);
			return;
		}
		if (!isRecord(node)) return;
		if (node._type === "image") {
			count += 1;
			if (!isPortableTextImageBlock(node)) invalid = true;
			return;
		}
		for (const child of Object.values(node)) visit(child);
	};

	visit(value);
	return { count, invalid };
}

function inspectCasePublicImages(data: Record<string, unknown>): { count: number; invalid: boolean } {
	let count = 0;
	let invalid = false;
	const cover = data.cover;
	if (cover !== undefined && cover !== null && cover !== "") {
		count += 1;
		if (!isValidMediaValue(cover)) invalid = true;
	}
	const bodyImages = inspectPortableTextImages(data.body);
	count += bodyImages.count;
	invalid ||= bodyImages.invalid;
	return { count, invalid };
}

function dedupeIssues(issues: readonly PublishCheckIssue[]): PublishCheckIssue[] {
	const seen = new Set<string>();
	const result: PublishCheckIssue[] = [];
	for (const issue of issues) {
		const key = `${issue.ruleId}\u0000${issue.message}`;
		if (seen.has(key)) continue;
		seen.add(key);
		result.push(issue);
	}
	return result;
}

function evaluateStrictCommon(
	data: Record<string, unknown>,
	locale: unknown,
	now: Date,
): PublishCheckIssue[] {
	const issues: PublishCheckIssue[] = [];
	const rawOrigin = data.content_origin;
	let origin: ContentOrigin | undefined = "enterprise_authored";
	if (rawOrigin !== undefined && rawOrigin !== null) {
		if (typeof rawOrigin !== "string" || !VALID_CONTENT_ORIGINS.has(rawOrigin)) {
			issues.push({
				ruleId: "common.origin",
				message: "content_origin is not a supported runtime value",
			});
			origin = undefined;
		} else {
			origin = rawOrigin as ContentOrigin;
		}
	}

	const reviewerApprovalRecorded =
		origin === "enterprise_authored" ||
		authorizationScopeHasHumanReviewApproval(data.authorization_scope);

	const commonIssues = evaluateCommonPublishReadiness(
		{
			evidence_refs: Array.isArray(data.evidence_refs) ? data.evidence_refs : null,
			authorization_scope: typeof data.authorization_scope === "string" ? data.authorization_scope : null,
			source_owner: typeof data.source_owner === "string" ? data.source_owner : null,
			reviewer: typeof data.reviewer === "string" ? data.reviewer : null,
			verified_at: typeof data.verified_at === "string" ? data.verified_at : null,
			expires_at: typeof data.expires_at === "string" ? data.expires_at : null,
			public_claim_status:
				data.public_claim_status === "public_approved" ||
				data.public_claim_status === "pending_verification" ||
				data.public_claim_status === "prohibited"
					? data.public_claim_status
					: null,
			content_origin: origin,
			reviewerApprovalRecorded,
		},
		now,
	);
	issues.push(...commonIssues);

	if (hasOwn(data, "evidence_refs") && !hasValidEvidenceReferences(data.evidence_refs)) {
		issues.push({
			ruleId: "common.evidence",
			message: "evidence_refs must contain concrete non-empty references",
		});
	}
	if (isNonEmptyString(data.verified_at)) {
		if (!isVerifiedAtValid(data.verified_at, now)) {
			issues.push({
				ruleId: "common.evidence",
				message: "verified_at must be a valid timestamp not in the future",
			});
		}
	}
	if (data.expires_at !== undefined && data.expires_at !== null && data.expires_at !== "") {
		if (!isExpiryValid(data.expires_at, now)) {
			issues.push({
				ruleId: "common.evidence_expiry",
				message: "expires_at must be a valid future timestamp when provided",
			});
		}
	}
	if (!isAuthorizationScopeValid(data.authorization_scope, locale)) {
		issues.push({
			ruleId: "common.authorization",
			message: "authorization_scope must explicitly allow public web use for this supported locale",
		});
	}
	if (
		origin !== "enterprise_authored" &&
		origin !== undefined &&
		!reviewerApprovalRecorded
	) {
		issues.push({
			ruleId: "common.origin",
			message: `${HUMAN_REVIEW_APPROVAL_MARKER} is required in authorization_scope for ${origin}`,
		});
	}
	return dedupeIssues(issues);
}

function evaluateProductPublishData(
	data: Record<string, unknown>,
	locale: unknown,
	now: Date,
): PublishCheckIssue[] {
	const issues = evaluateStrictCommon(data, locale, now);

	const main = data.main_images;
	const detail = data.detail_images;
	const mainCount = Array.isArray(main) ? main.length : Number.NaN;
	const detailCount = Array.isArray(detail) ? detail.length : Number.NaN;
	const detailExceptionApproved = authorizationScopeAllowsDetailImageException(
		data.authorization_scope,
	);

	issues.push(
		...evaluateProductImagePublishPolicy({
			mainImages: mainCount,
			detailImages: detailCount,
			detailExceptionApproved,
		}),
	);

	if (Array.isArray(main) && !main.every(isValidImageRepeaterRow)) {
		issues.push({
			ruleId: "products.main_images",
			message: "every main_images row must contain a valid media image",
		});
	}
	if (Array.isArray(detail) && !detail.every(isValidImageRepeaterRow)) {
		issues.push({
			ruleId: "products.detail_images",
			message: "every detail_images row must contain a valid media image",
		});
	}
	if (data.certifications !== undefined && data.certifications !== null) {
		if (
			!Array.isArray(data.certifications) ||
			data.certifications.some((entry) => !isNonEmptyString(entry))
		) {
			issues.push({
				ruleId: "products.certifications",
				message: "certifications must contain only concrete claim identifiers",
			});
		}
	}
	return dedupeIssues(issues);
}

function evaluateLinkedProjectForCase(
	project: LinkedProjectSnapshot | undefined,
	sceneLocale: unknown,
	now: Date,
): boolean {
	if (!project || !isRecord(project.data)) return false;
	const data = project.data;
	if (project.status === "archived" || data.project_status === "archived") return false;
	if (data.public_reuse_status !== "public_approved") return false;
	if (!isNonEmptyString(data.reviewer) || !isNonEmptyString(data.source_owner)) return false;
	if (!hasValidEvidenceReferences(data.evidence_refs)) return false;
	if (!isVerifiedAtValid(data.verified_at, now)) return false;
	if (!isExpiryValid(data.expires_at, now)) return false;
	if (!isAuthorizationScopeValid(data.authorization_scope, sceneLocale)) return false;
	return true;
}

function evaluateCasePublishData(
	data: Record<string, unknown>,
	locale: unknown,
	now: Date,
	trustedCaseRelation: TrustedProjectCaseRelation | undefined,
): PublishCheckIssue[] {
	const issues = evaluateStrictCommon(data, locale, now);
	let linkedCount = 0;
	let linkedProjectValid = false;
	if (!trustedCaseRelation || trustedCaseRelation.status === "error") {
		issues.push({
			ruleId: "cases.source_xor",
			message:
				"trusted project_cases relation resolution is unavailable, failed, or invalid; publish is blocked",
		});
	} else if (trustedCaseRelation.status === "linked") {
		linkedCount = 1;
		const snapshot = normalizeLinkedProjectSnapshot(trustedCaseRelation.project);
		if (!snapshot) {
			issues.push({
				ruleId: "cases.linked_project",
				message: "trusted project_cases relation returned a malformed Project snapshot",
			});
		} else {
			linkedProjectValid = evaluateLinkedProjectForCase(snapshot, locale, now);
			if (!linkedProjectValid) {
				issues.push({
					ruleId: "cases.linked_project",
					message: "linked Project is not valid for public reuse",
				});
			}
		}
	} else if (trustedCaseRelation.status === "none") {
		linkedCount = 0;
	} else {
		issues.push({
			ruleId: "cases.source_xor",
			message: "trusted project_cases relation result has an unsupported status; publish is blocked",
		});
	}

	// SQLite stores boolean columns as 0/1 even though the content contract
	// exposes them as booleans. Accept both shapes here so seeded content and
	// admin-saved content go through the same source/redaction checks.
	const independentSourceApproved =
		data.independent_source_approved === true || data.independent_source_approved === 1;
	const independentSourceEvidenceRefs = data.independent_source_evidence_refs;
	const redactionCompleted = data.redaction_completed === true || data.redaction_completed === 1;

	const sourceInput = {
		linkedProjectCount: linkedCount,
		linkedProjectValid,
		independentSourceApproved,
		independentSourcePolicyRef: data.independent_source_policy_ref,
		independentSourceEvidenceRefs,
	} as unknown as CaseSourceReadinessInput;
	issues.push(...evaluateCaseSourceReadiness(sourceInput));

	const hasIndependentClaim =
		independentSourceApproved ||
		isNonEmptyString(data.independent_source_policy_ref) ||
		(Array.isArray(independentSourceEvidenceRefs) && independentSourceEvidenceRefs.length > 0);
	if (linkedCount === 0 && hasIndependentClaim) {
		if (!hasValidEvidenceReferences(independentSourceEvidenceRefs)) {
			issues.push({
				ruleId: "cases.source_xor",
				message: "independent_source_evidence_refs must contain concrete non-empty references",
			});
		}
	} else if (
		linkedCount === 0 &&
		hasOwn(data, "independent_source_evidence_refs") &&
		data.independent_source_evidence_refs !== null &&
		data.independent_source_evidence_refs !== undefined &&
		!(Array.isArray(independentSourceEvidenceRefs) && independentSourceEvidenceRefs.length === 0) &&
		!hasValidEvidenceReferences(independentSourceEvidenceRefs)
	) {
		issues.push({
			ruleId: "cases.source_xor",
			message: "independent_source_evidence_refs contains malformed values",
		});
	}

	if (!redactionCompleted) {
		issues.push({
			ruleId: "cases.redaction",
			message: "redaction_completed must be true before a Case is published",
		});
	}

	const images = inspectCasePublicImages(data);
	if (images.invalid) {
		issues.push({
			ruleId: "cases.image_authorization",
			message: "public Case images must use valid media references",
		});
	}
	if (images.count > 0 && !hasValidEvidenceReferences(data.image_authorization_refs)) {
		issues.push({
			ruleId: "cases.image_authorization",
			message: "image_authorization_refs must authorize every public Case image",
		});
	}
	return dedupeIssues(issues);
}

/**
 * A1 hardening: demonstration and AI-assisted drafts can never be published
 * or scheduled, even when human review markers and evidence fields exist.
 * `template_draft` is intentionally not included so the existing enterprise
 * template review workflow keeps its current rules.
 */
export const UNPUBLISHABLE_DRAFT_ORIGINS = ["demo_draft", "ai_assisted_draft"] as const;

export function isUnpublishableDraftOrigin(value: unknown): boolean {
	return value === "demo_draft" || value === "ai_assisted_draft";
}

/**
 * Unconditional origin gate applied by the plugin's `content:beforePublish`
 * and `content:beforeSchedule` hooks before the general publish policy.
 */
export function evaluateDemoOriginPublishGate(
	collection: string,
	data: unknown,
): PublishCheckIssue[] {
	if (!(GOVERNED_PUBLIC_COLLECTIONS as readonly string[]).includes(collection)) return [];
	if (!isRecord(data)) return [];
	const origin = data.content_origin;
	if (!isUnpublishableDraftOrigin(origin)) return [];
	return [
		{
			ruleId: "common.demo_origin",
			message: `content_origin '${String(origin)}' is a demonstration/AI draft and can never be published or scheduled, even with human review approval or evidence`,
		},
	];
}

export interface DemoClaimSaveGuardInput {
	readonly collection: string;
	readonly incomingData: unknown;
	readonly existingData?: unknown;
	/**
	 * False when the existing entry could not be read for this update. In that
	 * case an incoming `public_approved` without an explicit origin fails
	 * closed, while ordinary draft edits stay saveable.
	 */
	readonly existingResolved?: boolean;
}

/**
 * Narrow save guard: reject a save whose effective values would set
 * `public_claim_status=public_approved` while `content_origin` is
 * `demo_draft` or `ai_assisted_draft`. Other draft fields remain saveable.
 */
export function evaluateDemoClaimSaveGuard(
	input: DemoClaimSaveGuardInput,
): PublishCheckIssue[] {
	if (!(GOVERNED_PUBLIC_COLLECTIONS as readonly string[]).includes(input.collection)) {
		return [];
	}
	if (!isRecord(input.incomingData)) return [];
	const incoming = input.incomingData;
	const existing = isRecord(input.existingData) ? input.existingData : {};
	const effective: Record<string, unknown> = { ...existing };
	for (const [key, value] of Object.entries(incoming)) {
		if (value !== undefined) effective[key] = value;
	}
	if (effective.public_claim_status !== "public_approved") return [];
	const effectiveOrigin = effective.content_origin;
	if (isUnpublishableDraftOrigin(effectiveOrigin)) {
		return [
			{
				ruleId: "common.demo_claim_save",
				message: `public_claim_status=public_approved is rejected because content_origin is '${String(effectiveOrigin)}'; public_claim_status must stay pending_verification for demo/AI drafts`,
			},
		];
	}
	if (
		input.existingResolved === false &&
		!Object.prototype.hasOwnProperty.call(incoming, "content_origin")
	) {
		return [
			{
				ruleId: "common.demo_claim_save",
				message:
					"public_claim_status=public_approved is rejected because content_origin could not be verified for this update",
			},
		];
	}
	return [];
}

/** Bounded, control-character-free rejection reason for content:beforeSave. */
export function toSaveRejectionMessage(issues: readonly PublishCheckIssue[]): string {
	if (issues.length === 0) return "";
	const messages: string[] = [];
	for (const issue of issues) {
		const message = stripForbiddenControlCharacters(
			`${issue.ruleId}: ${issue.message}`,
		).trim();
		if (message && !messages.includes(message)) messages.push(message);
		if (messages.length >= 10) break;
	}
	return (
		truncateCodePoints(
			`Save rejected. ${messages.join("; ")}`,
			MAX_PUBLISH_REJECTION_REASON_LENGTH,
		).trim() || "Save rejected by advertising governance policy."
	);
}

/**
 * Pure publish/schedule policy. It is only invoked by the native
 * `content:beforePublish` and `content:beforeSchedule` hooks, never on save,
 * so incomplete drafts remain saveable. Direct callers keep their historical
 * contract; the native hooks apply the unconditional demo/AI origin gate
 * (`evaluateDemoOriginPublishGate`) before this policy.
 */
export function evaluatePublishPolicy(input: PublishPolicyInput): PublishCheckIssue[] {
	if (input.collection === "projects") {
		return [
			{
				ruleId: "common.project_exclusion",
				message: "Project records are internal and must never be published or scheduled publicly",
			},
		];
	}
	if (
		!(GOVERNED_PUBLIC_COLLECTIONS as readonly string[]).includes(input.collection)
	) {
		return [];
	}
	if (!isRecord(input.data)) {
		return [
			{
				ruleId: "common.data",
				message: "publish payload data must be an object",
			},
		];
	}

	const now = input.now ?? new Date();
	switch (input.collection as GovernedPublicCollection) {
		case "products":
			return evaluateProductPublishData(input.data, input.locale, now);
		case "cases":
			return evaluateCasePublishData(
				input.data,
				input.locale,
				now,
				input.trustedCaseRelation,
			);
		case "solutions":
		case "services":
		case "knowledge":
			return evaluateStrictCommon(input.data, input.locale, now);
	}
}

function stripForbiddenControlCharacters(value: string): string {
	let result = "";
	for (const character of value) {
		const code = character.codePointAt(0) ?? 0;
		result += code < 32 || code === 127 ? " " : character;
	}
	return result;
}

function truncateCodePoints(value: string, max: number): string {
	let result = "";
	let count = 0;
	for (const character of value) {
		if (count >= max) break;
		result += character;
		count += 1;
	}
	return result;
}

/** Convert policy issues into a bounded, data-free EmDash policy decision. */
export function toPublishPolicyDecision(
	issues: readonly PublishCheckIssue[],
): undefined | { cancel: true; reason: string } {
	if (issues.length === 0) return undefined;
	const messages: string[] = [];
	for (const issue of issues) {
		const message = stripForbiddenControlCharacters(
			`${issue.ruleId}: ${issue.message}`,
		).trim();
		if (message && !messages.includes(message)) messages.push(message);
		if (messages.length >= 10) break;
	}
	const reason = truncateCodePoints(
		`Publish blocked. ${messages.join("; ")}`,
		MAX_PUBLISH_REJECTION_REASON_LENGTH,
	).trim();
	return {
		cancel: true,
		reason: reason || "Publish blocked by advertising governance policy.",
	};
}
