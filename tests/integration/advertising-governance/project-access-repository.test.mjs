import assert from "node:assert/strict";
import test from "node:test";

import { createHostProjectAccessRepository } from "../../../src/integrations/advertising-governance/project-access-repository.ts";
import { createAdvertisingGovernanceHostPlugin } from "../../../src/integrations/advertising-governance/plugin-entry.ts";

const PLUGIN_ID = "advertising-governance";

const GRANT = Object.freeze({
	userId: "editor-2",
	projectId: "project-1",
	access: "enterprise_editor",
	restrictedFields: ["evidence_refs"],
});

const AUDIT = Object.freeze({
	auditId: "audit-20261219-1",
	action: "project.permission.update",
	actorId: "admin-1",
	projectId: "project-1",
	result: "allowed",
	timestamp: "2026-12-19T00:00:00.000Z",
	requestId: "req-1",
	changedFieldsSummary: ["access", "restrictedFields"],
});

function storageKey(pluginId, collection, id) {
	return `${pluginId}\u0000${collection}\u0000${id}`;
}

/**
 * Minimal Kysely-shaped fake covering only the calls made by
 * PluginStorageRepository and the host repository. The adapter mirrors the
 * Cloudflare D1 adapter: one executeAtomicBatch call applies every statement
 * or none of them.
 */
function createFakeHostDb(options = {}) {
	const atomicBatch = options.atomicBatch !== false;
	const state = {
		atomicBatches: [],
		transactionCalls: 0,
		rows: new Map(),
	};

	const getRow = (storage, pluginId, collection, id) =>
		storage.get(storageKey(pluginId, collection, id));

	const applyStatement = (storage, statement) => {
		const payload = JSON.parse(statement.parameters[0]);
		const { row, update } = payload;
		const key = storageKey(row.plugin_id, row.collection, row.id);
		const existing = storage.get(key);
		const data =
			existing && update
				? { ...JSON.parse(existing.data), ...JSON.parse(update.data) }
				: JSON.parse(row.data);
		storage.set(key, {
			plugin_id: row.plugin_id,
			collection: row.collection,
			id: row.id,
			data: JSON.stringify(data),
			revision: update?.revision ?? row.revision,
			created_at: existing?.created_at ?? row.created_at,
			updated_at: update?.updated_at ?? row.updated_at,
		});
	};

	const buildDb = (storage) => {
		const db = {
			insertInto(table) {
				assert.equal(table, "_plugin_storage");
				let row = null;
				let update = null;
				const builder = {
					values(value) {
						row = value;
						return builder;
					},
					onConflict(callback) {
						callback({
							columns() {
								return {
									doUpdateSet(set) {
										update = set;
										return builder;
									},
								};
							},
						});
						return builder;
					},
					compile() {
						return {
							sql: "insert into _plugin_storage ...",
							parameters: [JSON.stringify({ row, update })],
						};
					},
					async execute() {
						applyStatement(storage, builder.compile());
					},
				};
				return builder;
			},
			selectFrom(table) {
				assert.equal(table, "_plugin_storage");
				const where = {};
				const builder = {
					select() {
						return builder;
					},
					where(column, operator, value) {
						assert.equal(operator, "=");
						where[column] = value;
						return builder;
					},
					async executeTakeFirst() {
						const row = getRow(
							storage,
							where.plugin_id,
							where.collection,
							where.id,
						);
						return row ? { data: row.data } : undefined;
					},
				};
				return builder;
			},
			transaction() {
				return {
					async execute(callback) {
						state.transactionCalls += 1;
						if (options.failTransaction) {
							throw new Error("SECRET_TRANSACTION_FAILURE");
						}
						const working = new Map(storage);
						const trx = buildDb(working);
						const result = await callback(trx);
						for (const [key, value] of working) storage.set(key, value);
						return result;
					},
				};
			},
			getExecutor() {
				if (!atomicBatch) return { adapter: {} };
				return {
					adapter: {
						async executeAtomicBatch(queries) {
							state.atomicBatches.push(
								queries.map((query) => ({ ...query })),
							);
							if (options.failBatch) {
								throw new Error("SECRET_D1_BATCH_FAILURE");
							}
							for (const query of queries) applyStatement(storage, query);
							return [];
						},
					},
				};
			},
		};
		return db;
	};

	const db = buildDb(state.rows);
	return {
		db,
		state,
		read(collection, id) {
			const row = getRow(state.rows, PLUGIN_ID, collection, id);
			return row ? JSON.parse(row.data) : null;
		},
	};
}

