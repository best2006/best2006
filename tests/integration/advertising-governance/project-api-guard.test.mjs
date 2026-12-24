import assert from "node:assert/strict";
import test from "node:test";

import {
	classifyProjectApiGuardRequest,
	handleProjectNativeGuard,
} from "../../../src/integrations/advertising-governance/project-api-guard.ts";
import {
	createMemoryGuardStore,
	createNext,
	guardOptions,
	jsonResponse,
	makeGuardContext,
	projectData,
	projectDetailResponse,
	projectListResponse,
	readJsonResponse,
	USERS,
} from "./helpers.mjs";

const PROJECT_API = "/_emdash/api/content/projects";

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

async function runGuard({
	path,
	method = "GET",
	user = null,
	body,
	headers,
	noDefaultContentType,
	response = () => jsonResponse({ success: true, data: {} }),
	memory = createMemoryGuardStore(),
}) {
	const nextHarness = createNext(response);
	const context = makeGuardContext(path, {
		method,
		user,
		body,
		headers,
		noDefaultContentType,
	});
	const result = await handleProjectNativeGuard(
		context,
		nextHarness.next,
		guardOptions(memory),
	);
	const cloned = result.clone();
	let payload = null;
	if ((result.headers.get("content-type") ?? "").includes("application/json")) {
		payload = JSON.parse(await result.text());
	}
	return {
		status: cloned.status,
		payload,
		nextCalls: nextHarness.calls.length,
		audits: memory.audits,
		memory,
		cloned,
	};
}

test("anonymous, SUBSCRIBER and ungranted roles are rejected before touching native Project handlers", async () => {
	for (const [label, user, grants] of [
		["anonymous", USERS.anonymous, []],
		["subscriber", USERS.subscriber, [reviewerGrant("subscriber-1", "project-1")]],
		["contributor", USERS.contributor, []],
		["author", USERS.author, []],
		["editor", USERS.editor, []],
	]) {
		const memory = createMemoryGuardStore();
		for (const grant of grants) memory.putGrant(grant);
		const result = await runGuard({
			path: `${PROJECT_API}/project-1`,
			user,
			response: projectDetailResponse(),
			memory,
		});
		const expected = label === "anonymous" ? 401 : 403;
		assert.equal(result.status, expected, label);
		assert.equal(result.nextCalls, 0, label);
		assert.equal(result.audits.at(-1)?.result, "denied", label);
		assert.equal(result.audits.at(-1)?.projectId, "project-1", label);
	}
});

