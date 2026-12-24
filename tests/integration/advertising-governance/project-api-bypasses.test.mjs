import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import {
	classifyProjectApiGuardRequest,
	handleProjectNativeGuard,
} from "../../../src/integrations/advertising-governance/project-api-guard.ts";
import {
	casesResponse,
	createMemoryGuardStore,
	createNext,
	guardOptions,
	jsonResponse,
	makeGuardContext,
	projectDetailResponse,
	readJsonResponse,
	USERS,
} from "./helpers.mjs";

const ROOT = join(import.meta.dirname, "..", "..", "..");

function reviewerGrant(userId, projectId, restrictedFields = []) {
	return { userId, projectId, access: "reviewer", restrictedFields };
}

function editorGrant(userId, projectId, restrictedFields = []) {
	return {
		userId,
		projectId,
		access: "enterprise_editor",
		restrictedFields,
	};
}

async function runGuard(options) {
	const {
		path,
		method = "GET",
		user = null,
		body,
		headers,
		hooks,
		response = () => jsonResponse({ success: true, data: {} }),
		memory = createMemoryGuardStore(),
	} = options;
	const nextHarness = createNext(response);
	const result = await handleProjectNativeGuard(
		makeGuardContext(path, { method, user, body, headers, hooks }),
		nextHarness.next,
		guardOptions(memory),
	);
	const text = await result.clone().text();
	let payload = null;
	if ((result.headers.get("content-type") ?? "").includes("application/json")) {
		payload = JSON.parse(text);
	}
	return {
		status: result.status,
		payload,
		nextCalls: nextHarness.calls.length,
		audits: memory.audits,
		headers: result.headers,
	};
}

function caseRelationResponse(side) {
	return () =>
		jsonResponse({
			success: true,
			data: {
				[side]: [
					{
						id: "project-secret-id",
						slug: "project-secret-slug",
						collection: "projects",
						title: "Secret Project",
						locale: "en",
						translationGroup: "project-secret-group",
					},
				],
			},
		});
}

test("non-admin native Case reads strip Project relation metadata without breaking Case CRUD", async () => {
	const nonAdmin = await runGuard({
		path: "/_emdash/api/content/cases/case-1",
		user: USERS.contributor,
		response: casesResponse(),
	});
	assert.equal(nonAdmin.status, 200);
	assert.equal(nonAdmin.nextCalls, 1);
	assert.equal(JSON.stringify(nonAdmin.payload).includes("project-secret"), false);
	assert.equal("project" in nonAdmin.payload.data.item.references, false);
	assert.equal("project" in nonAdmin.payload.data.item.data, false);
	assert.equal(nonAdmin.payload.data.item.data.title, "Public case");

	const admin = await runGuard({
		path: "/_emdash/api/content/cases/case-1",
		user: USERS.admin,
		response: casesResponse(),
	});
	assert.equal(admin.status, 200);
	assert.equal(admin.nextCalls, 1);
	assert.equal(admin.payload.data.item.references.project.children.length, 1);
	assert.equal(admin.payload.data.item.references.project.children[0].id, "project-secret-id");
});

test("Case compare and revision payloads cannot expose staged Project reference selections", async () => {
	const comparePayload = {
		success: true,
		data: {
			hasChanges: true,
			live: {
				title: "Public case",
				project: "project-staged-leak",
				_references: { project: ["project-secret-group"] },
			},
			draft: {
				title: "Public case draft",
				_references: { project: ["project-secret-group"] },
			},
		},
	};
	const compare = await runGuard({
		path: "/_emdash/api/content/cases/case-1/compare",
		user: USERS.contributor,
		response: () => jsonResponse(comparePayload),
	});
	assert.equal(compare.status, 200);
	assert.equal(compare.nextCalls, 1);
	assert.equal(JSON.stringify(compare.payload).includes("project-secret-group"), false);
	assert.equal(JSON.stringify(compare.payload).includes("project-staged-leak"), false);
	assert.equal(compare.payload.data.draft.title, "Public case draft");

	const revisions = await runGuard({
		path: "/_emdash/api/content/cases/case-1/revisions",
		user: USERS.contributor,
		response: () =>
			jsonResponse({
				success: true,
				data: {
					items: [
						{
							id: "revision-case-1",
							collection: "cases",
							data: {
								title: "Public case",
								_references: { project: ["project-secret-group"] },
							},
						},
					],
				},
			}),
	});
	assert.equal(revisions.status, 200);
	assert.equal(JSON.stringify(revisions.payload).includes("project-secret-group"), false);
});

