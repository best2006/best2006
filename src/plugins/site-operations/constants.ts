export const SITE_OPERATIONS_PLUGIN_ID = "site-operations";
export const SITE_OPERATIONS_PLUGIN_VERSION = "1.0.0";

/**
 * Storage collections owned by the site-operations native plugin.
 *
 * Indexes are used both by EmDash's storage-index materialization and by
 * PluginStorageRepository query validation. Only the fields listed here may be
 * used in `query({ where, orderBy })` calls.
 */
export const SITE_OPERATIONS_COLLECTIONS = {
	inquiries: {
		name: "inquiries",
		indexes: ["status", "createdAt", "inquiryType", "subjectCollection"],
	},
	inquiryAuditLog: {
		name: "inquiry_audit_log",
		indexes: ["inquiryId", "createdAt", "actorId", "action"],
	},
	inquiryNotifications: {
		name: "inquiry_notifications",
		indexes: ["inquiryId", "status", "createdAt", "channel"],
	},
	inquiryRateLimits: {
		name: "inquiry_rate_limits",
		indexes: ["expiresAt"],
	},
	operationRuns: {
		name: "operation_runs",
		indexes: ["kind", "status", "initiativeKey", "startedAt"],
	},
	operationItems: {
		name: "operation_items",
		indexes: ["runId", "kind", "targetId", "status", "createdAt"],
	},
	siteConfig: {
		name: "site_config",
		indexes: ["status", "updatedAt"],
	},
} as const;

export const SITE_OPERATIONS_STORAGE: Record<
	collectionName,
	{ indexes: string[] }
> = {
	inquiries: { indexes: [...SITE_OPERATIONS_COLLECTIONS.inquiries.indexes] },
	inquiry_audit_log: {
		indexes: [...SITE_OPERATIONS_COLLECTIONS.inquiryAuditLog.indexes],
	},
	inquiry_notifications: {
		indexes: [...SITE_OPERATIONS_COLLECTIONS.inquiryNotifications.indexes],
	},
	inquiry_rate_limits: {
		indexes: [...SITE_OPERATIONS_COLLECTIONS.inquiryRateLimits.indexes],
	},
	operation_runs: {
		indexes: [...SITE_OPERATIONS_COLLECTIONS.operationRuns.indexes],
	},
	operation_items: {
		indexes: [...SITE_OPERATIONS_COLLECTIONS.operationItems.indexes],
	},
	site_config: { indexes: [...SITE_OPERATIONS_COLLECTIONS.siteConfig.indexes] },
};

type collectionName =
	| "inquiries"
	| "inquiry_audit_log"
	| "inquiry_notifications"
	| "inquiry_rate_limits"
	| "operation_runs"
	| "operation_items"
	| "site_config";

export const SITE_CONFIG_KEY = "enterprise";
export const SITE_INIT_INITIATIVE_KEY = "site-init:brand-navigation-modules:v1";
export const ENTERPRISE_DRAFTS_INITIATIVE_KEY =
	"enterprise-drafts:advertising.template.enterprise-drafts:v1";

export const DEFAULT_SITE_LOCALE = "zh-cn";

export const PRIVATE_EVIDENCE_COLLECTION = "private_evidence_blobs";
export const PRIVATE_EVIDENCE_STORAGE_PREFIX = "d1-blob://private-evidence/";
export const PRIVATE_EVIDENCE_MAX_BYTES = 5 * 1024 * 1024;
export const PRIVATE_EVIDENCE_CHUNK_BYTES = 256 * 1024;