test("reviewer and enterprise_editor grants preserve Project CRUD with field-level redaction and audits", async () => {
	const reviewerMemory = createMemoryGuardStore();
	reviewerMemory.putGrant(reviewerGrant("contributor-1", "project-1", ["evidence_refs"]));
	const reviewerRead = await runGuard({
		path: `${PROJECT_API}/project-1`,
		user: USERS.contributor,
		response: projectDetailResponse(),
		memory: reviewerMemory,
	});
	assert.equal(reviewerRead.status, 200);
	assert.equal(reviewerRead.nextCalls, 1);
	const reviewerData = reviewerRead.payload.data.item.data;
	assert.equal(reviewerData.evidence_refs[0], "PRIVATE-EVIDENCE-REF");
	assert.equal(reviewerData.title, "Internal Project");
	for (const hidden of [
		"client_contact",
		"site_address",
		"contract_refs",
		"authorization_refs",
		"internal_notes",
	]) {
		assert.equal(hidden in reviewerData, false, `${hidden} must be redacted`);
	}
	assert.equal(reviewerRead.audits.at(-1)?.action, "project.read");
	assert.equal(reviewerRead.audits.at(-1)?.result, "allowed");

	const reviewerUpdate = await runGuard({
		path: `${PROJECT_API}/project-1`,
		method: "PUT",
		user: USERS.contributor,
		body: { data: { title: "Reviewer change" } },
		response: projectDetailResponse(),
		memory: reviewerMemory,
	});
	assert.equal(reviewerUpdate.status, 403);
	assert.equal(reviewerUpdate.nextCalls, 0);
	assert.equal(reviewerUpdate.audits.at(-1)?.result, "denied");

	const editorMemory = createMemoryGuardStore();
	editorMemory.putGrant(editorGrant("contributor-1", "project-1", ["evidence_refs"]));
	const editorUpdate = await runGuard({
		path: `${PROJECT_API}/project-1`,
		method: "PUT",
		user: USERS.contributor,
		body: {
			data: {
				title: "Editor change",
				evidence_refs: ["evidence:updated"],
			},
		},
		response: projectDetailResponse(),
		memory: editorMemory,
	});
	assert.equal(editorUpdate.status, 200);
	assert.equal(editorUpdate.nextCalls, 1);
	assert.deepEqual(
		editorUpdate.audits.map((entry) => [entry.action, entry.result]),
		[["project.update", "allowed"]],
	);
	assert.equal("client_contact" in editorUpdate.payload.data.item.data, false);
	assert.equal("evidence_refs" in editorUpdate.payload.data.item.data, true);

	const deniedFieldMemory = createMemoryGuardStore();
	deniedFieldMemory.putGrant(editorGrant("contributor-1", "project-1", ["evidence_refs"]));
	const deniedField = await runGuard({
		path: `${PROJECT_API}/project-1`,
		method: "PUT",
		user: USERS.contributor,
		body: { data: { client_contact: "NEW-PRIVATE-CONTACT" } },
		response: projectDetailResponse(),
		memory: deniedFieldMemory,
	});
	assert.equal(deniedField.status, 403);
	assert.equal(deniedField.nextCalls, 0);
	assert.equal(deniedField.audits.at(-1)?.result, "denied");
	assert.equal(JSON.stringify(deniedField.audits).includes("NEW-PRIVATE-CONTACT"), false);

	const statusChange = await runGuard({
		path: `${PROJECT_API}/project-1`,
		method: "PUT",
		user: USERS.contributor,
		body: { data: { title: "Change" }, status: "draft" },
		response: projectDetailResponse(),
		memory: editorMemory,
	});
	assert.equal(statusChange.status, 403);
	assert.equal(statusChange.nextCalls, 0);
});

test("ADMIN retains native CRUD, sees all restricted fields, and cannot bypass publication exclusion", async () => {
	const memory = createMemoryGuardStore();
	const get = await runGuard({
		path: `${PROJECT_API}/project-1`,
		user: USERS.admin,
		response: projectDetailResponse(),
		memory,
	});
	assert.equal(get.status, 200);
	assert.equal(get.nextCalls, 1);
	assert.equal(get.payload.data.item.data.client_contact, "PRIVATE-CLIENT-CONTACT");
	assert.equal(get.audits.at(-1)?.result, "allowed");

	const update = await runGuard({
		path: `${PROJECT_API}/project-1`,
		method: "PUT",
		user: USERS.admin,
		body: {
			data: {
				title: "Admin update",
				client_contact: "ADMIN-EDIT",
			},
		},
		response: projectDetailResponse(),
		memory,
	});
	assert.equal(update.status, 200);
	assert.equal(update.nextCalls, 1);
	assert.equal(update.payload.data.item.data.client_contact, "PRIVATE-CLIENT-CONTACT");
	assert.equal(update.audits.at(-1)?.action, "project.update");

	const create = await runGuard({
		path: PROJECT_API,
		method: "POST",
		user: USERS.admin,
		body: { data: { title: "New Project" } },
		response: projectDetailResponse("project-new"),
		memory,
	});
	assert.equal(create.status, 200);
	assert.equal(create.nextCalls, 1);
	assert.equal(create.audits.at(-1)?.action, "project.create");
	assert.equal(create.audits.at(-1)?.projectId, "project-new");
	assert.deepEqual(create.audits.at(-1)?.changedFieldsSummary, ["created"]);

	const deniedCreate = await runGuard({
		path: PROJECT_API,
		method: "POST",
		user: USERS.editor,
		body: { data: { title: "Ungranted create" } },
		response: projectDetailResponse("project-new"),
		memory,
	});
	assert.equal(deniedCreate.status, 403);
	assert.equal(deniedCreate.nextCalls, 0);

	const remove = await runGuard({
		path: `${PROJECT_API}/project-1`,
		method: "DELETE",
		user: USERS.admin,
		response: jsonResponse({ success: true, data: { deleted: true } }),
		memory,
	});
	assert.equal(remove.status, 200);
	assert.equal(remove.nextCalls, 1);
	assert.deepEqual(remove.audits.at(-1)?.changedFieldsSummary, ["deleted"]);

	for (const path of [
		`${PROJECT_API}/project-1/publish`,
		`${PROJECT_API}/project-1/schedule`,
		`${PROJECT_API}/project-1/preview-url`,
	]) {
		const blocked = await runGuard({
			path,
			method: "POST",
			user: USERS.admin,
			response: projectDetailResponse(),
			memory,
		});
		assert.equal(blocked.status, 403, path);
		assert.equal(blocked.nextCalls, 0, path);
		assert.equal(blocked.audits.at(-1)?.result, "denied", path);
	}

	const auditStart = memory.audits.length;
	const list = await runGuard({
		path: PROJECT_API,
		user: USERS.admin,
		response: projectListResponse(["project-1", "project-2"]),
		memory,
	});
	assert.equal(list.status, 200);
	assert.equal(list.payload.data.items.length, 2);
	assert.equal(
		list.audits
			.slice(auditStart)
			.filter((entry) => entry.result === "allowed").length,
		2,
	);
});

