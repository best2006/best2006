import {
	INQUIRY_MAX_BODY_BYTES,
	type InquiryDependencies,
	type InquiryDomainResult,
	type InquiryNotificationStatus,
	type InquiryRequestMeta,
	type InquirySubmissionRecord,
} from "./contracts.ts";
import { isLikelySpam, validateInquiryPayload } from "./validation.ts";

const SAFE_SUBMISSION_ID_RE = /^[A-Za-z0-9._:-]{1,120}$/;
const UNAUTHORIZED_CONSENT_ORIGIN: InquiryDomainResult = {
	status: 403,
	body: {
		ok: false,
		error: { code: "CONSENT_OR_ORIGIN_REQUIRED" },
	},
};

function validationFailure(fields: Readonly<Record<string, string>>, status = 400): InquiryDomainResult {
	return {
		status,
		body: {
			ok: false,
			error: {
				code: "VALIDATION_ERROR",
				fields: { ...fields },
			},
		},
	};
}

function submissionFailure(): InquiryDomainResult {
	return {
		status: 503,
		body: {
			ok: false,
			error: { code: "SUBMISSION_FAILED" },
		},
	};
}

function rateLimited(retryAfterSeconds: number): InquiryDomainResult {
	const retryAfter = Math.max(1, Math.ceil(retryAfterSeconds));
	return {
		status: 429,
		body: {
			ok: false,
			error: { code: "RATE_LIMITED" },
		},
		headers: { "Retry-After": String(retryAfter) },
	};
}

function success(submissionId: string): InquiryDomainResult {
	return {
		status: 201,
		body: { ok: true, submissionId },
	};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseOrigin(value: string | null): string | null {
	if (!value || value === "null") return null;
	try {
		const parsed = new URL(value);
		if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
		return parsed.origin === "null" ? null : parsed.origin;
	} catch {
		return null;
	}
}

/**
 * Same-origin protection for a cookie-authenticated browser origin.
 *
 * The existing FE contract intentionally sends no custom CSRF token, so the
 * server enforces strict Origin equality, rejects Fetch Metadata cross-site
 * requests when present, and accepts only application/json (which cannot be
 * submitted by a classic cross-origin HTML form without CORS preflight).
 */
export function isSameOriginJsonRequest(request: Request): boolean {
	let expectedOrigin: string;
	try {
		expectedOrigin = new URL(request.url).origin;
	} catch {
		return false;
	}
	const suppliedOrigin = parseOrigin(request.headers.get("origin"));
	if (!suppliedOrigin || suppliedOrigin !== expectedOrigin) return false;
	const fetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
	if (fetchSite && fetchSite !== "same-origin") return false;
	const contentType = request.headers.get("content-type") ?? "";
	const mediaType = contentType.split(";", 1)[0]?.trim().toLowerCase();
	return mediaType === "application/json";
}

class BodyReadError extends Error {
	readonly kind: "too_large" | "invalid_encoding" | "unreadable";

	constructor(kind: "too_large" | "invalid_encoding" | "unreadable") {
		super(kind);
		this.name = "BodyReadError";
		this.kind = kind;
	}
}

async function readBoundedBody(request: Request, maxBytes: number): Promise<string> {
	const contentLength = request.headers.get("content-length");
	if (contentLength !== null) {
		const declared = Number(contentLength);
		if (Number.isFinite(declared) && declared > maxBytes) {
			throw new BodyReadError("too_large");
		}
	}
	if (!request.body) return "";

	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel();
				throw new BodyReadError("too_large");
			}
			chunks.push(value);
		}
	} catch (error) {
		if (error instanceof BodyReadError) throw error;
		throw new BodyReadError("unreadable");
	}

	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		throw new BodyReadError("invalid_encoding");
	}
}

function toHex(bytes: Uint8Array): string {
	let result = "";
	for (const byte of bytes) result += byte.toString(16).padStart(2, "0");
	return result;
}