test("atomic grant commit uses one D1 atomic batch containing grant and success audit", async () => {
	const fake = createFakeHostDb();
	const repository = createHostProjectAccessRepository({ getDb: async () => fake.db });

	assert.equal(await repository.getGrant(GRANT.userId, GRANT.projectId), null);

	const result = await repository.commitGrantWithAudit({ grant: GRANT, audit: AUDIT });
	assert.deepEqual(result, { status: "committed", auditId: AUDIT.auditId });
	assert.equal(fake.state.atomicBatches.length, 1);
	assert.equal(fake.state.atomicBatches[0].length, 2);
	assert.equal(fake.state.transactionCalls, 0);

	assert.deepEqual(await repository.getGrant(GRANT.userId, GRANT.projectId), GRANT);
	assert.equal(fake.read("project_access_grants", `grant:${GRANT.userId}:${GRANT.projectId}`).userId, GRANT.userId);
	assert.deepEqual(fake.read("project_audit_log", AUDIT.auditId), AUDIT);

	await repository.appendAudit({ ...AUDIT, auditId: "audit-2", result: "denied" });
	assert.equal(fake.read("project_audit_log", "audit-2").result, "denied");
});

test("failed D1 atomic batch commits neither grant nor audit and never opens a second path", async () => {
	const fake = createFakeHostDb({ failBatch: true });
	const repository = createHostProjectAccessRepository({ getDb: async () => fake.db });

	await assert.rejects(
		() => repository.commitGrantWithAudit({ grant: GRANT, audit: AUDIT }),
		/SECRET_D1_BATCH_FAILURE/,
	);
	assert.equal(fake.state.atomicBatches.length, 1);
	assert.equal(fake.state.transactionCalls, 0);
	assert.equal(await repository.getGrant(GRANT.userId, GRANT.projectId), null);
	assert.equal(fake.read("project_audit_log", AUDIT.auditId), null);
});

test("non-D1 adapters commit grant and audit in one Kysely transaction", async () => {
	const fake = createFakeHostDb({ atomicBatch: false });
	const repository = createHostProjectAccessRepository({ getDb: async () => fake.db });

	const result = await repository.commitGrantWithAudit({ grant: GRANT, audit: AUDIT });
	assert.deepEqual(result, { status: "committed", auditId: AUDIT.auditId });
	assert.equal(fake.state.atomicBatches.length, 0);
	assert.equal(fake.state.transactionCalls, 1);
	assert.deepEqual(await repository.getGrant(GRANT.userId, GRANT.projectId), GRANT);
	assert.deepEqual(fake.read("project_audit_log", AUDIT.auditId), AUDIT);
});

test("failed transaction leaves neither grant nor audit visible", async () => {
	const fake = createFakeHostDb({ atomicBatch: false, failTransaction: true });
	const repository = createHostProjectAccessRepository({ getDb: async () => fake.db });

	await assert.rejects(
		() => repository.commitGrantWithAudit({ grant: GRANT, audit: AUDIT }),
		/SECRET_TRANSACTION_FAILURE/,
	);
	assert.equal(fake.state.transactionCalls, 1);
	assert.equal(await repository.getGrant(GRANT.userId, GRANT.projectId), null);
	assert.equal(fake.read("project_audit_log", AUDIT.auditId), null);
});

test("host plugin grant route commits through the injected D1 repository", async () => {
	const fake = createFakeHostDb();
	const plugin = createAdvertisingGovernanceHostPlugin({
		getDb: async () => fake.db,
	});

	const response = await plugin.routes["projects/grants/put"].handler({
		user: { id: "admin-1", role: 50 },
		input: {
			userId: GRANT.userId,
			projectId: GRANT.projectId,
			access: GRANT.access,
			restrictedFields: [...GRANT.restrictedFields],
		},
	});

	assert.equal(response.ok, true);
	assert.deepEqual(response.grant, GRANT);
	assert.equal(fake.state.atomicBatches.length, 1);
	assert.equal(fake.state.atomicBatches[0].length, 2);

	const storedGrant = fake.read(
		"project_access_grants",
		`grant:${encodeURIComponent(GRANT.userId)}:${encodeURIComponent(GRANT.projectId)}`,
	);
	assert.deepEqual(storedGrant, GRANT);

	const audits = [...fake.state.rows.values()]
		.filter((row) => row.collection === "project_audit_log")
		.map((row) => JSON.parse(row.data));
	assert.equal(audits.length, 1);
	assert.equal(audits[0].action, "project.permission.update");
	assert.equal(audits[0].result, "allowed");
	assert.equal(audits[0].actorId, "admin-1");
});
