import type { EmDashHandlers } from "emdash/astro";

import {
	ADVERTISING_GOVERNANCE_PLUGIN_ID,
	normalizeProjectGrant,
	projectGrantStorageKey,
	type ProjectAccessGrant,
	type ProjectAuditRecord,
} from "../../plugins/advertising-governance/index.ts";

export interface GuardRevisionMetadata {
	readonly collection: string;
	readonly entryId: string;
}

export type GuardRelationProjectScope = "project" | "other" | "unknown";

/**
 * Minimal storage seam used by the native Project API guard. Tests inject an
 * in-memory implementation; production uses EmDash's public Database handle.
 */
export interface ProjectApiGuardStore {
	getGrant(userId: string, projectId: string): Promise<ProjectAccessGrant | null>;
	listGrants(userId: string): Promise<readonly ProjectAccessGrant[]>;
	appendAudit(record: ProjectAuditRecord): Promise<void>;
	getRevisionMetadata(revisionId: string): Promise<GuardRevisionMetadata | null>;
	isGovernancePluginActive(): Promise<boolean>;
	resolveRelationProjectScope(
		relationIdOrSlug: string,
	): Promise<GuardRelationProjectScope>;
}

const PROJECT_GRANTS_COLLECTION = "project_access_grants";
const PROJECT_AUDIT_COLLECTION = "project_audit_log";

function parseGrant(
	data: string,
	expectedUserId?: string,
	expectedProjectId?: string,
): ProjectAccessGrant | null {
	try {
		return normalizeProjectGrant(
			JSON.parse(data),
			expectedUserId,
			expectedProjectId,
		);
	} catch {
		return null;
	}
}

/**
 * Read grants and append audit records through the same plugin storage rows
 * used by BE-02's native plugin. Audit insertion is insert-only; it never
 * updates or deletes a prior audit row.
 */
export function createProjectApiGuardStore(
	db: EmDashHandlers["db"],
): ProjectApiGuardStore {
	return {
		async getGrant(userId, projectId) {
			const row = await db
				.selectFrom("_plugin_storage")
				.select("data")
				.where("plugin_id", "=", ADVERTISING_GOVERNANCE_PLUGIN_ID)
				.where("collection", "=", PROJECT_GRANTS_COLLECTION)
				.where("id", "=", projectGrantStorageKey(userId, projectId))
				.executeTakeFirst();
			if (!row) return null;
			return parseGrant(row.data, userId, projectId);
		},

		async listGrants(userId) {
			const prefix = `grant:${encodeURIComponent(userId)}:`;
			const rows = await db
				.selectFrom("_plugin_storage")
				.select(["id", "data"])
				.where("plugin_id", "=", ADVERTISING_GOVERNANCE_PLUGIN_ID)
				.where("collection", "=", PROJECT_GRANTS_COLLECTION)
				.execute();

			const grants: ProjectAccessGrant[] = [];
			for (const row of rows) {
				if (!row.id.startsWith(prefix)) continue;
				const grant = parseGrant(row.data, userId);
				if (
					grant &&
					row.id === projectGrantStorageKey(grant.userId, grant.projectId)
				) {
					grants.push(grant);
				}
			}
			return grants;
		},

		async appendAudit(record) {
			const timestamp = record.timestamp;
			await db
				.insertInto("_plugin_storage")
				.values({
					plugin_id: ADVERTISING_GOVERNANCE_PLUGIN_ID,
					collection: PROJECT_AUDIT_COLLECTION,
					id: record.auditId,
					data: JSON.stringify(record),
					revision: crypto.randomUUID(),
					created_at: timestamp,
					updated_at: timestamp,
				})
				.execute();
		},

		async getRevisionMetadata(revisionId) {
			const row = await db
				.selectFrom("revisions")
				.select(["collection", "entry_id"])
				.where("id", "=", revisionId)
				.executeTakeFirst();
			return row
				? { collection: row.collection, entryId: row.entry_id }
				: null;
		},

		async resolveRelationProjectScope(relationIdOrSlug) {
			const normalized = relationIdOrSlug.trim().toLowerCase();
			if (!normalized || normalized.length > 300) return "unknown";
			// These are the pack-defined identifiers and the prior Case field
			// alias. Resolve them as Project relations even before a database row
			// exists so a non-Admin request cannot fall through to native access.
			if (normalized === "project" || normalized === "project_cases") {
				return "project";
			}

			const rows = await db
				.selectFrom("_emdash_relations")
				.select(["id", "slug", "parent_collection", "child_collection"])
				.execute();
			const relation = rows.find(
				(row) =>
					row.id.toLowerCase() === normalized ||
					row.slug.toLowerCase() === normalized,
			);
			if (!relation) return "unknown";
			return relation.parent_collection.toLowerCase() === "projects" ||
				relation.child_collection.toLowerCase() === "projects"
				? "project"
				: "other";
		},

		async isGovernancePluginActive() {
			try {
				const row = await db
					.selectFrom("_plugin_state")
					.select("status")
					.where("plugin_id", "=", ADVERTISING_GOVERNANCE_PLUGIN_ID)
					.executeTakeFirst();
				// Config plugins with no state row are enabled by default.
				return row === undefined || row.status === "active";
			} catch {
				return false;
			}
		},
	};
}