test("all Case Project relation identifiers are Admin-only across roles, sides, case and URL encoding", async () => {
	const projectRelations = [
		"project",
		"project_cases",
		"01RELATIONID",
		"pRoJeCt_CaSeS",
		"01relationid",
		"project%5Fcases",
		"project%255Fcases",
		"%70roject%5Fcases",
		"01%52ELATIONID",
	];
	for (const user of [USERS.contributor, USERS.author, USERS.editor]) {
		for (const side of ["parents", "children"]) {
			for (const relation of projectRelations) {
				const memory = createMemoryGuardStore();
				// Even a Project grant must not unlock the Admin-only relation endpoint.
				memory.putGrant({
					userId: user.id,
					projectId: "project-secret-id",
					access: "enterprise_editor",
					restrictedFields: ["evidence_refs"],
				});
				const denied = await runGuard({
					path: `/_emdash/api/content/cases/case-1/references/${relation}/${side}`,
					user,
					response: caseRelationResponse(side),
					memory,
				});
				assert.equal(denied.status, 403, `${user.id} ${relation}/${side}`);
				assert.equal(denied.nextCalls, 0, `${user.id} ${relation}/${side}`);
				assert.equal(denied.audits.at(-1)?.action, "project.read");
				assert.equal(denied.audits.at(-1)?.result, "denied");
				const serialized = JSON.stringify(denied.payload);
				assert.equal(serialized.includes("project-secret-id"), false);
				assert.equal(serialized.includes("project-secret-slug"), false);
				assert.equal(serialized.includes("Secret Project"), false);
			}
		}
	}

	for (const relation of ["project_cases", "01RELATIONID", "project%5Fcases"]) {
		for (const side of ["parents", "children"]) {
			const allowed = await runGuard({
				path: `/_emdash/api/content/cases/case-1/references/${relation}/${side}`,
				user: USERS.admin,
				response: caseRelationResponse(side),
				memory: createMemoryGuardStore(),
			});
			assert.equal(allowed.status, 200, `${relation}/${side}`);
			assert.equal(allowed.nextCalls, 1, `${relation}/${side}`);
			assert.equal(allowed.audits.at(-1)?.action, "project.read");
			assert.equal(allowed.audits.at(-1)?.result, "allowed");
			assert.equal(allowed.payload.data[side][0].id, "project-secret-id");
		}
	}
});

test("unresolvable Case relations fail closed for non-admin while non-Project relations remain usable", async () => {
	const unknown = await runGuard({
		path: "/_emdash/api/content/cases/case-1/references/unknown_relation/parents",
		user: USERS.contributor,
		response: caseRelationResponse("parents"),
	});
	assert.equal(unknown.status, 403);
	assert.equal(unknown.nextCalls, 0);
	assert.equal(unknown.audits.at(-1)?.result, "denied");
	assert.equal(JSON.stringify(unknown.payload).includes("Secret Project"), false);

	const unavailableMemory = createMemoryGuardStore();
	unavailableMemory.store.resolveRelationProjectScope = async () => {
		throw new Error("relation database unavailable");
	};
	const unavailable = await runGuard({
		path: "/_emdash/api/content/cases/case-1/references/related_cases/children",
		user: USERS.contributor,
		response: () => jsonResponse({ success: true, data: { children: [] } }),
		memory: unavailableMemory,
	});
	assert.equal(unavailable.status, 503);
	assert.equal(unavailable.nextCalls, 0);
	assert.equal(unavailable.audits.at(-1)?.result, "unavailable");

	const otherRelation = await runGuard({
		path: "/_emdash/api/content/cases/case-1/references/related_cases/children",
		user: USERS.contributor,
		response: () =>
			jsonResponse({
				success: true,
				data: {
					children: [
						{ id: "case-2", slug: "case-2", collection: "cases", title: "Public case" },
					],
				},
			}),
	});
	assert.equal(otherRelation.status, 200);
	assert.equal(otherRelation.nextCalls, 1);
	assert.deepEqual(otherRelation.payload.data.children[0].id, "case-2");

	const adminUnknown = await runGuard({
		path: "/_emdash/api/content/cases/case-1/references/unknown_relation/parents",
		user: USERS.admin,
		response: () => jsonResponse({ success: true, data: { parents: [] } }),
	});
	assert.equal(adminUnknown.status, 200);
	assert.equal(adminUnknown.nextCalls, 1);
});