export async function sha256Hex(value: string): Promise<string> {
	const bytes = new TextEncoder().encode(value);
	const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
	return toHex(new Uint8Array(digest));
}

function defaultSubmissionId(): string {
	return `inq_${crypto.randomUUID().replace(/-/g, "")}`;
}

function normalizedSubmissionId(factory: (() => string) | undefined): string {
	let candidate = "";
	try {
		candidate = factory ? factory() : defaultSubmissionId();
	} catch {
		candidate = defaultSubmissionId();
	}
	return typeof candidate === "string" && SAFE_SUBMISSION_ID_RE.test(candidate)
		? candidate
		: defaultSubmissionId();
}

async function computeFingerprint(
	raw: Record<string, unknown>,
	clientKeyHash: string,
): Promise<string> {
	const name = typeof raw.name === "string" ? raw.name.trim().slice(0, 120) : "";
	const contact = typeof raw.contact === "string" ? raw.contact.trim().toLowerCase().slice(0, 254) : "";
	const message = typeof raw.message === "string" ? raw.message.trim().slice(0, 5000) : "";
	let collection = "";
	let id = "";
	if (isRecord(raw.subjectRef)) {
		if (typeof raw.subjectRef.collection === "string") collection = raw.subjectRef.collection.slice(0, 40);
		if (typeof raw.subjectRef.id === "string") id = raw.subjectRef.id.slice(0, 120);
	}
	return sha256Hex(JSON.stringify([clientKeyHash, name, contact, message, collection, id]));
}

function resolveClientId(request: Request, meta: InquiryRequestMeta): string {
	if (typeof meta.clientId === "string" && meta.clientId.trim()) {
		return meta.clientId.trim().slice(0, 200);
	}
	const cfAddress = request.headers.get("cf-connecting-ip")?.trim();
	if (cfAddress) return cfAddress.slice(0, 200);
	return "unknown";
}

function safeLogMeta(meta: Record<string, unknown>): Record<string, unknown> {
	const result: Record<string, unknown> = {};
	for (const key of ["submissionId", "status", "category", "code"]) {
		if (typeof meta[key] === "string") result[key] = meta[key];
	}
	return result;
}

export interface InquiryService {
	handle(request: Request, meta?: InquiryRequestMeta): Promise<InquiryDomainResult>;
}

