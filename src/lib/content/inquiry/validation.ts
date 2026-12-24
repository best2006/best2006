import {
	INQUIRY_PUBLIC_SUBJECT_COLLECTIONS,
	INQUIRY_TYPES,
	type InquiryPublicSubjectCollection,
	type InquirySubjectReference,
	type InquiryType,
	type NormalizedInquiry,
} from "./contracts.ts";

export type InquiryValidationResult =
	| {
			readonly state: "ok";
			readonly value: NormalizedInquiry;
			readonly websiteFilled: boolean;
	  }
	| { readonly state: "consent_required" }
	| {
			readonly state: "invalid";
			readonly fields: Readonly<Record<string, string>>;
	  };

const ALLOWED_TOP_LEVEL_FIELDS = new Set([
	"name",
	"contact",
	"company",
	"inquiryType",
	"subjectRef",
	"message",
	"consent",
	"website",
]);
const ALLOWED_CONSENT_FIELDS = new Set(["policyVersion", "accepted", "timestamp"]);
const ALLOWED_SUBJECT_FIELDS = new Set(["collection", "id"]);
const SUBJECT_SLUG_RE = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
const ULID_LIKE_RE = /^[0-9a-hjkmnp-tv-z]{26}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_ALLOWED_RE = /^\+?[0-9][0-9().\-\s]{5,30}$/;
const UNICODE_BIDI_AND_CONTROL_RE =
	/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/;
const STRICT_TEXT_CONTROL_RE = /[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
	return Object.prototype.hasOwnProperty.call(record, key);
}

function hasOnlyAllowedFields(
	record: Record<string, unknown>,
	allowed: ReadonlySet<string>,
): boolean {
	return Object.keys(record).every((key) => allowed.has(key));
}

function normalizePlainText(
	value: unknown,
	options: {
		readonly min: number;
		readonly max: number;
		readonly allowNewlines?: boolean;
	},
): string | null {
	if (typeof value !== "string") return null;
	let normalized = value.normalize("NFC");
	if (options.allowNewlines) {
		normalized = normalized.replace(/\r\n?/g, "\n");
		if (UNICODE_BIDI_AND_CONTROL_RE.test(normalized)) return null;
	} else {
		if (STRICT_TEXT_CONTROL_RE.test(normalized)) return null;
	}
	normalized = normalized.trim();
	if (normalized.length < options.min || normalized.length > options.max) return null;
	return normalized;
}

function normalizeOptionalText(
	value: unknown,
	options: { readonly max: number; readonly allowNewlines?: boolean },
): string | undefined | null {
	if (value === undefined || value === null) return undefined;
	if (typeof value !== "string") return null;
	if (value.trim() === "") return undefined;
	return normalizePlainText(value, { min: 1, max: options.max, allowNewlines: options.allowNewlines });
}

function isValidContact(value: string): boolean {
	if (value.length > 254 || UNICODE_BIDI_AND_CONTROL_RE.test(value)) return false;
	if (EMAIL_RE.test(value)) return true;
	if (!PHONE_ALLOWED_RE.test(value)) return false;
	const digits = value.replace(/\D/g, "");
	return digits.length >= 6 && digits.length <= 20;
}

export function normalizePublicSubjectSlug(value: unknown): string | null {
	if (typeof value !== "string") return null;
	if (value.length === 0 || value.length > 120) return null;
	if (value !== value.trim()) return null;
	if (!SUBJECT_SLUG_RE.test(value)) return null;
	if (ULID_LIKE_RE.test(value)) return null;
	return value;
}

export function isInquiryPublicCollection(
	value: unknown,
): value is InquiryPublicSubjectCollection {
	return (
		typeof value === "string" &&
		(INQUIRY_PUBLIC_SUBJECT_COLLECTIONS as readonly string[]).includes(value)
	);
}

function validateSubjectRef(
	value: unknown,
	inquiryType: InquiryType,
): InquirySubjectReference | null {
	if (!isRecord(value) || !hasOnlyAllowedFields(value, ALLOWED_SUBJECT_FIELDS)) return null;
	if (!isInquiryPublicCollection(value.collection)) return null;
	const id = normalizePublicSubjectSlug(value.id);
	if (!id) return null;
	if (value.collection === "products") {
		if (inquiryType !== "product") return null;
	} else if (inquiryType !== "project") {
		return null;
	}
	return { collection: value.collection, id };
}

