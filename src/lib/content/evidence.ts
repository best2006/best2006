export type PublicClaimStatus = "pending_verification" | "public_approved" | "prohibited";

export type ContentOrigin =
	| "enterprise_authored"
	| "ai_assisted_draft"
	| "template_draft"
	| "demo_draft";

/** Evidence / authorization fields shared (as applicable) by public collections. */
export interface EvidenceFields {
	readonly evidence_refs?: readonly unknown[] | null;
	readonly authorization_scope?: string | null;
	readonly source_owner?: string | null;
	readonly reviewer?: string | null;
	readonly verified_at?: string | null;
	readonly expires_at?: string | null;
	readonly public_claim_status?: PublicClaimStatus | null;
	readonly content_origin?: ContentOrigin | null;
}

export interface PublishReadinessInput extends EvidenceFields {
	readonly reviewerApprovalRecorded?: boolean;
}

export interface PublishCheckIssue {
	readonly ruleId: string;
	readonly message: string;
}

export function isPublicClaimStatus(value: unknown): value is PublicClaimStatus {
	return value === "pending_verification" || value === "public_approved" || value === "prohibited";
}

/** Only `public_approved` may be rendered as a public claim; pending/prohibited are never public facts. */
export function isPubliclyClaimable(value: unknown): boolean {
	return value === "public_approved";
}

/** Template, DEMO and AI-assisted origins always require explicit human review before publish. */
export function requiresHumanReviewBeforePublish(origin: ContentOrigin): boolean {
	return origin !== "enterprise_authored";
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0;
}

function isPastTimestamp(value: string, now: Date): boolean {
	const timestamp = Date.parse(value);
	return Number.isFinite(timestamp) && timestamp < now.getTime();
}

/**
 * Pure helper mirroring `governance/publish-policy.json` common rules. It is
 * called at publish/schedule time by a future trusted plugin, never on save.
 */
export function evaluateCommonPublishReadiness(
	input: PublishReadinessInput,
	now: Date = new Date(),
): PublishCheckIssue[] {
	const issues: PublishCheckIssue[] = [];

	if (input.public_claim_status !== "public_approved") {
		issues.push({
			ruleId: "common.public_claim_status",
			message: "public_claim_status must be 'public_approved' before publish",
		});
	}
	if (!Array.isArray(input.evidence_refs) || input.evidence_refs.length === 0) {
		issues.push({ ruleId: "common.evidence", message: "evidence_refs must be a non-empty array" });
	}
	if (!isNonEmptyString(input.source_owner)) {
		issues.push({ ruleId: "common.evidence", message: "source_owner is required" });
	}
	if (!isNonEmptyString(input.reviewer)) {
		issues.push({ ruleId: "common.evidence", message: "reviewer is required" });
	}
	if (!isNonEmptyString(input.verified_at)) {
		issues.push({ ruleId: "common.evidence", message: "verified_at is required" });
	}
	if (isNonEmptyString(input.expires_at) && isPastTimestamp(input.expires_at, now)) {
		issues.push({ ruleId: "common.evidence_expiry", message: "evidence has expired; re-verify before publish" });
	}
	if (!isNonEmptyString(input.authorization_scope)) {
		issues.push({ ruleId: "common.authorization", message: "authorization_scope is required" });
	}
	const origin = input.content_origin ?? "enterprise_authored";
	if (requiresHumanReviewBeforePublish(origin) && input.reviewerApprovalRecorded !== true) {
		issues.push({
			ruleId: "common.origin",
			message: `content_origin '${origin}' requires recorded human reviewer approval before publish`,
		});
	}
	return issues;
}

/** Product image counts: independent repeaters; values are publish-time rules only. */
export const PRODUCT_IMAGE_POLICY = {
	mainImages: { field: "main_images", minAtPublish: 1, max: 4 },
	detailImages: { field: "detail_images", minAtPublishByContentRule: 1, max: 10, exceptionAllowedInAuthorizationScope: true },
	saveTimeEnforced: false,
	hook: "content:beforePublish",
} as const;

export function evaluateProductImagePublishPolicy(counts: {
	mainImages: number;
	detailImages: number;
	detailExceptionApproved?: boolean;
}): PublishCheckIssue[] {
	const issues: PublishCheckIssue[] = [];
	if (!Number.isInteger(counts.mainImages) || counts.mainImages < 1 || counts.mainImages > PRODUCT_IMAGE_POLICY.mainImages.max) {
		issues.push({
			ruleId: "products.main_images",
			message: "main_images must contain 1–4 valid images at publish time",
		});
	}
	if (!Number.isInteger(counts.detailImages) || counts.detailImages < 0 || counts.detailImages > PRODUCT_IMAGE_POLICY.detailImages.max) {
		issues.push({
			ruleId: "products.detail_images",
			message: "detail_images must contain at most 10 valid images at publish time",
		});
	} else if (counts.detailImages < 1 && counts.detailExceptionApproved !== true) {
		issues.push({
			ruleId: "products.detail_images",
			message: "detail_images content rule requires at least 1 image unless an approved exception is recorded",
		});
	}
	return issues;
}