test("project list is filtered per grant and redacted per item for authorized non-admin actors", async () => {
	const memory = createMemoryGuardStore();
	memory.putGrant(reviewerGrant("contributor-1", "project-1", ["evidence_refs"]));
	memory.putGrant(editorGrant("contributor-1", "project-2", []));
	const list = await runGuard({
		path: PROJECT_API,
		user: USERS.contributor,
		response: projectListResponse(
			["project-1", "project-2", "project-3"],
			"cursor-after-page",
		),
		memory,
	});
	assert.equal(list.status, 200);
	assert.equal(list.nextCalls, 1);
	assert.deepEqual(
		list.payload.data.items.map((item) => item.id),
		["project-1", "project-2"],
	);
	assert.equal(list.payload.data.total, 2);
	assert.equal("nextCursor" in list.payload.data, false);
	const first = list.payload.data.items[0].data;
	assert.equal("evidence_refs" in first, true);
	assert.equal("client_contact" in first, false);
	const second = list.payload.data.items[1].data;
	assert.equal("evidence_refs" in second, false);
	assert.equal("client_contact" in second, false);
	assert.deepEqual(
		list.audits.filter((entry) => entry.result === "allowed").map((entry) => entry.projectId),
		["project-1", "project-2"],
	);

	const noGrants = await runGuard({
		path: PROJECT_API,
		user: USERS.contributor,
		response: projectListResponse(["project-1"]),
	});
	assert.equal(noGrants.status, 403);
	assert.equal(noGrants.nextCalls, 0);
});

test("reviewer grant permits unpublish state change but not content updates", async () => {
	const memory = createMemoryGuardStore();
	memory.putGrant(reviewerGrant("author-1", "project-1"));
	const unpublish = await runGuard({
		path: `${PROJECT_API}/project-1/unpublish`,
		method: "POST",
		user: USERS.author,
		response: projectDetailResponse(),
		memory,
	});
	assert.equal(unpublish.status, 200);
	assert.equal(unpublish.nextCalls, 1);
	assert.equal(unpublish.audits.at(-1)?.action, "project.publish_state_change");
	assert.equal(unpublish.audits.at(-1)?.result, "allowed");
	assert.equal("client_contact" in unpublish.payload.data.item.data, false);
});

test("reviewer access is modeled by a grant on built-in roles rather than a global REVIEWER role", async () => {
	for (const user of [
		USERS.subscriber,
		USERS.contributor,
		USERS.author,
		USERS.editor,
	]) {
		const memory = createMemoryGuardStore();
		memory.putGrant(reviewerGrant(user.id, "project-1", []));
		const read = await runGuard({
			path: `${PROJECT_API}/project-1`,
			user,
			response: projectDetailResponse(),
			memory,
		});
		const expectedRead = user.role >= 20 ? 200 : 403;
		assert.equal(read.status, expectedRead, `reviewer grant read for role ${user.role}`);
		assert.equal(read.nextCalls, expectedRead === 200 ? 1 : 0);

		const update = await runGuard({
			path: `${PROJECT_API}/project-1`,
			method: "PUT",
			user,
			body: { data: { title: "Reviewer must not update" } },
			response: projectDetailResponse(),
			memory,
		});
		assert.equal(update.status, 403);
		assert.equal(update.nextCalls, 0);
	}

	for (const user of [USERS.contributor, USERS.author, USERS.editor]) {
		const memory = createMemoryGuardStore();
		memory.putGrant(editorGrant(user.id, "project-1", ["evidence_refs"]));
		const update = await runGuard({
			path: `${PROJECT_API}/project-1`,
			method: "PUT",
			user,
			body: { data: { title: "Enterprise editor update" } },
			response: projectDetailResponse(),
			memory,
		});
		assert.equal(update.status, 200, `enterprise_editor grant update for role ${user.role}`);
		assert.equal(update.nextCalls, 1);
	}
});