test("defense-in-depth Case redaction removes Project entries from relation arrays", async () => {
	const response = await runGuard({
		path: "/_emdash/api/content/cases/case-1",
		user: USERS.contributor,
		response: () =>
			jsonResponse({
				success: true,
				data: {
					item: {
						id: "case-1",
						type: "cases",
						data: { title: "Public case" },
						references: {
							parents: [
								{
									id: "project-secret-id",
									slug: "project-secret-slug",
									collection: "projects",
									title: "Secret Project",
								},
								{
									id: "case-2",
									slug: "case-2",
									collection: "cases",
									title: "Related case",
								},
							],
							children: [
								{
									id: "project-child-id",
									slug: "project-child-slug",
									collection: "PROJECTS",
									title: "Child Project",
								},
							],
						},
					},
				},
			}),
	});
	assert.equal(response.status, 200);
	assert.equal(response.nextCalls, 1);
	const serialized = JSON.stringify(response.payload);
	assert.equal(serialized.includes("project-secret"), false);
	assert.equal(serialized.includes("Secret Project"), false);
	assert.equal(serialized.includes("project-child"), false);
	assert.equal(serialized.includes("Child Project"), false);
	assert.deepEqual(
		response.payload.data.item.references.parents.map((item) => item.id),
		["case-2"],
	);
	assert.deepEqual(response.payload.data.item.references.children, []);
});

test("revision-by-id endpoints enforce Project ACL, redact restricted fields, and block non-admin Project restore", async () => {
	const memory = createMemoryGuardStore();
	memory.setRevision("revision-project-1", {
		collection: "projects",
		entryId: "project-1",
	});
	memory.setRevision("revision-case-1", {
		collection: "cases",
		entryId: "case-1",
	});

	const noGrantRead = await runGuard({
		path: "/_emdash/api/revisions/revision-project-1",
		user: USERS.contributor,
		response: () =>
			jsonResponse({
				success: true,
				data: { item: { id: "revision-project-1", collection: "projects", data: { client_contact: "PRIVATE" } } },
			}),
		memory,
	});
	assert.equal(noGrantRead.status, 403);
	assert.equal(noGrantRead.nextCalls, 0);
	assert.equal(noGrantRead.audits.at(-1)?.result, "denied");

	memory.putGrant(reviewerGrant("contributor-1", "project-1", ["evidence_refs"]));
	const grantedRead = await runGuard({
		path: "/_emdash/api/revisions/revision-project-1",
		user: USERS.contributor,
		response: () =>
			jsonResponse({
				success: true,
				data: {
					item: {
						id: "revision-project-1",
						collection: "projects",
						data: {
							client_contact: "PRIVATE",
							evidence_refs: ["PRIVATE-EVIDENCE"],
						},
					},
				},
			}),
		memory,
	});
	assert.equal(grantedRead.status, 200);
	assert.equal(grantedRead.nextCalls, 1);
	assert.equal("client_contact" in grantedRead.payload.data.item.data, false);
	assert.equal("evidence_refs" in grantedRead.payload.data.item.data, true);
	assert.equal(grantedRead.audits.at(-1)?.result, "allowed");

	memory.putGrant(editorGrant("contributor-1", "project-1", ["evidence_refs"]));
	const deniedRestore = await runGuard({
		path: "/_emdash/api/revisions/revision-project-1/restore",
		method: "POST",
		user: USERS.contributor,
		response: () => projectDetailResponse(),
		memory,
	});
	assert.equal(deniedRestore.status, 403);
	assert.equal(deniedRestore.nextCalls, 0);

	const adminRestore = await runGuard({
		path: "/_emdash/api/revisions/revision-project-1/restore",
		method: "POST",
		user: USERS.admin,
		response: () => projectDetailResponse(),
		memory,
	});
	assert.equal(adminRestore.status, 200);
	assert.equal(adminRestore.nextCalls, 1);
	assert.equal(adminRestore.audits.at(-1)?.action, "project.update");

	const caseRevision = await runGuard({
		path: "/_emdash/api/revisions/revision-case-1",
		user: USERS.contributor,
		response: () =>
			jsonResponse({
				success: true,
				data: {
					item: {
						id: "revision-case-1",
						collection: "cases",
						data: { _references: { project: ["project-secret-group"] } },
					},
				},
			}),
		memory,
	});
	assert.equal(caseRevision.status, 200);
	assert.equal(
		JSON.stringify(caseRevision.payload).includes("project-secret-group"),
		false,
	);
});

