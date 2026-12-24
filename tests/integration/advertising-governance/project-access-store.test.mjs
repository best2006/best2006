import assert from "node:assert/strict";
import test from "node:test";
import { Kysely } from "kysely";
import { createDialect } from "emdash/db/sqlite";

import {
	ADVERTISING_GOVERNANCE_PLUGIN_ID,
	projectGrantStorageKey,
} from "../../../src/plugins/advertising-governance/index.ts";
import { createProjectApiGuardStore } from "../../../src/integrations/advertising-governance/project-access-store.ts";

async function createLocalSqliteDatabase(t) {
	const db = new Kysely({ dialect: createDialect({ url: ":memory:" }) });
	t.after(async () => {
		await db.destroy();
	});

	await db.schema
		.createTable("_plugin_storage")
		.addColumn("plugin_id", "text", (column) => column.notNull())
		.addColumn("collection", "text", (column) => column.notNull())
		.addColumn("id", "text", (column) => column.notNull())
		.addColumn("data", "text", (column) => column.notNull())
		.addColumn("revision", "text", (column) => column.notNull().defaultTo("0"))
		.addColumn("created_at", "text")
		.addColumn("updated_at", "text")
		.addPrimaryKeyConstraint("pk_plugin_storage", ["plugin_id", "collection", "id"])
		.execute();
	await db.schema
		.createTable("_plugin_state")
		.addColumn("plugin_id", "text", (column) => column.primaryKey())
		.addColumn("status", "text", (column) => column.notNull())
		.execute();
	await db.schema
		.createTable("revisions")
		.addColumn("id", "text", (column) => column.primaryKey())
		.addColumn("collection", "text", (column) => column.notNull())
		.addColumn("entry_id", "text", (column) => column.notNull())
		.execute();
	await db.schema
		.createTable("_emdash_relations")
		.addColumn("id", "text", (column) => column.primaryKey())
		.addColumn("slug", "text", (column) => column.notNull())
		.addColumn("parent_collection", "text", (column) => column.notNull())
		.addColumn("child_collection", "text", (column) => column.notNull())
		.execute();
	return db;
}

test("guard store reads grants, appends audit rows, resolves revision metadata, and observes plugin state", async (t) => {
	const db = await createLocalSqliteDatabase(t);
	const store = createProjectApiGuardStore(db);

	const grant = {
		userId: "user-1",
		projectId: "project-1",
		access: "enterprise_editor",
		restrictedFields: ["evidence_refs"],
	};
	await db
		.insertInto("_plugin_storage")
		.values({
			plugin_id: ADVERTISING_GOVERNANCE_PLUGIN_ID,
			collection: "project_access_grants",
			id: projectGrantStorageKey(grant.userId, grant.projectId),
			data: JSON.stringify(grant),
			revision: "grant-rev-1",
			created_at: "2026-12-18T12:00:00.000Z",
			updated_at: "2026-12-18T12:00:00.000Z",
		})
		.execute();
	await db
		.insertInto("_plugin_storage")
		.values({
			plugin_id: ADVERTISING_GOVERNANCE_PLUGIN_ID,
			collection: "project_access_grants",
			id: projectGrantStorageKey("other-user", "project-2"),
			data: JSON.stringify({
				userId: "other-user",
				projectId: "project-2",
				access: "reviewer",
				restrictedFields: [],
			}),
			revision: "grant-rev-2",
			created_at: "2026-12-18T12:00:00.000Z",
			updated_at: "2026-12-18T12:00:00.000Z",
		})
		.execute();

	assert.deepEqual(await store.getGrant("user-1", "project-1"), grant);
	assert.equal(await store.getGrant("user-1", "project-2"), null);
	assert.deepEqual(await store.listGrants("user-1"), [grant]);
	assert.deepEqual(await store.listGrants("other-user"), [
		{
			userId: "other-user",
			projectId: "project-2",
			access: "reviewer",
			restrictedFields: [],
		},
	]);

	const audit = {
		auditId: "audit-1",
		action: "project.read",
		actorId: "user-1",
		projectId: "project-1",
		result: "allowed",
		timestamp: "2026-12-18T12:00:01.000Z",
		requestId: "request-1",
	};
	await store.appendAudit(audit);
	await store.appendAudit({ ...audit, auditId: "audit-2" });
	const auditRows = await db
		.selectFrom("_plugin_storage")
		.select(["id", "data", "revision"])
		.where("plugin_id", "=", ADVERTISING_GOVERNANCE_PLUGIN_ID)
		.where("collection", "=", "project_audit_log")
		.orderBy("id", "asc")
		.execute();
	assert.deepEqual(auditRows.map((row) => row.id), ["audit-1", "audit-2"]);
	assert.deepEqual(JSON.parse(auditRows[0].data), audit);
	assert.match(auditRows[0].revision, /^[0-9a-f-]{36}$/);

	await db
		.insertInto("revisions")
		.values({
			id: "revision-1",
			collection: "projects",
			entry_id: "project-1",
		})
		.execute();
	assert.deepEqual(await store.getRevisionMetadata("revision-1"), {
		collection: "projects",
		entryId: "project-1",
	});
	assert.equal(await store.getRevisionMetadata("missing"), null);

	await db
		.insertInto("_emdash_relations")
		.values([
			{
				id: "01RELATIONID",
				slug: "project_cases",
				parent_collection: "projects",
				child_collection: "cases",
			},
			{
				id: "02RELATEDCASESID",
				slug: "related_cases",
				parent_collection: "cases",
				child_collection: "cases",
			},
		])
		.execute();
	assert.equal(
		await store.resolveRelationProjectScope("project_cases"),
		"project",
	);
	assert.equal(
		await store.resolveRelationProjectScope("01relationid"),
		"project",
	);
	assert.equal(
		await store.resolveRelationProjectScope("RELATED_CASES"),
		"other",
	);
	assert.equal(await store.resolveRelationProjectScope("project"), "project");
	assert.equal(await store.resolveRelationProjectScope("missing"), "unknown");

	assert.equal(await store.isGovernancePluginActive(), true);
	await db
		.insertInto("_plugin_state")
		.values({
			plugin_id: ADVERTISING_GOVERNANCE_PLUGIN_ID,
			status: "active",
		})
		.execute();
	assert.equal(await store.isGovernancePluginActive(), true);
	await db
		.updateTable("_plugin_state")
		.set({ status: "inactive" })
		.where("plugin_id", "=", ADVERTISING_GOVERNANCE_PLUGIN_ID)
		.execute();
	assert.equal(await store.isGovernancePluginActive(), false);
});