test("audit failure prevents both data release and un-audited Project mutation", async () => {
	const readMemory = createMemoryGuardStore();
	readMemory.setFailAudit(true);
	const read = await runGuard({
		path: `${PROJECT_API}/project-1`,
		user: USERS.admin,
		response: projectDetailResponse(),
		memory: readMemory,
	});
	assert.equal(read.status, 503);
	assert.equal(read.nextCalls, 1);
	assert.equal(JSON.stringify(read.payload).includes("PRIVATE-"), false);

	const writeMemory = createMemoryGuardStore();
	writeMemory.setFailAudit(true);
	writeMemory.putGrant(editorGrant("contributor-1", "project-1", ["evidence_refs"]));
	const write = await runGuard({
		path: `${PROJECT_API}/project-1`,
		method: "PUT",
		user: USERS.contributor,
		body: { data: { title: "Must not write" } },
		response: projectDetailResponse(),
		memory: writeMemory,
	});
	assert.equal(write.status, 503);
	assert.equal(write.nextCalls, 0);

	const createMemory = createMemoryGuardStore();
	createMemory.setFailAudit(true);
	const create = await runGuard({
		path: PROJECT_API,
		method: "POST",
		user: USERS.admin,
		body: { data: { title: "Must not be created" } },
		response: projectDetailResponse("project-new"),
		memory: createMemory,
	});
	assert.equal(create.status, 503);
	assert.equal(create.nextCalls, 0);
});

test("path decoding and base paths cannot bypass Project protection", async () => {
	for (const path of [
		"/base/_emdash/api/content/%70rojects/project-1",
		"/_emdash/api/content/PROJECTS/project-1",
	]) {
		const result = await runGuard({
			path,
			user: USERS.contributor,
			response: projectDetailResponse(),
		});
		assert.equal(result.status, 403, path);
		assert.equal(result.nextCalls, 0, path);
	}
	assert.equal(
		classifyProjectApiGuardRequest(
			"GET",
			"/base/_emdash/api/content/%70rojects/project-1",
		)?.kind,
		"project-item",
	);

	const malformed = await runGuard({
		path: "/_emdash/api/content/%ZZprojects/project-1",
		user: USERS.contributor,
		response: projectDetailResponse(),
	});
	assert.equal(malformed.status, 400);
	assert.equal(malformed.nextCalls, 0);
	assert.equal(
		classifyProjectApiGuardRequest(
			"GET",
			"/_emdash/api/content/%ZZprojects/project-1",
		)?.kind,
		"blocked",
	);
});