test("backup, transfer, import, MCP and governance plugin disable/mutation bypasses are blocked", async () => {
	const blockedCalls = [
		["PUT", "/_emdash/api/settings/backups", "project.export"],
		["GET", "/_emdash/api/settings/backups/export", "project.export"],
		["POST", "/_emdash/api/settings/backups/archives", "project.export"],
		["GET", "/_emdash/api/settings/backups/archives/backup.json", "project.export"],
		["POST", "/_emdash/api/admin/transfer/exports", "project.export"],
		["GET", "/_emdash/api/admin/transfer/exports/one", "project.export"],
		["POST", "/_emdash/api/import/wordpress/execute", "project.update"],
		["POST", "/_emdash/api/mcp", "project.read"],
		["POST", "/_emdash/api/admin/plugins/advertising-governance/disable", "project.permission.update"],
		["POST", "/_emdash/api/admin/plugins/advertising-governance/uninstall", "project.permission.update"],
		["POST", "/_emdash/api/admin/plugins/advertising-governance/update", "project.permission.update"],
		["POST", "/_emdash/api/admin/plugins/marketplace/advertising-governance/install", "project.permission.update"],
		["POST", "/_emdash/api/admin/plugins/registry/advertising-governance/uninstall", "project.permission.update"],
	];
	for (const [method, path, action] of blockedCalls) {
		const memory = createMemoryGuardStore();
		const result = await runGuard({
			path,
			method,
			user: USERS.admin,
			response: () => jsonResponse({ success: true, data: { leaked: true } }),
			memory,
		});
		assert.equal(result.status, 403, `${method} ${path}`);
		assert.equal(result.nextCalls, 0, `${method} ${path}`);
		assert.equal(result.audits.at(-1)?.action, action, `${method} ${path}`);
		assert.equal(result.audits.at(-1)?.result, "denied", `${method} ${path}`);
		assert.equal(
			result.headers.get("cache-control"),
			"private, no-store",
			`${method} ${path}`,
		);
	}

	const metadata = classifyProjectApiGuardRequest(
		"GET",
		"/_emdash/api/settings/backups",
	);
	assert.equal(metadata?.kind, "pass");
	const settings = classifyProjectApiGuardRequest(
		"PUT",
		"/_emdash/api/settings/backups",
	);
	assert.equal(settings?.kind, "project-backup-settings");
	const deleteArchive = classifyProjectApiGuardRequest(
		"DELETE",
		"/_emdash/api/settings/backups/archives/backup.json",
	);
	assert.equal(deleteArchive?.kind, "pass");

	const disableScheduledBackup = await runGuard({
		path: "/_emdash/api/settings/backups",
		method: "PUT",
		user: USERS.admin,
		body: { enabled: false, retention: 7 },
		response: () =>
			jsonResponse({
				success: true,
				data: { settings: { enabled: false, retention: 7 } },
			}),
	});
	assert.equal(disableScheduledBackup.status, 200);
	assert.equal(disableScheduledBackup.nextCalls, 1);

	const enableScheduledBackup = await runGuard({
		path: "/_emdash/api/settings/backups",
		method: "PUT",
		user: USERS.admin,
		body: { enabled: true, retention: 7 },
		response: () => jsonResponse({ success: true, data: {} }),
	});
	assert.equal(enableScheduledBackup.status, 403);
	assert.equal(enableScheduledBackup.nextCalls, 0);

	const failedAuditMemory = createMemoryGuardStore();
	failedAuditMemory.setFailAudit(true);
	const unauditedDisable = await runGuard({
		path: "/_emdash/api/settings/backups",
		method: "PUT",
		user: USERS.admin,
		body: { enabled: false, retention: 7 },
		response: () => jsonResponse({ success: true, data: {} }),
		memory: failedAuditMemory,
	});
	assert.equal(unauditedDisable.status, 503);
	assert.equal(unauditedDisable.nextCalls, 0);
});

