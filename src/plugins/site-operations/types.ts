import type {
	ConditionalDeleteResult,
	ConditionalWriteResult,
	PaginatedResult,
	SeedApplyResult,
	SeedFile,
	SeedMenu,
	VersionedValue,
} from "emdash";

export type StorageWhereValue =
	| string
	| number
	| boolean
	| null
	| { readonly gt?: number | string; readonly gte?: number | string; readonly lt?: number | string; readonly lte?: number | string }
	| { readonly in: Array<string | number> }
	| { readonly startsWith: string };

export interface StorageQueryOptions {
	where?: Record<string, StorageWhereValue>;
	orderBy?: Record<string, "asc" | "desc">;
	limit?: number;
	cursor?: string;
}

import type {
	InquiryNotificationStatus,
	InquiryPublicSubjectCollection,
	InquirySubmissionRecord,
	InquiryType,
} from "../../lib/content/inquiry/contracts.ts";

export class SiteOperationsError extends Error {
	readonly code: string;
	readonly status: number;
	readonly details?: Record<string, unknown>;

	constructor(
		code: string,
		status: number,
		message: string,
		details?: Record<string, unknown>,
	) {
		super(message);
		this.name = "SiteOperationsError";
		this.code = code;
		this.status = status;
		this.details = details;
	}
}

/**
 * Portable subset of EmDash's `StorageCollection<T>` used by the
 * site-operations domain services. Both `ctx.storage.<collection>` and
 * `PluginStorageRepository<T>` satisfy this shape.
 */
export interface StorageCollectionLike<T> {
	get(id: string): Promise<T | null>;
	getVersioned(id: string): Promise<VersionedValue<T> | null>;
	put(id: string, data: T): Promise<void>;
	delete(id: string): Promise<boolean>;
	compareAndSet(
		id: string,
		expectedRevision: string | null,
		data: T,
	): Promise<ConditionalWriteResult>;
	compareAndDelete(id: string, expectedRevision: string): Promise<ConditionalDeleteResult>;
	query(options?: StorageQueryOptions): Promise<PaginatedResult<{ id: string; data: T }>>;
	count(where?: Record<string, StorageWhereValue>): Promise<number>;
}

export const INQUIRY_STATUSES = [
	"new",
	"in_review",
	"contacted",
	"closed",
	"spam",
] as const;
export type InquiryStatus = (typeof INQUIRY_STATUSES)[number];

export interface StoredInquiry extends InquirySubmissionRecord {
	readonly schemaVersion: 1;
	readonly status: InquiryStatus;
	readonly updatedAt: string;
	readonly revision: number;
	readonly statusUpdatedAt?: string;
	readonly statusUpdatedBy?: string;
	/** Top-level copy of `subjectRef.collection` so it can be indexed/queried. */
	readonly subjectCollection?: InquiryPublicSubjectCollection;
}

export const INQUIRY_AUDIT_ACTIONS = [
	"submitted",
	"status_changed",
	"notification_recorded",
] as const;
export type InquiryAuditAction = (typeof INQUIRY_AUDIT_ACTIONS)[number];

export interface InquiryAuditRecord {
	readonly auditId: string;
	readonly inquiryId: string;
	readonly action: InquiryAuditAction;
	readonly actorId: string;
	readonly actorRole?: number;
	readonly fromStatus?: InquiryStatus;
	readonly toStatus?: InquiryStatus;
	readonly note?: string;
	readonly createdAt: string;
}

export type InquiryNotificationChannel = "internal";

export interface InquiryNotificationRecord {
	readonly notificationId: string;
	readonly inquiryId: string;
	readonly channel: InquiryNotificationChannel;
	readonly target: string;
	readonly status: Exclude<InquiryNotificationStatus, "pending">;
	readonly providerReference?: string;
	readonly reasonCode?: string;
	readonly createdAt: string;
	readonly deliveredAt?: string;
}

export interface RateLimitBucket {
	readonly scope: "client" | "global";
	readonly key: string;
	readonly windowStart: number;
	readonly expiresAt: number;
	readonly count: number;
	readonly updatedAt: string;
}

export const OPERATION_KINDS = [
	"site-init",
	"enterprise-draft-init",
	"rollback",
] as const;
export type OperationKind = (typeof OPERATION_KINDS)[number];

export type OperationRunStatus =
	| "in_progress"
	| "succeeded"
	| "failed"
	| "rolled_back"
	| "rollback_partial";

export interface OperationRunRecord {
	readonly runId: string;
	readonly kind: OperationKind;
	readonly initiativeKey: string;
	readonly status: OperationRunStatus;
	readonly startedAt: string;
	readonly finishedAt?: string;
	readonly actorId: string;
	readonly actorRole?: number;
	readonly source?: Record<string, unknown>;
	readonly planHash?: string;
	readonly summary?: Record<string, unknown>;
	readonly error?: { readonly code: string; readonly message: string };
	readonly targetRunId?: string;
	readonly rolledBackAt?: string;
	readonly rolledBackBy?: string;
}

export type OperationItemKind =
	| "menu"
	| "site-setting"
	| "site-config"
	| "content";

export type OperationItemStatus =
	| "created"
	| "updated"
	| "deferred"
	| "skipped"
	| "failed"
	| "deleted"
	| "restored"
	| "skipped_modified";

export interface OperationItemRecord {
	readonly itemId: string;
	readonly runId: string;
	readonly kind: OperationItemKind;
	readonly targetId: string;
	readonly targetKey: string;
	readonly status: OperationItemStatus;
	readonly reason?: string;
	readonly collection?: string;
	readonly slug?: string;
	readonly locale?: string;
	readonly menuName?: string;
	readonly previous?: unknown;
	readonly snapshot?: unknown;
	readonly details?: Record<string, unknown>;
	readonly createdAt: string;
}