export function createInquiryService(dependencies: InquiryDependencies): InquiryService {
	const maxBodyBytes = dependencies.maxBodyBytes ?? INQUIRY_MAX_BODY_BYTES;
	const log = (
		level: "info" | "warn" | "error",
		message: string,
		meta: Record<string, unknown> = {},
	): void => {
		if (!dependencies.logger) return;
		const safe = safeLogMeta(meta);
		try {
			dependencies.logger[level](message, safe);
		} catch {
			// Logging must never change the sanitized response.
		}
	};

	return {
		async handle(request, meta = {}) {
			try {
				if (request.method.toUpperCase() !== "POST") {
					return {
						status: 405,
						body: { ok: false, error: { code: "METHOD_NOT_ALLOWED" } },
						headers: { Allow: "POST" },
					};
				}
				if (!isSameOriginJsonRequest(request)) {
					return UNAUTHORIZED_CONSENT_ORIGIN;
				}

				let text: string;
				try {
					text = await readBoundedBody(request, maxBodyBytes);
				} catch (error) {
					if (error instanceof BodyReadError && error.kind === "too_large") {
						return validationFailure({ form: "too_large" }, 413);
					}
					return validationFailure({ form: "invalid_payload" });
				}

				let raw: unknown;
				try {
					raw = JSON.parse(text);
				} catch {
					return validationFailure({ form: "invalid_payload" });
				}
				if (!isRecord(raw)) {
					return validationFailure({ form: "invalid_payload" });
				}

				const now = dependencies.now?.() ?? new Date();
				const clientKeyHash = await sha256Hex(resolveClientId(request, meta));
				const fingerprint = await computeFingerprint(raw, clientKeyHash);

				let limit;
				try {
					limit = await dependencies.rateLimiter.consume({
						clientKeyHash,
						fingerprint,
						now: now.getTime(),
					});
				} catch {
					log("error", "Inquiry rate limiter unavailable", { category: "rate_limiter" });
					return submissionFailure();
				}
				if (!limit.allowed) {
					return rateLimited(limit.retryAfterSeconds);
				}

				// Honeypot: silently accept and discard. No content is stored or sent.
				if (typeof raw.website === "string" && raw.website.trim().length > 0) {
					return success(normalizedSubmissionId(dependencies.createId));
				}

				const validated = validateInquiryPayload(
					raw,
					now,
					dependencies.acceptedConsentVersions,
				);
				if (validated.state === "consent_required") {
					return UNAUTHORIZED_CONSENT_ORIGIN;
				}
				if (validated.state === "invalid") {
					return validationFailure(validated.fields);
				}
				if (validated.websiteFilled) {
					return success(normalizedSubmissionId(dependencies.createId));
				}

				const value = validated.value;
				if (isLikelySpam(value)) {
					log("info", "Inquiry discarded by spam policy", { category: "spam_policy" });
					return success(normalizedSubmissionId(dependencies.createId));
				}

				if (value.subjectRef) {
					let verification;
					try {
						verification = await dependencies.subjectDirectory.verify(
							value.subjectRef.collection,
							value.subjectRef.id,
						);
					} catch {
						log("error", "Inquiry subject verification unavailable", { category: "subject" });
						return submissionFailure();
					}
					if (verification.status === "error") {
						return submissionFailure();
					}
					if (verification.status !== "public") {
						// Missing, draft, private, and unapproved subjects are deliberately
						// indistinguishable from malformed subjectRef values.
						return validationFailure({ subjectRef: "invalid" });
					}
				}

				const submissionId = normalizedSubmissionId(dependencies.createId);
				const createdAt = now.toISOString();
				const record: InquirySubmissionRecord = {
					id: submissionId,
					createdAt,
					name: value.name,
					contact: value.contact,
					...(value.company ? { company: value.company } : {}),
					inquiryType: value.inquiryType,
					...(value.subjectRef ? { subjectRef: value.subjectRef } : {}),
					message: value.message,
					consent: {
						policyVersion: value.consent.policyVersion,
						accepted: true,
						clientTimestamp: value.consent.clientTimestamp,
						serverTimestamp: createdAt,
					},
					abusePrevention: { clientKeyHash, fingerprint },
					notificationStatus: "pending",
				};

				try {
					await dependencies.store.save(record);
				} catch {
					log("error", "Inquiry storage failed", {
						category: "storage",
						submissionId,
					});
					return submissionFailure();
				}

				let notificationStatus: Exclude<InquiryNotificationStatus, "pending"> =
					"not_configured";
				if (dependencies.notifier) {
					try {
						const result = await dependencies.notifier.deliver(record);
						if (
							result.status === "sent" ||
							result.status === "not_configured" ||
							result.status === "failed"
						) {
							notificationStatus = result.status;
						} else {
							notificationStatus = "failed";
						}
					} catch {
						notificationStatus = "failed";
					}
				}

				try {
					await dependencies.store.markNotification?.(submissionId, notificationStatus);
				} catch {
					log("warn", "Inquiry notification status update failed", {
						category: "notification",
						submissionId,
					});
				}
				log(
					notificationStatus === "failed" ? "warn" : "info",
					"Inquiry processed",
					{
						submissionId,
						status: notificationStatus,
						category: "notification",
					},
				);

				// Delivery/provider status is intentionally never included in the public
				// response and no real provider is configured by default.
				return success(submissionId);
			} catch {
				log("error", "Inquiry request failed", { category: "internal" });
				return submissionFailure();
			}
		},
	};
}

