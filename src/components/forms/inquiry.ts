import brandConfigJson from "../../../site-config/brand.json" with { type: "json" };
import type { UiKey } from "../../i18n/dictionaries.ts";
import { createTranslator } from "../../i18n/index.ts";
import { normalizePublicSlug } from "../content/routing.ts";

export const INQUIRY_ENDPOINT = "/api/inquiry" as const;
export const PUBLIC_SUBJECT_COLLECTIONS = [
	"products",
	"cases",
	"solutions",
	"services",
] as const;
export type PublicSubjectCollection = (typeof PUBLIC_SUBJECT_COLLECTIONS)[number];

export const INQUIRY_TYPES = ["contact", "product", "project"] as const;
export type InquiryType = (typeof INQUIRY_TYPES)[number];

export const INQUIRY_FIELD_NAMES = [
	"name",
	"contact",
	"company",
	"inquiryType",
	"message",
	"consent",
	"subjectRef",
	"website",
] as const;
export type InquiryFieldName = (typeof INQUIRY_FIELD_NAMES)[number];

export interface InquirySubjectRef {
	readonly collection: PublicSubjectCollection;
	readonly id: string;
}

export interface InquiryPayloadInput {
	readonly name: string;
	readonly contact: string;
	readonly company?: string | null;
	readonly inquiryType: InquiryType;
	readonly subjectRef?: InquirySubjectRef | null;
	readonly message: string;
	readonly consentAccepted: boolean;
	readonly policyVersion?: string;
	readonly website?: string | null;
}

export interface InquiryRequestPayload {
	readonly name: string;
	readonly contact: string;
	readonly company?: string;
	readonly inquiryType: InquiryType;
	readonly subjectRef?: InquirySubjectRef;
	readonly message: string;
	readonly consent: {
		readonly policyVersion: string;
		readonly accepted: boolean;
		readonly timestamp: string;
	};
	readonly website?: string;
}

export interface InquiryFieldErrorMap {
	readonly [field: string]: UiKey;
}

export type InquirySubmissionResult =
	| { readonly kind: "success"; readonly submissionId: string }
	| {
			readonly kind: "error";
			readonly code:
				| "VALIDATION_ERROR"
				| "CONSENT_OR_ORIGIN_REQUIRED"
				| "RATE_LIMITED"
				| "SUBMISSION_FAILED"
				| "NETWORK_ERROR";
			readonly formErrorKey: UiKey;
			readonly fieldErrors: InquiryFieldErrorMap;
	  };

export interface ClientFormMessages {
	readonly submitting: string;
	readonly successTitle: string;
	readonly successBody: string;
	readonly errorTitle: string;
	readonly validation: string;
	readonly consent: string;
	readonly rate: string;
	readonly submission: string;
	readonly network: string;
	readonly focusStatus: string;
	readonly fieldErrors: Readonly<Record<string, string>>;
}

const brandConfig = brandConfigJson as unknown as {
	readonly legal?: { readonly privacyPolicyVersion?: string };
};

export const DEFAULT_INQUIRY_POLICY_VERSION =
	brandConfig.legal?.privacyPolicyVersion || "placeholder-policy-v1";

export function isPublicSubjectCollection(value: unknown): value is PublicSubjectCollection {
	return (
		typeof value === "string" &&
		(PUBLIC_SUBJECT_COLLECTIONS as readonly string[]).includes(value)
	);
}

/**
 * subjectRef.id must be a public URL slug, never an EmDash database ULID or
 * an internal Project/evidence identifier. The collection is allow-listed.
 */
export function sanitizeSubjectRef(input: unknown): InquirySubjectRef | null {
	if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
	const candidate = input as Record<string, unknown>;
	if (!isPublicSubjectCollection(candidate.collection)) return null;
	const slug = normalizePublicSlug(
		typeof candidate.id === "string" ? candidate.id : undefined,
	);
	if (!slug) return null;
	return { collection: candidate.collection, id: slug };
}

export function buildInquiryPayload(
	input: InquiryPayloadInput,
	now: Date = new Date(),
): InquiryRequestPayload {
	if (!INQUIRY_TYPES.includes(input.inquiryType)) {
		throw new RangeError("Unsupported inquiry type");
	}
	if (input.subjectRef && !sanitizeSubjectRef(input.subjectRef)) {
		throw new RangeError("subjectRef must reference a public collection slug");
	}
	const policyVersion = (input.policyVersion ?? DEFAULT_INQUIRY_POLICY_VERSION).trim();
	if (!policyVersion) throw new RangeError("A consent policy version is required");

	const company = input.company?.trim();
	const website = input.website?.trim();
	const subjectRef = input.subjectRef ? sanitizeSubjectRef(input.subjectRef) : null;
	return {
		name: input.name.trim(),
		contact: input.contact.trim(),
		...(company ? { company } : {}),
		inquiryType: input.inquiryType,
		...(subjectRef ? { subjectRef } : {}),
		message: input.message.trim(),
		consent: {
			policyVersion,
			accepted: input.consentAccepted === true,
			timestamp: now.toISOString(),
		},
		...(website ? { website } : {}),
	};
}