export interface SiteConfigSnapshot {
	readonly schemaVersion: 1;
	readonly status: "placeholder" | "verified";
	readonly source: Record<string, unknown>;
	readonly brand: Record<string, unknown>;
	readonly modules: Record<string, unknown>;
	readonly privacyPolicyVersion: string;
	readonly verified?: { readonly at: string; readonly by: string };
	readonly updatedAt: string;
	readonly runId: string;
}

export interface MenuItemSnapshot {
	readonly id: string;
	readonly parentId: string | null;
	readonly sortOrder: number;
	readonly type: string;
	readonly label: string;
	readonly customUrl: string | null;
	readonly referenceCollection: string | null;
	readonly referenceId: string | null;
	readonly target: string | null;
	readonly locale: string;
}

export interface MenuSnapshot {
	readonly menuId: string;
	readonly name: string;
	readonly label: string;
	readonly locale: string;
	readonly updatedAt: string;
	readonly items: readonly MenuItemSnapshot[];
}

export interface ContentSnapshot {
	readonly id: string;
	readonly collection: string;
	readonly slug: string | null;
	readonly locale: string;
	readonly status: string;
	readonly updatedAt: string;
	readonly data: Record<string, unknown>;
}

export interface OperationSeedResult {
	readonly result: SeedApplyResult;
}

/**
 * Persistence and EmDash host port consumed by site-operations services.
 * The production implementation is backed by PluginStorageRepository on D1 /
 * local SQLite; tests use the same implementation against a real SQLite DB.
 */
export interface SiteOperationsRepository {
	readonly inquiries: StorageCollectionLike<StoredInquiry>;
	readonly inquiryAudit: StorageCollectionLike<InquiryAuditRecord>;
	readonly inquiryNotifications: StorageCollectionLike<InquiryNotificationRecord>;
	readonly rateLimits: StorageCollectionLike<RateLimitBucket>;
	readonly operationRuns: StorageCollectionLike<OperationRunRecord>;
	readonly operationItems: StorageCollectionLike<OperationItemRecord>;
	readonly siteConfig: StorageCollectionLike<SiteConfigSnapshot>;

	/** Native EmDash menus. */
	listMenus(locale?: string): Promise<
		Array<{ readonly id: string; readonly name: string; readonly label: string; readonly locale: string }>
	>;
	applyMenus(seed: SeedFile, options?: { readonly includeContent?: boolean }): Promise<SeedApplyResult>;
	getMenuSnapshot(name: string, locale?: string): Promise<MenuSnapshot | null>;
	deleteMenuSnapshot(snapshot: MenuSnapshot): Promise<boolean>;

	/** Native EmDash site settings (options table). */
	getSiteSettingOptions(keys: readonly string[]): Promise<Record<string, unknown>>;
	setSiteSettingOptions(
		updates: Readonly<Record<string, unknown>>,
		deletions?: readonly string[],
	): Promise<void>;

	/** Native EmDash content collections. */
	hasCollection(slug: string): Promise<boolean>;
	findContentBySlug(
		collection: string,
		slug: string,
		locale?: string,
	): Promise<ContentSnapshot | null>;
	findContentById(collection: string, id: string): Promise<ContentSnapshot | null>;
	/** Detect soft-deleted rows that still reserve a slug in applySeed. */
	findTrashedContentBySlug(
		collection: string,
		slug: string,
		locale?: string,
	): Promise<{ readonly id: string; readonly status: string } | null>;
	applySeedContent(seed: SeedFile): Promise<SeedApplyResult>;
	softDeleteContent(collection: string, id: string): Promise<boolean>;
}

/** Input/output for the optional private evidence write route. */
export interface PrivateEvidencePutInput {
	readonly projectId: string;
	readonly mediaId: string;
	readonly contentType: string;
	readonly filename: string;
	readonly bytesBase64: string;
}

export interface PrivateEvidencePutResult {
	readonly projectId: string;
	readonly mediaId: string;
	readonly storageKey: string;
	readonly size: number;
	readonly sha256: string;
	readonly chunkCount: number;
}

export type InquirySummary = Pick<
	StoredInquiry,
	| "id"
	| "status"
	| "createdAt"
	| "updatedAt"
	| "name"
	| "contact"
	| "company"
	| "inquiryType"
	| "subjectRef"
	| "notificationStatus"
	| "revision"
>;

export interface InquiryListResult {
	readonly items: readonly InquirySummary[];
	readonly cursor?: string;
	readonly hasMore: boolean;
}

export interface InquiryDetailResult {
	readonly inquiry: StoredInquiry;
	readonly audit: readonly InquiryAuditRecord[];
	readonly notifications: readonly InquiryNotificationRecord[];
}

export interface InquiryUpdateStatusInput {
	readonly inquiryId: string;
	readonly status: InquiryStatus;
	readonly note?: string;
	readonly expectedRevision?: number;
	readonly actor: { readonly id: string; readonly role: number };
}

export interface InquiryUpdateStatusResult {
	readonly inquiry: StoredInquiry;
	readonly audit?: InquiryAuditRecord;
	readonly changed: boolean;
}

export type InquiryTypeValue = InquiryType;

/** Menu input used by the site-init service. */
export interface PlannedMenu {
	readonly name: string;
	readonly label: string;
	readonly locale: string;
	readonly menu: SeedMenu;
}