test("disabled governance plugin blocks HTTP publish/schedule but does not disable Project API protection", async () => {
	for (const [path, method] of [
		["/_emdash/api/content/cases/case-1/publish", "POST"],
		["/_emdash/api/content/cases/case-1/schedule", "POST"],
		["/_emdash/api/visual-editing/content/cases/case-1/publish", "POST"],
		["/_emdash/api/content/products/product-1/publish", "POST"],
	]) {
		const inactiveMemory = createMemoryGuardStore();
		inactiveMemory.setPluginActive(false);
		const inactive = await runGuard({
			path,
			method,
			user: USERS.admin,
			response: () => jsonResponse({ success: true, data: {} }),
			memory: inactiveMemory,
		});
		assert.equal(inactive.status, 503, `${method} ${path}`);
		assert.equal(inactive.nextCalls, 0, `${method} ${path}`);
		assert.equal(inactive.audits.at(-1)?.action, "project.publish_state_change");
		assert.equal(inactive.audits.at(-1)?.result, "unavailable");

		const activeMemory = createMemoryGuardStore();
		const active = await runGuard({
			path,
			method,
			user: USERS.admin,
			response: () => jsonResponse({ success: true, data: {} }),
			memory: activeMemory,
		});
		assert.equal(active.status, 200, `${method} ${path}`);
		assert.equal(active.nextCalls, 1, `${method} ${path}`);
	}

	const unregisteredHooks = await runGuard({
		path: "/_emdash/api/content/cases/case-1/publish",
		method: "POST",
		user: USERS.admin,
		hooks: { getHookProviders: () => [] },
		response: () => jsonResponse({ success: true, data: {} }),
	});
	assert.equal(unregisteredHooks.status, 503);
	assert.equal(unregisteredHooks.nextCalls, 0);
	assert.equal(unregisteredHooks.audits.at(-1)?.result, "unavailable");

	const memory = createMemoryGuardStore();
	memory.setPluginActive(false);
	const projectCreate = await runGuard({
		path: "/_emdash/api/content/projects",
		method: "POST",
		user: USERS.admin,
		body: { data: { title: "Still protected" } },
		response: () => projectDetailResponse("project-new"),
		memory,
	});
	assert.equal(projectCreate.status, 200);
	assert.equal(projectCreate.nextCalls, 1);
});

test("route classification covers the complete native Project content surface and publication denials", () => {
	const cases = [
		["GET", "/_emdash/api/content/projects", "project-list"],
		["POST", "/_emdash/api/content/projects", "project-create"],
		["GET", "/_emdash/api/content/projects/trash", "project-list"],
		["GET", "/_emdash/api/content/projects/project-1", "project-item"],
		["PUT", "/_emdash/api/content/projects/project-1", "project-item"],
		["DELETE", "/_emdash/api/content/projects/project-1", "project-item"],
		["POST", "/_emdash/api/content/projects/project-1/publish", "project-item"],
		["POST", "/_emdash/api/content/projects/project-1/schedule", "project-item"],
		["POST", "/_emdash/api/content/projects/project-1/unpublish", "project-item"],
		["POST", "/_emdash/api/content/projects/project-1/preview-url", "project-item"],
		["GET", "/_emdash/api/content/projects/project-1/compare", "project-item"],
		["GET", "/_emdash/api/content/projects/project-1/revisions", "project-item"],
		["POST", "/_emdash/api/content/projects/project-1/discard-draft", "project-item"],
		["POST", "/_emdash/api/content/projects/project-1/restore", "project-item"],
		["DELETE", "/_emdash/api/content/projects/project-1/permanent", "project-item"],
		["POST", "/_emdash/api/content/projects/project-1/duplicate", "project-item"],
		["GET", "/_emdash/api/content/projects/project-1/references/cases/children", "project-item"],
		["GET", "/_emdash/api/content/projects/project-1/lock", "project-item"],
		["POST", "/_emdash/api/content/projects/project-1/room", "project-item"],
		["GET", "/_emdash/api/content/projects/project-1/threads", "project-item"],
		["GET", "/_emdash/api/content/projects/project-1/terms/tag", "project-item"],
		["POST", "/_emdash/api/content/projects/project-1/terms/tag", "project-item"],
		["POST", "/_emdash/api/content/projects/project-1/plugin-extensions/plugin-1/action/a", "project-item"],
		["GET", "/_emdash/api/content/projects/authors", "project-admin-only"],
		["POST", "/_emdash/api/visual-editing/content/projects/project-1/publish", "project-item"],
		["GET", "/_emdash/api/revisions/revision-1", "revision-by-id"],
		["POST", "/_emdash/api/revisions/revision-1/restore", "revision-by-id"],
		["GET", "/_emdash/api/content/cases/case-1/references/project/parents", "case-reference"],
		["POST", "/_emdash/api/content/cases/case-1/publish", "governed-publish"],
		["POST", "/_emdash/api/mcp", "blocked"],
		["GET", "/_emdash/api/settings/backups/export", "blocked"],
		["POST", "/_emdash/api/admin/transfer/exports", "blocked"],
		["POST", "/_emdash/api/import/wordpress/execute", "blocked"],
	];
	for (const [method, path, expected] of cases) {
		assert.equal(
			classifyProjectApiGuardRequest(method, path)?.kind,
			expected,
			`${method} ${path}`,
		);
	}
	const publish = classifyProjectApiGuardRequest(
		"POST",
		"/_emdash/api/content/projects/project-1/publish",
	);
	assert.equal(publish.kind, "project-item");
	assert.equal(publish.access, "deny");
	const preview = classifyProjectApiGuardRequest(
		"POST",
		"/_emdash/api/content/projects/project-1/preview-url",
	);
	assert.equal(preview.kind, "project-item");
	assert.equal(preview.access, "deny");
});