function canonicalField(field: string): string {
	const normalized = field.trim();
	if (normalized === "subjectRef.id" || normalized === "subject" || normalized === "subject_ref") {
		return "subjectRef";
	}
	if (
		normalized === "inquiry_type" ||
		normalized === "inquiry-type" ||
		normalized === "type"
	) {
		return "inquiryType";
	}
	if (normalized.startsWith("consent")) return "consent";
	return normalized;
}

function fieldErrorKey(field: string): UiKey {
	switch (canonicalField(field)) {
		case "name":
			return "form.fieldError.name";
		case "contact":
			return "form.fieldError.contact";
		case "company":
			return "form.fieldError.company";
		case "inquiryType":
			return "form.fieldError.inquiryType";
		case "message":
			return "form.fieldError.message";
		case "consent":
			return "form.fieldError.consent";
		case "subjectRef":
			return "form.fieldError.subject";
		default:
			return "form.fieldError.generic";
	}
}

function mapServerFields(fields: unknown): InquiryFieldErrorMap {
	if (typeof fields !== "object" || fields === null || Array.isArray(fields)) return {};
	const result: Record<string, UiKey> = {};
	for (const field of Object.keys(fields as Record<string, unknown>)) {
		const canonical = canonicalField(field);
		if ((INQUIRY_FIELD_NAMES as readonly string[]).includes(canonical) || canonical === "form") {
			result[canonical] = fieldErrorKey(field);
		}
	}
	return result;
}

/**
 * Map only documented status/code envelopes. Raw server messages, stack
 * traces, and unknown fields are never surfaced to visitors.
 */
export function mapInquiryResponse(status: number, body: unknown): InquirySubmissionResult {
	if (typeof body !== "object" || body === null || Array.isArray(body)) {
		return {
			kind: "error",
			code: "SUBMISSION_FAILED",
			formErrorKey: "form.error.submission",
			fieldErrors: {},
		};
	}
	const record = body as Record<string, unknown>;
	if (
		status === 201 &&
		record.ok === true &&
		typeof record.submissionId === "string" &&
		record.submissionId.trim().length > 0
	) {
		return { kind: "success", submissionId: record.submissionId.trim() };
	}

	const error = record.error;
	const code =
		typeof error === "object" && error !== null && !Array.isArray(error)
			? (error as Record<string, unknown>).code
			: undefined;
	if (status === 400 || code === "VALIDATION_ERROR") {
		const fields =
			typeof error === "object" && error !== null && !Array.isArray(error)
				? mapServerFields((error as Record<string, unknown>).fields)
				: {};
		return {
			kind: "error",
			code: "VALIDATION_ERROR",
			formErrorKey: "form.error.validation",
			fieldErrors: fields,
		};
	}
	if (status === 403 || code === "CONSENT_OR_ORIGIN_REQUIRED") {
		return {
			kind: "error",
			code: "CONSENT_OR_ORIGIN_REQUIRED",
			formErrorKey: "form.error.consent",
			fieldErrors: { consent: "form.fieldError.consent" },
		};
	}
	if (status === 429 || code === "RATE_LIMITED") {
		return {
			kind: "error",
			code: "RATE_LIMITED",
			formErrorKey: "form.error.rate",
			fieldErrors: {},
		};
	}
	return {
		kind: "error",
		code: "SUBMISSION_FAILED",
		formErrorKey: "form.error.submission",
		fieldErrors: {},
	};
}

export function mapNetworkFailure(): InquirySubmissionResult {
	return {
		kind: "error",
		code: "NETWORK_ERROR",
		formErrorKey: "form.error.network",
		fieldErrors: {},
	};
}

export function getClientFormMessages(localeInput: unknown): ClientFormMessages {
	const { t } = createTranslator(localeInput);
	const fieldErrors: Record<string, string> = {};
	for (const field of [
		"name",
		"contact",
		"company",
		"inquiryType",
		"message",
		"consent",
		"subjectRef",
		"website",
		"form",
	]) {
		fieldErrors[field] = t(fieldErrorKey(field));
	}
	return {
		submitting: t("form.submitting"),
		successTitle: t("form.successTitle"),
		successBody: t("form.successBody"),
		errorTitle: t("form.errorTitle"),
		validation: t("form.error.validation"),
		consent: t("form.error.consent"),
		rate: t("form.error.rate"),
		submission: t("form.error.submission"),
		network: t("form.error.network"),
		focusStatus: t("form.focusStatus"),
		fieldErrors,
	};
}
