import { PluginStorageRepository } from "emdash";
import { getDb } from "emdash/runtime";

import {
	ADVERTISING_GOVERNANCE_PLUGIN_ID,
	normalizePrivateEvidenceReference,
	normalizeProjectGrant,
	privateEvidenceStorageKey,
	projectGrantStorageKey,
	type PrivateEvidenceReference,
	type ProjectAccessGrant,
	type ProjectAccessRepository,
	type ProjectAuditRecord,
} from "../../plugins/advertising-governance/index.ts";

type HostDb = Awaited<ReturnType<typeof getDb>>;
type GetHostDb = () => Promise<HostDb> | HostDb;

export interface HostProjectAccessRepositoryDependencies {
	/**
	 * Request-scoped host database resolver. Defaults to EmDash's runtime
	 * `getDb()`, which must be called lazily inside each repository method.
	 */
	readonly getDb?: GetHostDb;
}

interface CompiledStorageStatement {
	readonly sql: string;
	readonly parameters: readonly unknown[];
}

interface AtomicBatchAdapter {
	executeAtomicBatch(queries: readonly CompiledStorageStatement[]): Promise<unknown>;
}

const STORAGE_COLLECTIONS = {
	grants: {
		name: "project_access_grants",
		indexes: ["userId", "projectId"],
	},
	audit: {
		name: "project_audit_log",
		indexes: ["projectId", "actorId", "action", "result", "timestamp"],
	},
	evidence: {
		name: "private_evidence_index",
		indexes: ["projectId", "mediaId"],
	},
} as const;

function repositories(db: HostDb) {
	return {
		grants: new PluginStorageRepository<ProjectAccessGrant>(
			db,
			ADVERTISING_GOVERNANCE_PLUGIN_ID,
			STORAGE_COLLECTIONS.grants.name,
			[...STORAGE_COLLECTIONS.grants.indexes],
		),
		audit: new PluginStorageRepository<ProjectAuditRecord>(
			db,
			ADVERTISING_GOVERNANCE_PLUGIN_ID,
			STORAGE_COLLECTIONS.audit.name,
			[...STORAGE_COLLECTIONS.audit.indexes],
		),
		evidence: new PluginStorageRepository<PrivateEvidenceReference>(
			db,
			ADVERTISING_GOVERNANCE_PLUGIN_ID,
			STORAGE_COLLECTIONS.evidence.name,
			[...STORAGE_COLLECTIONS.evidence.indexes],
		),
	};
}

/**
 * Resolve the D1 atomic batch capability exposed by the Cloudflare/Kysely
 * adapter used by EmDash. Each statement in one `executeAtomicBatch` call is
 * submitted to D1 `batch()`, which D1 applies atomically.
 */
function atomicBatchAdapter(db: HostDb): AtomicBatchAdapter | null {
	try {
		const executor = (db as unknown as {
			getExecutor?: () => { adapter?: unknown };
		}).getExecutor?.();
		const adapter = executor?.adapter;
		if (
			adapter &&
			typeof adapter === "object" &&
			"executeAtomicBatch" in adapter &&
			typeof (adapter as { executeAtomicBatch?: unknown }).executeAtomicBatch === "function"
		) {
			return adapter as AtomicBatchAdapter;
		}
	} catch {
		// Fall through to the regular Kysely transaction path.
	}
	return null;
}

/**
 * Host-owned Project access repository backed by EmDash plugin storage.
 *
 * Grant writes are committed together with their success audit record:
 * - on Cloudflare D1, both upserts are compiled into one atomic D1 batch;
 * - on other Kysely dialects, both upserts run in one database transaction.
 *
 * The repository never falls back to two independent writes. If the atomic
 * commit fails, the error propagates and the plugin service records a failure
 * audit and answers with a generic 503 without exposing the previous grant.
 */
export function createHostProjectAccessRepository(
	dependencies: HostProjectAccessRepositoryDependencies = {},
): ProjectAccessRepository {
	const resolveDb: GetHostDb = dependencies.getDb ?? getDb;

	return {
		async getGrant(userId, projectId) {
			const db = await resolveDb();
			const value = await repositories(db).grants.get(
				projectGrantStorageKey(userId, projectId),
			);
			return normalizeProjectGrant(value, userId, projectId);
		},

		async getPrivateEvidence(mediaId) {
			const db = await resolveDb();
			const value = await repositories(db).evidence.get(
				privateEvidenceStorageKey(mediaId),
			);
			return normalizePrivateEvidenceReference(value);
		},

		async appendAudit(record) {
			const db = await resolveDb();
			await repositories(db).audit.put(record.auditId, record);
		},

		async commitGrantWithAudit(input) {
			const db = await resolveDb();
			const current = repositories(db);
			const grantKey = projectGrantStorageKey(
				input.grant.userId,
				input.grant.projectId,
			);
			const adapter = atomicBatchAdapter(db);

			if (adapter) {
				const queries = [
					...current.grants.compilePutMany([{ id: grantKey, data: input.grant }]),
					...current.audit.compilePutMany([{ id: input.audit.auditId, data: input.audit }]),
				];
				if (queries.length !== 2) {
					throw new Error("Unexpected Project grant atomic batch plan");
				}
				await adapter.executeAtomicBatch(queries);
				return { status: "committed", auditId: input.audit.auditId };
			}

			await db.transaction().execute(async (trx) => {
				const transactional = repositories(trx as unknown as HostDb);
				await transactional.grants.put(grantKey, input.grant);
				await transactional.audit.put(input.audit.auditId, input.audit);
			});
			return { status: "committed", auditId: input.audit.auditId };
		},
	};
}