test("Astro config and middleware preserve existing settings while registering host wrapper, MCP-off, and guard", () => {
	const astroConfig = readFileSync(join(ROOT, "astro.config.mjs"), "utf8");
	assert.match(astroConfig, /createAdvertisingGovernanceHostDescriptor\(\)/);
	const emdashConfigBlock = astroConfig.match(/\n\t\temdash\(\{([\s\S]*?)\n\t\t\}\),/);
	assert.ok(emdashConfigBlock, "astro.config must declare an EmDash integration block");
	const emdashConfig = emdashConfigBlock[1];
	const emdashPluginsBlock = emdashConfig.match(/\bplugins:\s*\[([\s\S]*?)\]/);
	assert.ok(emdashPluginsBlock, "astro.config must declare an explicit EmDash plugins array");
	const configuredPlugins = emdashPluginsBlock[1]
		.split(",")
		.map((entry) => entry.trim())
		.filter(Boolean);
	// Exact allow-list: both approved host descriptors, once each, in the
	// reviewed order. Missing, reordered, duplicate, or unknown plugins fail.
	assert.deepEqual(
		configuredPlugins,
		[
			"createAdvertisingGovernanceHostDescriptor()",
			"createSiteOperationsHostDescriptor()",
		],
		"EmDash plugins must be exactly the approved advertising-governance and site-operations host descriptors",
	);
	assert.match(emdashConfig, /\bfonts:\s*false\s*,/, "EmDash fonts must stay explicitly disabled");
	assert.match(emdashConfig, /\bmcp:\s*false\s*,/);
	assert.match(emdashConfig, /\bsession:\s*"disabled"/);
	assert.match(emdashConfig, /\bcoalesce:\s*false/);
	assert.match(emdashConfig, /\bstorage:\s*r2\(\{\s*binding:\s*"MEDIA"\s*\}\)/);
	assert.match(astroConfig, /\bcacheCloudflare\(\)/);
	assert.match(astroConfig, /\bfallbackType:\s*"rewrite"/);

	const middleware = readFileSync(join(ROOT, "src", "middleware.ts"), "utf8");
	assert.match(middleware, /defineMiddleware/);
	assert.match(middleware, /handleProjectNativeGuard/);
	assert.match(middleware, /context\.locals/);
});