function validateConsentTimestamp(value: unknown, now: Date): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (!trimmed || trimmed.length > 40) return null;
	const parsed = Date.parse(trimmed);
	if (!Number.isFinite(parsed)) return null;
	const delta = parsed - now.getTime();
	if (delta < -24 * 60 * 60 * 1000 || delta > 5 * 60 * 1000) return null;
	return trimmed;
}

export function validateInquiryPayload(
	raw: unknown,
	now: Date,
	acceptedConsentVersions: readonly string[],
): InquiryValidationResult {
	if (!isRecord(raw) || !hasOnlyAllowedFields(raw, ALLOWED_TOP_LEVEL_FIELDS)) {
		return { state: "invalid", fields: { form: "invalid_payload" } };
	}

	const fields: Record<string, string> = {};

	const name = normalizePlainText(raw.name, { min: 1, max: 120 });
	if (name === null) fields.name = "invalid";

	const contact = normalizePlainText(raw.contact, { min: 3, max: 254 });
	if (contact === null || !isValidContact(contact)) fields.contact = "invalid";

	const company = normalizeOptionalText(raw.company, { max: 200 });
	if (company === null) fields.company = "invalid";

	const inquiryType =
		typeof raw.inquiryType === "string" &&
		(INQUIRY_TYPES as readonly string[]).includes(raw.inquiryType)
			? (raw.inquiryType as InquiryType)
			: null;
	if (!inquiryType) fields.inquiryType = "invalid";

	const message = normalizePlainText(raw.message, {
		min: 1,
		max: 5000,
		allowNewlines: true,
	});
	if (message === null) fields.message = "invalid";

	let subjectRef: InquirySubjectReference | undefined;
	if (raw.subjectRef !== undefined && raw.subjectRef !== null) {
		if (!inquiryType) {
			fields.subjectRef = "invalid";
		} else {
			const candidate = validateSubjectRef(raw.subjectRef, inquiryType);
			if (!candidate) fields.subjectRef = "invalid";
			else subjectRef = candidate;
		}
	}

	let websiteFilled = false;
	if (hasOwn(raw, "website") && raw.website !== undefined && raw.website !== null) {
		if (typeof raw.website !== "string") {
			fields.form = "invalid_payload";
		} else if (raw.website.trim().length > 0) {
			websiteFilled = true;
		}
	}

	if (raw.consent === undefined || raw.consent === null) {
		return { state: "consent_required" };
	}
	if (!isRecord(raw.consent) || !hasOnlyAllowedFields(raw.consent, ALLOWED_CONSENT_FIELDS)) {
		fields.consent = "invalid";
	}

	let policyVersion = "";
	let clientTimestamp = "";
	if (isRecord(raw.consent)) {
		if (raw.consent.accepted !== true) {
			return { state: "consent_required" };
		}
		if (typeof raw.consent.policyVersion !== "string") {
			fields.consent = "invalid";
		} else {
			policyVersion = raw.consent.policyVersion.trim();
			if (!policyVersion || policyVersion.length > 100) {
				fields.consent = "invalid";
			} else if (!acceptedConsentVersions.includes(policyVersion)) {
				fields.consent = "policy_version";
			}
		}
		const timestamp = validateConsentTimestamp(raw.consent.timestamp, now);
		if (!timestamp) fields.consent = "invalid";
		else clientTimestamp = timestamp;
	}

	if (Object.keys(fields).length > 0) {
		return { state: "invalid", fields };
	}

	return {
		state: "ok",
		websiteFilled,
		value: {
			name: name as string,
			contact: contact as string,
			...(company ? { company } : {}),
			inquiryType: inquiryType as InquiryType,
			...(subjectRef ? { subjectRef } : {}),
			message: message as string,
			consent: {
				policyVersion,
				accepted: true,
				clientTimestamp,
			},
		},
	};
}

const URL_PATTERN = /(?:https?:\/\/|www\.)\S+/gi;
const ACTIVE_MARKUP_PATTERN = /(?:<\s*(?:a|script|iframe|img|form|object|embed)\b|\[url=)/i;
const REPEATED_CHARACTER_PATTERN = /(\S)\1{29,}/u;

/**
 * Lightweight deterministic spam heuristics. These only route obvious bot
 * payloads to the same generic success response as the honeypot; they never
 * echo or persist suspicious input.
 */
export function isLikelySpam(value: NormalizedInquiry): boolean {
	const combined = [value.name, value.contact, value.company ?? "", value.message].join("\n");
	const urls = combined.match(URL_PATTERN) ?? [];
	if (urls.length > 2) return true;
	if (ACTIVE_MARKUP_PATTERN.test(combined)) return true;
	if (REPEATED_CHARACTER_PATTERN.test(value.message)) return true;
	return false;
}