test("Project writes are body-inspected regardless of Content-Type and reject ungranted fields before native", async () => {
	const unauthorizedBody = JSON.stringify({
		data: { client_contact: "EXFIL-TEST" },
	});
	const contentVariants = [
		["text/plain", { headers: { "content-type": "text/plain" } }],
		[
			"application/octet-stream",
			{ headers: { "content-type": "application/octet-stream" } },
		],
		["application/json", { headers: { "content-type": "application/json" } }],
		[
			"duplicate/mixed",
			{
				headers: [
					["content-type", "text/plain"],
					["content-type", "application/json"],
				],
			},
		],
		["missing", { noDefaultContentType: true }],
	];

	for (const [label, variant] of contentVariants) {
		const memory = createMemoryGuardStore();
		memory.putGrant(editorGrant("contributor-1", "project-1", []));
		const result = await runGuard({
			path: `${PROJECT_API}/project-1`,
			method: "PUT",
			user: USERS.contributor,
			body: unauthorizedBody,
			...variant,
			response: projectDetailResponse(),
			memory,
		});
		assert.equal(result.status, 403, label);
		assert.equal(result.nextCalls, 0, label);
		assert.equal(result.audits.at(-1)?.action, "project.update", label);
		assert.equal(result.audits.at(-1)?.result, "denied", label);
		assert.deepEqual(result.audits.at(-1)?.changedFieldsSummary, ["client_contact"]);
		assert.equal(JSON.stringify(result.audits).includes("EXFIL-TEST"), false, label);
		assert.equal(JSON.stringify(result.payload).includes("EXFIL-TEST"), false, label);
	}

	const memory = createMemoryGuardStore();
	memory.putGrant(editorGrant("contributor-1", "project-1", []));
	const patch = await runGuard({
		path: `${PROJECT_API}/project-1`,
		method: "PATCH",
		user: USERS.contributor,
		body: unauthorizedBody,
		headers: { "content-type": "text/plain" },
		response: projectDetailResponse(),
		memory,
	});
	assert.equal(patch.status, 403);
	assert.equal(patch.nextCalls, 0);

	const allowedTitle = await runGuard({
		path: `${PROJECT_API}/project-1`,
		method: "PUT",
		user: USERS.contributor,
		body: JSON.stringify({ data: { title: "Legal edit" } }),
		headers: { "content-type": "text/plain" },
		response: projectDetailResponse(),
		memory,
	});
	assert.equal(allowedTitle.status, 200);
	assert.equal(allowedTitle.nextCalls, 1);

	const allowedMemory = createMemoryGuardStore();
	allowedMemory.putGrant(
		editorGrant("contributor-1", "project-1", ["evidence_refs"]),
	);
	const allowedRestricted = await runGuard({
		path: `${PROJECT_API}/project-1`,
		method: "PUT",
		user: USERS.contributor,
		body: JSON.stringify({
			data: {
				title: "Allowed restricted-field edit",
				evidence_refs: ["evidence:updated"],
			},
		}),
		noDefaultContentType: true,
		response: projectDetailResponse(),
		memory: allowedMemory,
	});
	assert.equal(allowedRestricted.status, 200);
	assert.equal(allowedRestricted.nextCalls, 1);

	const discardDraft = await runGuard({
		path: `${PROJECT_API}/project-1/discard-draft`,
		method: "POST",
		user: USERS.contributor,
		response: projectDetailResponse(),
		memory: allowedMemory,
	});
	assert.equal(discardDraft.status, 200);
	assert.equal(discardDraft.nextCalls, 1);
});

test("malformed, non-object and oversized Project write bodies fail closed before native", async () => {
	const malformedBodies = [
		["malformed JSON", '{"data":{"client_contact":'],
		["array body", "[]"],
		["null body", "null"],
		["non-object data", '{"data":[]}'],
		["empty body", ""],
	];
	for (const [label, body] of malformedBodies) {
		const memory = createMemoryGuardStore();
		memory.putGrant(editorGrant("contributor-1", "project-1", []));
		const result = await runGuard({
			path: `${PROJECT_API}/project-1`,
			method: "PUT",
			user: USERS.contributor,
			body,
			headers: { "content-type": "text/plain" },
			response: projectDetailResponse(),
			memory,
		});
		assert.equal(result.status, 400, label);
		assert.equal(result.nextCalls, 0, label);
		assert.equal(result.audits.at(-1)?.result, "denied", label);
	}

	const adminMalformed = await runGuard({
		path: `${PROJECT_API}/project-1`,
		method: "PUT",
		user: USERS.admin,
		body: '{"data":',
		headers: { "content-type": "application/octet-stream" },
		response: projectDetailResponse(),
	});
	assert.equal(adminMalformed.status, 400);
	assert.equal(adminMalformed.nextCalls, 0);

	const oversized = JSON.stringify({
		data: { title: "x".repeat(10 * 1024 * 1024) },
	});
	const oversizedMemory = createMemoryGuardStore();
	oversizedMemory.putGrant(editorGrant("contributor-1", "project-1", []));
	const tooLarge = await runGuard({
		path: `${PROJECT_API}/project-1`,
		method: "PUT",
		user: USERS.contributor,
		body: oversized,
		headers: { "content-type": "text/plain" },
		response: projectDetailResponse(),
		memory: oversizedMemory,
	});
	assert.equal(tooLarge.status, 413);
	assert.equal(tooLarge.nextCalls, 0);
	assert.equal(tooLarge.audits.at(-1)?.result, "denied");
});