test("middleware ordering keeps the host guard after EmDash auth/runtime init and before route dispatch", () => {
	const emdashIntegration = readFileSync(
		join(ROOT, "node_modules/emdash/src/astro/integration/index.ts"),
		"utf8",
	);
	const authIndex = emdashIntegration.indexOf(
		'entrypoint: "emdash/internal/middleware/auth"',
	);
	const requestContextIndex = emdashIntegration.indexOf(
		'entrypoint: "emdash/internal/middleware/request-context"',
	);
	const addMiddlewareIndex = emdashIntegration.indexOf(
		"addMiddleware(middleware)",
	);
	assert.ok(authIndex > 0);
	assert.ok(requestContextIndex > authIndex);
	assert.ok(addMiddlewareIndex > requestContextIndex);

	const astroMiddlewarePlugin = readFileSync(
		join(ROOT, "node_modules/astro/dist/core/middleware/vite-plugin.js"),
		"utf8",
	);
	const sequenceStart = astroMiddlewarePlugin.indexOf(
		"export const onRequest = sequence(",
	);
	const sequence = astroMiddlewarePlugin.slice(sequenceStart);
	assert.match(
		sequence,
		/preMiddleware\.sequenceCode[\s\S]*userOnRequest[\s\S]*postMiddleware\.sequenceCode/,
	);

	const emdashMiddleware = readFileSync(
		join(ROOT, "node_modules/emdash/src/astro/middleware.ts"),
		"utf8",
	);
	const hooksIndex = emdashMiddleware.indexOf("hooks: runtime.hooks");
	const localsIndex = emdashMiddleware.lastIndexOf(
		"locals.emdash = {",
		hooksIndex,
	);
	const nextIndex = emdashMiddleware.indexOf(
		"const response = await next()",
		localsIndex,
	);
	assert.ok(localsIndex > 0);
	assert.ok(hooksIndex > localsIndex);
	assert.ok(nextIndex > hooksIndex);
});

test("dashboard and calendar strip Project rows and counts for non-admin actors while preserving Admin views", async () => {
	const dashboardPayload = {
		success: true,
		data: {
			collections: [
				{ slug: "projects", label: "Projects", total: 3, published: 0, draft: 3 },
				{ slug: "cases", label: "Cases", total: 2, published: 1, draft: 1 },
			],
			recentItems: [
				{ id: "project-1", collection: "projects", title: "Secret Project" },
				{ id: "case-1", collection: "cases", title: "Public Case" },
			],
			policyRejections: [
				{ collection: "projects", id: "project-1", reason: "hidden" },
				{ collection: "cases", id: "case-2", reason: "policy" },
			],
			policyRejectedScheduled: 2,
		},
	};
	const dashboard = await runGuard({
		path: "/_emdash/api/dashboard",
		user: USERS.contributor,
		response: () => jsonResponse(dashboardPayload),
	});
	assert.equal(dashboard.status, 200);
	assert.equal(dashboard.nextCalls, 1);
	assert.deepEqual(
		dashboard.payload.data.collections.map((item) => item.slug),
		["cases"],
	);
	assert.deepEqual(
		dashboard.payload.data.recentItems.map((item) => item.id),
		["case-1"],
	);
	assert.deepEqual(
		dashboard.payload.data.policyRejections.map((item) => item.id),
		["case-2"],
	);
	assert.equal(dashboard.payload.data.policyRejectedScheduled, 1);
	assert.equal(JSON.stringify(dashboard.payload).includes("Secret Project"), false);

	const adminDashboard = await runGuard({
		path: "/_emdash/api/dashboard",
		user: USERS.admin,
		response: () => jsonResponse(dashboardPayload),
	});
	assert.equal(adminDashboard.status, 200);
	assert.equal(adminDashboard.payload.data.collections.length, 2);
	assert.equal(adminDashboard.payload.data.recentItems.length, 2);
	assert.equal(adminDashboard.payload.data.policyRejectedScheduled, 2);

	const calendarPayload = {
		success: true,
		data: {
			items: [
				{ collection: "projects", id: "project-1", title: "Secret" },
				{ collection: "cases", id: "case-1", title: "Public" },
			],
			nextCursor: "cursor-leaks-more-projects",
		},
	};
	const calendar = await runGuard({
		path: "/_emdash/api/calendar",
		user: USERS.contributor,
		response: () => jsonResponse(calendarPayload),
	});
	assert.equal(calendar.status, 200);
	assert.deepEqual(calendar.payload.data.items.map((item) => item.id), ["case-1"]);
	assert.equal("nextCursor" in calendar.payload.data, false);

	const adminCalendar = await runGuard({
		path: "/_emdash/api/calendar",
		user: USERS.admin,
		response: () => jsonResponse(calendarPayload),
	});
	assert.equal(adminCalendar.payload.data.items.length, 2);
	assert.equal(adminCalendar.payload.data.nextCursor, "cursor-leaks-more-projects");
});