/** Case source policy: valid linked Project XOR approved independent source with evidence. */
export interface CaseSourceReadinessInput {
	readonly linkedProjectCount: number;
	readonly linkedProjectValid: boolean;
	readonly independentSourceApproved: boolean;
	readonly independentSourcePolicyRef?: string | null;
	readonly independentSourceEvidenceRefs?: readonly unknown[] | null;
}

/**
 * Runtime presence check for `independentSourceApproved`.
 *
 * Only literal `false`, `null` and `undefined` mean "not declared". Any other
 * runtime value (including `0`, `""`, `"false"`, objects, arrays and numbers)
 * is treated as a declared/abnormal independent-source claim so a Project-linked
 * case fails closed instead of silently ignoring a malformed field.
 */
function hasIndependentApprovalMarker(value: unknown): boolean {
	return value !== undefined && value !== null && value !== false;
}

/**
 * Runtime presence check for `independentSourcePolicyRef`.
 *
 * `null`, `undefined` and the empty string mean "not provided". Any non-empty
 * string and every abnormal type (number, object, array, boolean) count as a
 * provided independent-source claim.
 */
function hasIndependentPolicyRefMarker(value: unknown): boolean {
	return value !== undefined && value !== null && !(typeof value === "string" && value.length === 0);
}

/**
 * Runtime presence check for `independentSourceEvidenceRefs`.
 *
 * `null`, `undefined` and an empty array mean "not provided". Any other value
 * (non-empty array, string, object, number, boolean) counts as a provided
 * independent-source claim.
 */
function hasIndependentEvidenceMarker(value: unknown): boolean {
	if (value === undefined || value === null) return false;
	if (Array.isArray(value)) return value.length > 0;
	return true;
}

/**
 * Strict Case source XOR: exactly one of
 *   (a) exactly one valid linked Project (`linkedProjectValid === true`), or
 *   (b) zero Project links + a complete approved independent source
 * may be used. Independent-source fields are rejected whenever any Project
 * link exists, malformed runtime values fail closed, and an invalid
 * linkedProjectCount fails closed.
 */
export function evaluateCaseSourceReadiness(input: CaseSourceReadinessInput): PublishCheckIssue[] {
	const issues: PublishCheckIssue[] = [];
	const count = input.linkedProjectCount;
	if (typeof count !== "number" || !Number.isInteger(count) || count < 0) {
		issues.push({
			ruleId: "cases.source_xor",
			message: "linkedProjectCount must be a non-negative integer; case source cannot be evaluated",
		});
		return issues;
	}

	const hasProject = count > 0;
	if (count > 1) {
		issues.push({ ruleId: "cases.source_xor", message: "a case may link to at most one Project" });
	}

	// Any provided independent-source approval, policy reference or evidence is
	// a claim that may only coexist with zero Project links. Detection is done on
	// runtime values so malformed types cannot be mistaken for "not provided".
	const independentMarkersPresent =
		hasIndependentApprovalMarker(input.independentSourceApproved) ||
		hasIndependentPolicyRefMarker(input.independentSourcePolicyRef) ||
		hasIndependentEvidenceMarker(input.independentSourceEvidenceRefs);
	// The legal independent-source branch accepts only well-typed, complete input.
	const independentOk =
		input.independentSourceApproved === true &&
		isNonEmptyString(input.independentSourcePolicyRef) &&
		Array.isArray(input.independentSourceEvidenceRefs) &&
		input.independentSourceEvidenceRefs.length > 0;

	if (hasProject && independentMarkersPresent) {
		issues.push({
			ruleId: "cases.source_xor",
			message:
				"case has both a linked Project and an independent-source claim; independent source is only allowed when linkedProjectCount is 0",
		});
	}
	if (!hasProject && !independentOk) {
		issues.push({
			ruleId: "cases.source_xor",
			message: "case requires a valid linked Project or an approved independent source policy with evidence",
		});
	}
	if (hasProject && input.linkedProjectValid !== true) {
		issues.push({
			ruleId: "cases.linked_project",
			message: "linked Project is not valid for public reuse (linkedProjectValid must be exactly true)",
		});
	}
	return issues;
}
