export const INQUIRY_MAX_BODY_BYTES = 16 * 1024;
export const INQUIRY_TYPES = ["contact", "product", "project"] as const;
export type InquiryType = (typeof INQUIRY_TYPES)[number];

export const INQUIRY_PUBLIC_SUBJECT_COLLECTIONS = [
	"products",
	"cases",
	"solutions",
	"services",
] as const;
export type InquiryPublicSubjectCollection =
	(typeof INQUIRY_PUBLIC_SUBJECT_COLLECTIONS)[number];

export interface InquirySubjectReference {
	readonly collection: InquiryPublicSubjectCollection;
	readonly id: string;
}

export interface NormalizedInquiry {
	readonly name: string;
	readonly contact: string;
	readonly company?: string;
	readonly inquiryType: InquiryType;
	readonly subjectRef?: InquirySubjectReference;
	readonly message: string;
	readonly consent: {
		readonly policyVersion: string;
		readonly accepted: true;
		readonly clientTimestamp: string;
	};
}

export type InquiryNotificationStatus =
	| "pending"
	| "sent"
	| "not_configured"
	| "failed";

export interface InquirySubmissionRecord {
	readonly id: string;
	readonly createdAt: string;
	readonly name: string;
	readonly contact: string;
	readonly company?: string;
	readonly inquiryType: InquiryType;
	readonly subjectRef?: InquirySubjectReference;
	readonly message: string;
	readonly consent: {
		readonly policyVersion: string;
		readonly accepted: true;
		readonly clientTimestamp: string;
		readonly serverTimestamp: string;
	};
	readonly abusePrevention: {
		readonly clientKeyHash: string;
		readonly fingerprint: string;
	};
	readonly notificationStatus: InquiryNotificationStatus;
}

export interface InquiryRateLimitInput {
	readonly clientKeyHash: string;
	readonly fingerprint: string;
	readonly now: number;
}

export type InquiryRateLimitResult =
	| { readonly allowed: true }
	| { readonly allowed: false; readonly retryAfterSeconds: number };

export interface InquiryRateLimiter {
	consume(input: InquiryRateLimitInput): Promise<InquiryRateLimitResult>;
}

export interface InquirySubmissionStore {
	save(record: InquirySubmissionRecord): Promise<void>;
	markNotification?(
		submissionId: string,
		status: Exclude<InquiryNotificationStatus, "pending">,
	): Promise<void>;
}

export type InquiryNotificationResult =
	| { readonly status: "sent"; readonly providerReference?: string }
	| { readonly status: "not_configured" }
	| { readonly status: "failed"; readonly reasonCode?: string };

export interface InquiryNotifier {
	deliver(record: InquirySubmissionRecord): Promise<InquiryNotificationResult>;
}

export type PublicSubjectVerification =
	| { readonly status: "public" }
	| { readonly status: "not_found" }
	| { readonly status: "error" };

export interface PublicSubjectDirectory {
	verify(
		collection: InquiryPublicSubjectCollection,
		slug: string,
	): Promise<PublicSubjectVerification>;
}

export interface InquiryLogger {
	info(message: string, meta?: Record<string, unknown>): void;
	warn(message: string, meta?: Record<string, unknown>): void;
	error(message: string, meta?: Record<string, unknown>): void;
}

export interface InquiryDependencies {
	readonly acceptedConsentVersions: readonly string[];
	readonly store: InquirySubmissionStore;
	readonly rateLimiter: InquiryRateLimiter;
	readonly notifier?: InquiryNotifier;
	readonly subjectDirectory: PublicSubjectDirectory;
	readonly now?: () => Date;
	readonly createId?: () => string;
	readonly logger?: InquiryLogger;
	readonly maxBodyBytes?: number;
}

export interface InquiryRequestMeta {
	readonly clientId?: string;
}

export interface InquiryDomainResult {
	readonly status: number;
	readonly body: unknown;
	readonly headers?: Readonly<Record<string, string>>;
}