test("search and search suggestions cannot expose Project rows through aggregate endpoints", async () => {
	const searchPayload = {
		success: true,
		data: {
			items: [
				{ collection: "projects", id: "project-1", title: "Secret Project" },
				{ collection: "cases", id: "case-1", title: "Public Case" },
			],
			nextCursor: "cursor-after-project",
		},
	};
	for (const [label, user] of [
		["anonymous", USERS.anonymous],
		["contributor", USERS.contributor],
	]) {
		const search = await runGuard({
			path: "/_emdash/api/search?collections=projects&status=draft",
			user,
			response: () => jsonResponse(searchPayload),
		});
		assert.equal(search.status, 200, label);
		assert.equal(search.nextCalls, 1, label);
		assert.deepEqual(search.payload.data.items.map((item) => item.id), ["case-1"], label);
		assert.equal("nextCursor" in search.payload.data, false, label);
		assert.equal(JSON.stringify(search.payload).includes("Secret Project"), false, label);
	}

	const suggestionPayload = {
		success: true,
		data: {
			items: [
				{ collection: "projects", id: "project-1", title: "Secret Project" },
				{ collection: "cases", id: "case-1", title: "Public Case" },
			],
		},
	};
	const suggestions = await runGuard({
		path: "/_emdash/api/search/suggest?q=project",
		user: USERS.contributor,
		response: () => jsonResponse(suggestionPayload),
	});
	assert.equal(suggestions.status, 200);
	assert.deepEqual(suggestions.payload.data.items.map((item) => item.id), ["case-1"]);

	const adminSearch = await runGuard({
		path: "/_emdash/api/search",
		user: USERS.admin,
		response: () => jsonResponse(searchPayload),
	});
	assert.equal(adminSearch.payload.data.items.length, 2);
	assert.equal(adminSearch.payload.data.nextCursor, "cursor-after-project");
});

test("site snapshot is Admin-only, audits decisions, and delegates only signed anonymous previews to native verification", async () => {
	const anonymous = await runGuard({
		path: "/_emdash/api/snapshot?drafts=true",
		user: USERS.anonymous,
		response: () => jsonResponse({ success: true, data: { tables: {} } }),
	});
	assert.equal(anonymous.status, 401);
	assert.equal(anonymous.nextCalls, 0);
	assert.equal(anonymous.audits.at(-1)?.action, "project.export");
	assert.equal(anonymous.audits.at(-1)?.result, "denied");

	const editor = await runGuard({
		path: "/_emdash/api/snapshot?drafts=true",
		user: USERS.editor,
		response: () => jsonResponse({ success: true, data: { tables: {} } }),
	});
	assert.equal(editor.status, 403);
	assert.equal(editor.nextCalls, 0);
	assert.equal(editor.audits.at(-1)?.action, "project.export");
	assert.equal(editor.audits.at(-1)?.result, "denied");

	const admin = await runGuard({
		path: "/_emdash/api/snapshot?drafts=true",
		user: USERS.admin,
		response: () => jsonResponse({ success: true, data: { tables: {} } }),
	});
	assert.equal(admin.status, 200);
	assert.equal(admin.nextCalls, 1);
	assert.equal(admin.audits.at(-1)?.action, "project.export");
	assert.equal(admin.audits.at(-1)?.result, "allowed");

	const signedPreview = await runGuard({
		path: "/_emdash/api/snapshot?drafts=true",
		user: USERS.anonymous,
		headers: { "x-preview-signature": "test-signature" },
		response: () => jsonResponse({ success: true, data: { tables: {} } }),
	});
	assert.equal(signedPreview.status, 200);
	assert.equal(signedPreview.nextCalls, 1);
});

test("unexpected Project list shapes fail closed instead of passing through unfiltered data", async () => {
	const memory = createMemoryGuardStore();
	memory.putGrant(reviewerGrant("contributor-1", "project-1", []));
	for (const payload of [
		{ success: true, data: { secret: "UNFILTERED-PROJECT-DATA" } },
		{ success: true, data: { items: [{ noId: true, data: { title: "UNFILTERED" } }] } },
	]) {
		const result = await runGuard({
			path: "/_emdash/api/content/projects",
			user: USERS.contributor,
			response: () => jsonResponse(payload),
			memory,
		});
		assert.equal(result.status, 503);
		assert.equal(result.nextCalls, 1);
		assert.equal(JSON.stringify(result.payload).includes("UNFILTERED"), false);
		assert.equal(result.headers.get("cache-control"), "private, no-store");
	}
});
