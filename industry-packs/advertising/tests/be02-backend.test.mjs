import assert from "node:assert/strict";
import test from "node:test";

import { PluginRouteError } from "emdash";
import {
	PROJECT_RESTRICTED_FIELDS,
	PROJECT_ROLE,
	ProjectAccessError,
	authorizeProjectAction,
	createPlugin as createGovernancePlugin,
	createProjectCaseRelationResolver,
	createProjectAccessService,
	evaluatePublishPolicy,
	isAuthorizationScopeValid,
	privateEvidenceStorageKey,
	projectGrantStorageKey,
	toPublishPolicyDecision,
} from "../../../src/plugins/advertising-governance/index.ts";
import {
	InMemoryInquiryRateLimiter,
	createInquiryPostHandler,
	createPublicSubjectDirectory,
	createRuntimeInquiryDependencies,
	isSameOriginJsonRequest,
} from "../../../src/lib/content/inquiry/index.ts";
import { POST as inquiryRoutePost } from "../../../src/pages/api/inquiry.ts";
import { isPubliclyVisibleData } from "../../../src/lib/emdash/index.ts";

const NOW = new Date("2026-06-01T00:00:00.000Z");
const POLICY_NOW = new Date("2026-12-18T10:00:00.000Z");

function clone(value) {
	return structuredClone(value);
}

function noopLogger() {
	return {
		info() {},
		warn() {},
		error() {},
	};
}

function policyEvent(collection, data, options = {}) {
	const timestamp = "2026-12-18T09:55:00.000Z";
	return {
		content: {
			id: options.id ?? "entry-1",
			type: collection,
			authorId: "editor-1",
			primaryBylineId: null,
			status: options.status ?? "draft",
			slug: options.slug ?? "example-entry",
			locale: options.locale ?? "en",
			translationGroup: options.translationGroup ?? `${collection}-group-1`,
			createdAt: timestamp,
			updatedAt: timestamp,
			publishedAt: null,
			scheduledAt: options.scheduledAt ?? null,
			liveRevisionId: null,
			draftRevisionId: "revision-1",
			version: 1,
			data,
		},
		collection,
		origin: { source: "api" },
		actor: { id: "editor-1", role: PROJECT_ROLE.EDITOR, source: "api" },
		...(options.scheduledAt ? { scheduledAt: options.scheduledAt } : {}),
	};
}

function approvedEvidence(overrides = {}) {
	return {
		public_claim_status: "public_approved",
		evidence_refs: ["evidence:verified:1"],
		authorization_scope: "public web en es",
		source_owner: "source-owner-1",
		reviewer: "reviewer-1",
		verified_at: "2026-05-01T00:00:00.000Z",
		expires_at: "2027-01-01T00:00:00.000Z",
		content_origin: "enterprise_authored",
		...overrides,
	};
}

function validProduct(overrides = {}) {
	return {
		title: "Public product",
		...approvedEvidence(),
		main_images: [
			{
				image: { id: "media-main-1", src: "https://cdn.example.test/main-1.jpg", alt: "Front" },
			},
		],
		detail_images: [
			{
				image: { id: "media-detail-1", src: "https://cdn.example.test/detail-1.jpg" },
			},
		],
		certifications: ["ce"],
		...overrides,
	};
}

function validProjectData(overrides = {}) {
	return {
		title: "Internal Project",
		project_no: "P-001",
		project_status: "completed",
		client_name: "Client A",
		client_contact: "PRIVATE-CLIENT-CONTACT",
		site_address: "PRIVATE-SITE-ADDRESS",
		contract_refs: ["PRIVATE-CONTRACT-REF"],
		authorization_refs: ["PRIVATE-AUTH-REF"],
		internal_notes: "PRIVATE-INTERNAL-NOTE",
		evidence_refs: ["PRIVATE-EVIDENCE-REF"],
		public_reuse_status: "public_approved",
		source_owner: "owner-1",
		reviewer: "reviewer-1",
		verified_at: "2026-05-01T00:00:00.000Z",
		expires_at: "2027-01-01T00:00:00.000Z",
		authorization_scope: "public web en",
		...overrides,
	};
}

function validCase(overrides = {}) {
	return {
		title: "Approved public case",
		...approvedEvidence(),
		redaction_completed: true,
		image_authorization_refs: ["authorization:case-image:1"],
		cover: { id: "case-cover-1", src: "https://cdn.example.test/case-cover.jpg" },
		body: [
			{
				_type: "block",
				children: [{ _type: "span", text: "Redacted case body" }],
			},
		],
		...overrides,
	};
}

function validLinkedProjectSnapshot(overrides = {}) {
	return {
		id: "project-1",
		status: "draft",
		data: validProjectData(overrides),
	};
}

/**
 * Explicitly test-only resolver double. It never ships in the plugin runtime
 * and exists only to feed controlled host-port results to the real hook.
 */
class TestProjectCaseRelationResolver {
	constructor(resultOrHandler) {
		this.resultOrHandler = resultOrHandler;
		this.calls = [];
	}

	async resolve(input) {
		this.calls.push(input);
		return typeof this.resultOrHandler === "function"
			? this.resultOrHandler(input)
			: this.resultOrHandler;
	}
}

function pluginHookContext() {
	return {
		content: {
			async get() {
				throw new Error("hook must not load Project content outside the trusted relation port");
			},
		},
	};
}

function issueIds(issues) {
	return new Set(issues.map((issue) => issue.ruleId));
}

test("native plugin exposes trusted publish/schedule hooks, private routes, storage and required capabilities without a save hook", () => {
	const plugin = createGovernancePlugin({ now: () => POLICY_NOW });
	assert.equal(plugin.id, "advertising-governance");
	assert.ok(plugin.capabilities.includes("hooks.content-policy:register"));
	assert.ok(plugin.capabilities.includes("content:read"));
	assert.equal(typeof plugin.hooks["content:beforePublish"]?.handler, "function");
	assert.equal(typeof plugin.hooks["content:beforeSchedule"]?.handler, "function");
	assert.equal(plugin.hooks["content:beforeSave"], undefined);
	assert.equal(plugin.hooks["content:afterSave"], undefined);
	assert.deepEqual(Object.keys(plugin.storage).sort(), [
		"private_evidence_index",
		"project_access_grants",
		"project_audit_log",
	]);
	for (const routeName of ["projects/read", "projects/evidence/read", "projects/grants/put"]) {
		const route = plugin.routes[routeName];
		assert.ok(route, `missing route ${routeName}`);
		assert.notEqual(route.public, true, `${routeName} must be private`);
		assert.equal(typeof route.permission, "string");
		assert.ok(route.methods.includes("POST"));
	}
	assert.equal(plugin.routes["projects/read"].permission, "content:read_drafts");
	assert.equal(plugin.routes["projects/evidence/read"].permission, "content:read_drafts");
	assert.equal(plugin.routes["projects/grants/put"].permission, "plugins:manage");
});

test("products publish policy validates image counts and concrete media rows at publish time only", async () => {
	const plugin = createGovernancePlugin({ now: () => POLICY_NOW });
	const publish = plugin.hooks["content:beforePublish"].handler;
	const schedule = plugin.hooks["content:beforeSchedule"].handler;
	const ctx = pluginHookContext();

	assert.equal(
		await publish(policyEvent("products", validProduct(), { locale: "en" }), ctx),
		undefined,
	);
	assert.equal(
		await schedule(
			policyEvent("products", validProduct(), { locale: "en", scheduledAt: "2027-01-01T00:00:00.000Z" }),
			ctx,
		),
		undefined,
	);

	const failures = [
		[{ main_images: [] }, "products.main_images"],
		[{ main_images: Array.from({ length: 5 }, (_, index) => ({ image: { id: `m-${index}` } })) }, "products.main_images"],
		[{ main_images: [{ image: { id: "" } }] }, "products.main_images"],
		[{ detail_images: [] }, "products.detail_images"],
		[{ detail_images: Array.from({ length: 11 }, (_, index) => ({ image: { id: `d-${index}` } })) }, "products.detail_images"],
		[{ detail_images: [{ image: { id: "d-1" } }, { image: null }] }, "products.detail_images"],
	];
	for (const [override, expectedRule] of failures) {
		const issues = evaluatePublishPolicy({
			collection: "products",
			data: validProduct(override),
			locale: "en",
			now: POLICY_NOW,
		});
		assert.ok(issueIds(issues).has(expectedRule), `${expectedRule} missing for ${JSON.stringify(override)}`);
	}

	const exceptionProduct = validProduct({
		detail_images: [],
		authorization_scope: "public web en detail_images_exception_approved",
	});
	assert.deepEqual(
		evaluatePublishPolicy({
			collection: "products",
			data: exceptionProduct,
			locale: "en",
			now: POLICY_NOW,
		}),
		[],
	);
	const fakeException = validProduct({
		detail_images: [],
		authorization_scope: "public web en approved",
	});
	assert.ok(
		issueIds(
			evaluatePublishPolicy({
				collection: "products",
				data: fakeException,
				locale: "en",
				now: POLICY_NOW,
			}),
		).has("products.detail_images"),
	);
});

test("common publish policy fails closed for claims, evidence, verification, expiry, origin and public license scope", () => {
	const base = validProduct();
	const cases = [
		[{ public_claim_status: "pending_verification" }, "common.public_claim_status"],
		[{ public_claim_status: "prohibited" }, "common.public_claim_status"],
		[{ evidence_refs: [] }, "common.evidence"],
		[{ evidence_refs: [null] }, "common.evidence"],
		[{ evidence_refs: [""] }, "common.evidence"],
		[{ evidence_refs: [{}] }, "common.evidence"],
		[{ source_owner: " " }, "common.evidence"],
		[{ reviewer: null }, "common.evidence"],
		[{ verified_at: "not-a-date" }, "common.evidence"],
		[{ verified_at: "2030-01-01T00:00:00.000Z" }, "common.evidence"],
		[{ expires_at: "2026-05-31T00:00:00.000Z" }, "common.evidence_expiry"],
		[{ expires_at: "invalid" }, "common.evidence_expiry"],
		[{ authorization_scope: "" }, "common.authorization"],
		[{ authorization_scope: "private web en" }, "common.authorization"],
		[{ authorization_scope: "public print en" }, "common.authorization"],
		[{ authorization_scope: "public web es" }, "common.authorization"],
		[{ authorization_scope: "public web en revoked" }, "common.authorization"],
		[{ content_origin: "ai_assisted_draft" }, "common.origin"],
		[{ content_origin: "template_draft" }, "common.origin"],
		[{ content_origin: "unknown_origin" }, "common.origin"],
		[{ content_origin: { source: "ai" } }, "common.origin"],
	];
	for (const [override, expectedRule] of cases) {
		const issues = evaluatePublishPolicy({
			collection: "products",
			data: { ...base, ...override },
			locale: "en",
			now: POLICY_NOW,
		});
		assert.ok(issueIds(issues).has(expectedRule), `${expectedRule} expected for ${JSON.stringify(override)}`);
	}

	for (const origin of ["ai_assisted_draft", "template_draft", "demo_draft"]) {
		const issues = evaluatePublishPolicy({
			collection: "products",
			data: {
				...base,
				content_origin: origin,
				authorization_scope: "public web en human_review_approved",
			},
			locale: "en",
			now: POLICY_NOW,
		});
		assert.deepEqual(issues, [], `${origin} with recorded review must pass`);
	}
	assert.equal(isAuthorizationScopeValid("public web all-locales", "ar"), true);
	assert.equal(isAuthorizationScopeValid("public_web zh-cn/en", "en"), true);
	assert.equal(isAuthorizationScopeValid("public web ru", "ar"), false);
});

test("real-shaped Case events without references resolve Project links only through the trusted host port", async () => {
	const resolver = new TestProjectCaseRelationResolver({
		status: "linked",
		project: validLinkedProjectSnapshot(),
	});
	const plugin = createGovernancePlugin({
		now: () => POLICY_NOW,
		projectCaseRelationResolver: resolver,
	});
	const event = policyEvent("cases", validCase(), {
		id: "case-entry-1",
		slug: "public-case-entry",
		locale: "en",
		translationGroup: "case-translation-group-ulid",
	});
	assert.equal("references" in event.content, false, "real policy event has no hydrated references");
	assert.equal("project" in event.content.data, false, "bound project relation is not stored in data");

	assert.equal(
		await plugin.hooks["content:beforePublish"].handler(event, pluginHookContext()),
		undefined,
	);
	assert.equal(
		await plugin.hooks["content:beforeSchedule"].handler(
			{
				...event,
				scheduledAt: "2027-01-01T00:00:00.000Z",
			},
			pluginHookContext(),
		),
		undefined,
	);
	assert.equal(resolver.calls.length, 2);
	assert.deepEqual(resolver.calls[0], {
		relation: "project_cases",
		caseEntryId: "case-entry-1",
		caseTranslationGroup: "case-translation-group-ulid",
		caseLocale: "en",
		caseSlug: "public-case-entry",
	});
	assert.equal(Object.isFrozen(resolver.calls[0]), true);
	assert.equal("data" in resolver.calls[0], false, "host port input must exclude content data");
});

test("host ProjectCaseRelationSource factory defines empty, linked, multiple, missing and error semantics", async () => {
	const snapshot = validLinkedProjectSnapshot();
	const noneResolver = createProjectCaseRelationResolver({
		async listLinkedProjectGroups() {
			return [];
		},
		async getProjectSnapshot() {
			throw new Error("must not resolve a Project when no edge exists");
		},
	});
	const input = {
		relation: "project_cases",
		caseEntryId: "case-entry-1",
		caseTranslationGroup: "case-translation-group-ulid",
		caseLocale: "en",
		caseSlug: "case-slug",
	};
	assert.deepEqual(await noneResolver.resolve(input), { status: "none" });

	const linkedGroups = [];
	const linkedResolver = createProjectCaseRelationResolver({
		async listLinkedProjectGroups(group) {
			linkedGroups.push(group);
			return ["project-group-1"];
		},
		async getProjectSnapshot(group, locale) {
			assert.equal(group, "project-group-1");
			assert.equal(locale, "en");
			return snapshot;
		},
	});
	assert.deepEqual(await linkedResolver.resolve(input), { status: "linked", project: snapshot });
	assert.deepEqual(linkedGroups, ["case-translation-group-ulid"]);

	const multipleResolver = createProjectCaseRelationResolver({
		async listLinkedProjectGroups() {
			return ["project-group-1", "project-group-2"];
		},
		async getProjectSnapshot() {
			throw new Error("must fail before selecting a Project");
		},
	});
	assert.deepEqual(await multipleResolver.resolve(input), {
		status: "error",
		code: "MULTIPLE_LINKED_PROJECTS",
	});

	const missingProjectResolver = createProjectCaseRelationResolver({
		async listLinkedProjectGroups() {
			return ["project-group-1"];
		},
		async getProjectSnapshot() {
			return null;
		},
	});
	assert.deepEqual(await missingProjectResolver.resolve(input), {
		status: "error",
		code: "LINKED_PROJECT_NOT_RESOLVED",
	});

	const throwingResolver = createProjectCaseRelationResolver({
		async listLinkedProjectGroups() {
			throw new Error("SECRET_RELATION_DB_FAILURE");
		},
		async getProjectSnapshot() {
			return snapshot;
		},
	});
	const thrownResult = await throwingResolver.resolve(input);
	assert.deepEqual(thrownResult, { status: "error", code: "RELATION_LOOKUP_FAILED" });
	assert.equal(JSON.stringify(thrownResult).includes("SECRET"), false);
});

test("forged data.project, missing port, resolver failures and illegal resolver returns all fail closed", async () => {
	const forgedData = validCase({ project: "project-1" });
	const event = policyEvent("cases", forgedData, { translationGroup: "case-group-1" });

	const missingPort = await createGovernancePlugin({ now: () => POLICY_NOW }).hooks[
		"content:beforePublish"
	].handler(event, pluginHookContext());
	assert.equal(missingPort?.cancel, true);
	assert.match(missingPort.reason, /cases\.source_xor/);
	const missingPortSchedule = await createGovernancePlugin({ now: () => POLICY_NOW }).hooks[
		"content:beforeSchedule"
	].handler(
		{ ...event, scheduledAt: "2027-01-01T00:00:00.000Z" },
		pluginHookContext(),
	);
	assert.equal(missingPortSchedule?.cancel, true);
	assert.match(missingPortSchedule.reason, /cases\.source_xor/);

	const forgedReferencesEvent = policyEvent("cases", forgedData);
	forgedReferencesEvent.content.references = {
		project: { children: [{ id: "project-1", collection: "projects" }] },
	};
	const forgedReferences = await createGovernancePlugin({ now: () => POLICY_NOW }).hooks[
		"content:beforePublish"
	].handler(forgedReferencesEvent, pluginHookContext());
	assert.equal(
		forgedReferences?.cancel,
		true,
		"legacy references.project must not be a production trusted source",
	);

	const noneResolver = new TestProjectCaseRelationResolver({ status: "none" });
	const forgedIgnored = await createGovernancePlugin({
		now: () => POLICY_NOW,
		projectCaseRelationResolver: noneResolver,
	}).hooks["content:beforePublish"].handler(event, pluginHookContext());
	assert.equal(forgedIgnored?.cancel, true, "data.project must never substitute for a relation edge");
	assert.match(forgedIgnored.reason, /cases\.source_xor/);
	assert.equal(noneResolver.calls.length, 1);

	const throwing = await createGovernancePlugin({
		now: () => POLICY_NOW,
		projectCaseRelationResolver: new TestProjectCaseRelationResolver(async () => {
			throw new Error("SECRET_HOST_RELATION_STACK");
		}),
	}).hooks["content:beforePublish"].handler(event, pluginHookContext());
	assert.equal(throwing?.cancel, true);
	assert.equal(throwing.reason.includes("SECRET_HOST_RELATION_STACK"), false);

	const errorResult = await createGovernancePlugin({
		now: () => POLICY_NOW,
		projectCaseRelationResolver: new TestProjectCaseRelationResolver({
			status: "error",
			code: "RELATION_LOOKUP_FAILED",
		}),
	}).hooks["content:beforePublish"].handler(event, pluginHookContext());
	assert.equal(errorResult?.cancel, true);

	const illegalReturns = [
		null,
		{},
		{ status: "unknown" },
		{ status: "linked" },
		{ status: "linked", projectId: "project-1" },
		{
			status: "linked",
			project: { ...validLinkedProjectSnapshot(), extra: "SECRET_EXTRA_FIELD" },
		},
		{
			status: "linked",
			project: { id: "", status: "draft", data: validProjectData() },
		},
		{ status: "none", project: validLinkedProjectSnapshot() },
		"none",
	];
	for (const illegal of illegalReturns) {
		const decision = await createGovernancePlugin({
			now: () => POLICY_NOW,
			projectCaseRelationResolver: new TestProjectCaseRelationResolver(illegal),
		}).hooks["content:beforePublish"].handler(event, pluginHookContext());
		assert.equal(decision?.cancel, true, JSON.stringify(illegal));
		assert.match(decision.reason, /cases\.source_xor/);
		assert.equal(decision.reason.includes("SECRET"), false);
	}

	const noTranslationGroupResolver = new TestProjectCaseRelationResolver({
		status: "linked",
		project: validLinkedProjectSnapshot(),
	});
	const noGroupEvent = policyEvent("cases", validCase());
	noGroupEvent.content.translationGroup = null;
	const noGroupDecision = await createGovernancePlugin({
		now: () => POLICY_NOW,
		projectCaseRelationResolver: noTranslationGroupResolver,
	}).hooks["content:beforePublish"].handler(noGroupEvent, pluginHookContext());
	assert.equal(noGroupDecision?.cancel, true);
	assert.equal(noTranslationGroupResolver.calls.length, 0);
});

test("trusted relation snapshots enforce Project reuse validity and strict XOR while independent source works only with authoritative none", async () => {
	for (const [override, expectedRule] of [
		[{ public_reuse_status: "pending_verification" }, "cases.linked_project"],
		[{ public_reuse_status: "prohibited" }, "cases.linked_project"],
		[{ project_status: "archived" }, "cases.linked_project"],
		[{ expires_at: "2026-05-31T00:00:00.000Z" }, "cases.linked_project"],
		[{ evidence_refs: [] }, "cases.linked_project"],
		[{ reviewer: "" }, "cases.linked_project"],
		[{ authorization_scope: "private web en" }, "cases.linked_project"],
	]) {
		const resolver = new TestProjectCaseRelationResolver({
			status: "linked",
			project: validLinkedProjectSnapshot(override),
		});
		const decision = await createGovernancePlugin({
			now: () => POLICY_NOW,
			projectCaseRelationResolver: resolver,
		}).hooks["content:beforePublish"].handler(
			policyEvent("cases", validCase(), { locale: "en" }),
			pluginHookContext(),
		);
		assert.equal(decision?.cancel, true, expectedRule);
		assert.match(decision.reason, new RegExp(expectedRule.replace(".", "\\.")));
	}

	const dualResolver = new TestProjectCaseRelationResolver({
		status: "linked",
		project: validLinkedProjectSnapshot(),
	});
	const dual = await createGovernancePlugin({
		now: () => POLICY_NOW,
		projectCaseRelationResolver: dualResolver,
	}).hooks["content:beforePublish"].handler(
		policyEvent(
			"cases",
			validCase({
				independent_source_approved: true,
				independent_source_policy_ref: "policy:independent:1",
				independent_source_evidence_refs: ["evidence:independent:1"],
			}),
			{ locale: "en" },
		),
		pluginHookContext(),
	);
	assert.equal(dual?.cancel, true);
	assert.match(dual.reason, /cases\.source_xor/);

	const independentCase = validCase({
		independent_source_approved: true,
		independent_source_policy_ref: "policy:independent:1",
		independent_source_evidence_refs: ["evidence:independent:1"],
	});
	assert.equal(
		await createGovernancePlugin({
			now: () => POLICY_NOW,
			projectCaseRelationResolver: new TestProjectCaseRelationResolver({ status: "none" }),
		}).hooks["content:beforePublish"].handler(
			policyEvent("cases", independentCase, { locale: "en" }),
			pluginHookContext(),
		),
		undefined,
	);

	for (const override of [
		{ independent_source_approved: false },
		{ independent_source_policy_ref: "" },
		{ independent_source_evidence_refs: [] },
		{ independent_source_evidence_refs: [null] },
	]) {
		const decision = await createGovernancePlugin({
			now: () => POLICY_NOW,
			projectCaseRelationResolver: new TestProjectCaseRelationResolver({ status: "none" }),
		}).hooks["content:beforePublish"].handler(
			policyEvent("cases", { ...independentCase, ...override }, { locale: "en" }),
			pluginHookContext(),
		);
		assert.equal(decision?.cancel, true, JSON.stringify(override));
		assert.match(decision.reason, /cases\.source_xor/);
	}

	const independentWithoutPort = await createGovernancePlugin({ now: () => POLICY_NOW }).hooks[
		"content:beforePublish"
	].handler(policyEvent("cases", independentCase, { locale: "en" }), pluginHookContext());
	assert.equal(
		independentWithoutPort?.cancel,
		true,
		"independent source requires an authoritative zero-edge result from the host port",
	);
	assert.match(independentWithoutPort.reason, /trusted project_cases relation/);
});

test("Case policy requires redaction and image authorization based on actual cover/body images", () => {
	const base = validCase({
		independent_source_approved: true,
		independent_source_policy_ref: "policy:independent:1",
		independent_source_evidence_refs: ["evidence:independent:1"],
		cover: null,
		body: [],
		image_authorization_refs: [],
	});
	assert.deepEqual(
		evaluatePublishPolicy({
			collection: "cases",
			data: base,
			locale: "en",
			now: POLICY_NOW,
			trustedCaseRelation: { status: "none" },
		}),
		[],
	);
	assert.deepEqual(
		evaluatePublishPolicy({
			collection: "cases",
			data: {
				...base,
				independent_source_approved: 1,
				redaction_completed: 1,
			},
			locale: "en",
			now: POLICY_NOW,
			trustedCaseRelation: { status: "none" },
		}),
		[],
		"SQLite 0/1 boolean columns must satisfy the same case policy as JS booleans",
	);
	assert.ok(
		issueIds(
			evaluatePublishPolicy({
				collection: "cases",
				data: { ...base, redaction_completed: false },
				locale: "en",
				now: POLICY_NOW,
				trustedCaseRelation: { status: "none" },
			}),
		).has("cases.redaction"),
	);
	const withImage = { ...base, cover: { id: "case-cover-1" }, image_authorization_refs: [] };
	assert.ok(
		issueIds(
			evaluatePublishPolicy({
				collection: "cases",
				data: withImage,
				locale: "en",
				now: POLICY_NOW,
				trustedCaseRelation: { status: "none" },
			}),
		).has("cases.image_authorization"),
	);
	const bodyImage = {
		...base,
		body: [{ _type: "image", asset: { _ref: "media-body-1" } }],
		image_authorization_refs: [],
	};
	assert.ok(
		issueIds(
			evaluatePublishPolicy({
				collection: "cases",
				data: bodyImage,
				locale: "en",
				now: POLICY_NOW,
				trustedCaseRelation: { status: "none" },
			}),
		).has("cases.image_authorization"),
	);
	const invalidBodyImage = {
		...base,
		body: [{ _type: "image", asset: {} }],
		image_authorization_refs: ["authorization:image"],
	};
	assert.ok(
		issueIds(
			evaluatePublishPolicy({
				collection: "cases",
				data: invalidBodyImage,
				locale: "en",
				now: POLICY_NOW,
				trustedCaseRelation: { status: "none" },
			}),
		).has("cases.image_authorization"),
	);
});

test("Projects are never publishable and rejection decisions stay bounded and data-free", async () => {
	const plugin = createGovernancePlugin({ now: () => POLICY_NOW });
	const projectData = validProjectData();
	const publishDecision = await plugin.hooks["content:beforePublish"].handler(
		policyEvent("projects", projectData, { locale: "en" }),
		pluginHookContext(),
	);
	const scheduleDecision = await plugin.hooks["content:beforeSchedule"].handler(
		policyEvent("projects", projectData, {
			locale: "en",
			scheduledAt: "2027-01-01T00:00:00.000Z",
		}),
		pluginHookContext(),
	);
	assert.equal(publishDecision?.cancel, true);
	assert.equal(scheduleDecision?.cancel, true);
	assert.match(publishDecision.reason, /common\.project_exclusion/);
	assert.equal(publishDecision.reason.includes("PRIVATE-CLIENT-CONTACT"), false);

	const hugeIssues = Array.from({ length: 50 }, (_, index) => ({
		ruleId: `rule.${index}`,
		message: `Generic issue ${index} ${"x".repeat(50)}`,
	}));
	const decision = toPublishPolicyDecision(hugeIssues);
	assert.equal(decision.cancel, true);
	assert.ok([...decision.reason].length <= 500);
	assert.equal(/[\u0000-\u001f]/.test(decision.reason), false);
});

test("public visibility filtering rejects draft, scheduled, archived, prohibited and pending states at publish and inquiry layers", async () => {
	for (const data of [
		{ status: "draft", public_claim_status: "public_approved" },
		{ status: "scheduled", public_claim_status: "public_approved" },
		{ status: "archived", public_claim_status: "public_approved" },
		{ status: "published", public_claim_status: "pending_verification" },
		{ status: "published", public_claim_status: "prohibited" },
		{ status: "published" },
	]) {
		assert.equal(isPubliclyVisibleData("products", data), false, JSON.stringify(data));
	}
	assert.equal(
		isPubliclyVisibleData("products", {
			status: "published",
			public_claim_status: "public_approved",
		}),
		true,
	);

	const hiddenStates = new Set(["draft", "scheduled", "archived", "pending", "prohibited"]);
	const directory = createPublicSubjectDirectory({
		lookup: async (_collection, slug, locale) => {
			if (slug !== "state-probe") return { entry: null };
			if (locale !== "en") return { entry: null };
			const state = hiddenStates.values().next().value;
			return {
				entry: {
					data: {
						status: state === "pending" || state === "prohibited" ? "published" : state,
						public_claim_status:
							state === "pending"
								? "pending_verification"
								: state === "prohibited"
									? "prohibited"
									: "public_approved",
					},
				},
			};
		},
	});
	// Each lookup invocation above advances the Set iterator; a stateful lookup
	// returning a non-public row must never become public through the inquiry gate.
	assert.equal((await directory.verify("products", "state-probe")).status, "not_found");
	const pendingDirectory = createPublicSubjectDirectory({
		lookup: async (_collection, slug, locale) =>
			slug === "pending-product" && locale === "en"
				? {
						entry: {
							data: {
								status: "published",
								public_claim_status: "pending_verification",
							},
						},
					}
				: { entry: null },
	});
	assert.equal((await pendingDirectory.verify("products", "pending-product")).status, "not_found");
	const publicDirectory = createPublicSubjectDirectory({
		lookup: async (_collection, slug, locale) =>
			slug === "public-product" && locale === "zh-cn"
				? {
						entry: {
							data: {
								status: "published",
								public_claim_status: "public_approved",
							},
						},
					}
				: { entry: null },
	});
	assert.equal((await publicDirectory.verify("products", "public-product")).status, "public");
});

function projectHarness(options = {}) {
	const grants = new Map();
	if (options.grant) {
		grants.set(`${options.grant.userId}:${options.grant.projectId}`, options.grant);
	}
	const evidence = new Map();
	if (options.evidence) evidence.set(options.evidence.mediaId, options.evidence);
	const audits = [];
	let contentReads = 0;
	let backendReads = 0;
	let legacyPutGrantCalls = 0;
	let idCounter = 0;
	const projectData = options.projectData ?? validProjectData();
	const commitCalls = [];
	const repository = {
		async getGrant(userId, projectId) {
			return grants.get(`${userId}:${projectId}`) ?? null;
		},
		async getPrivateEvidence(mediaId) {
			return evidence.get(mediaId) ?? null;
		},
		async appendAudit(record) {
			if (options.failAudit) throw new Error("SECRET_AUDIT_FAILURE");
			audits.push(record);
		},
	};
	if (options.includeLegacyPutGrant) {
		repository.putGrant = async (grant) => {
			legacyPutGrantCalls += 1;
			grants.set(`${grant.userId}:${grant.projectId}`, grant);
		};
	}
	if (!options.omitCommitGrantWithAudit) {
		repository.commitGrantWithAudit = async ({ grant, audit }) => {
			commitCalls.push({ grant, audit });
			if (options.unsupportedGrantCommit) return { status: "unsupported" };
			if (options.failGrantWrite) throw new Error("SECRET_GRANT_WRITE_FAILURE");
			if (options.failAudit || options.failGrantAudit) {
				throw new Error("SECRET_AUDIT_FAILURE");
			}
			if (options.wrongCommitProof) {
				return { status: "committed", auditId: "wrong-audit-id" };
			}
			// Simulated atomic commit: both records become visible together.
			grants.set(`${grant.userId}:${grant.projectId}`, grant);
			audits.push(audit);
			return { status: "committed", auditId: audit.auditId };
		};
	}
	const content = {
		async get(collection, id) {
			contentReads += 1;
			if (collection !== "projects" || id !== (options.projectId ?? "project-1")) return null;
			return { id, status: "draft", data: clone(projectData) };
		},
	};
	const backend = options.backend
		? {
				async read(reference) {
					backendReads += 1;
					return options.backend(reference);
				},
			}
		: undefined;
	const service = createProjectAccessService({
		content,
		repository,
		privateEvidenceBackend: backend,
		now: () => POLICY_NOW,
		randomId: () => `test-${++idCounter}`,
	});
	return {
		service,
		grants,
		audits,
		commitCalls,
		get contentReads() {
			return contentReads;
		},
		get backendReads() {
			return backendReads;
		},
		get legacyPutGrantCalls() {
			return legacyPutGrantCalls;
		},
	};
}

test("Project ACL denies anonymous and ungranted actors before content access and does not leak existence", async () => {
	const harness = projectHarness();
	for (const actor of [
		undefined,
		{ id: "subscriber", role: PROJECT_ROLE.SUBSCRIBER },
		{ id: "contributor", role: PROJECT_ROLE.CONTRIBUTOR },
		{ id: "editor", role: PROJECT_ROLE.EDITOR },
	]) {
		await assert.rejects(
			() => harness.service.readProject({ actor, projectId: "project-1", requestId: "req-deny" }),
			(error) => {
				assert.ok(error instanceof ProjectAccessError);
				assert.equal(error.code, "PROJECT_ACCESS_DENIED");
				assert.equal(error.status, 403);
				assert.equal(error.message, "Project access denied");
				return true;
			},
		);
	}
	assert.equal(harness.contentReads, 0, "unauthorized callers must not query Project content");
	assert.ok(harness.audits.every((entry) => entry.result === "denied"));

	const existingDenied = projectHarness({ projectId: "project-exists" });
	const missingDenied = projectHarness({ projectId: "project-does-not-exist" });
	const readError = async (harness, projectId) => {
		try {
			await harness.service.readProject({
				actor: { id: "editor", role: PROJECT_ROLE.EDITOR },
				projectId,
			});
			return null;
		} catch (error) {
			return { code: error.code, status: error.status, message: error.message };
		}
	};
	assert.deepEqual(
		await readError(existingDenied, "project-exists"),
		await readError(missingDenied, "project-does-not-exist"),
	);
});

test("Project ACL strips restricted fields for grants and audits only resource identifiers and summaries", async () => {
	const editor = { id: "editor-1", role: PROJECT_ROLE.EDITOR };
	const harness = projectHarness({
		grant: {
			userId: editor.id,
			projectId: "project-1",
			access: "enterprise_editor",
			restrictedFields: ["client_contact"],
		},
	});
	const result = await harness.service.readProject({
		actor: editor,
		projectId: "project-1",
		requestId: "req-editor-read",
	});
	assert.equal(result.data.title, "Internal Project");
	assert.equal(result.data.client_contact, "PRIVATE-CLIENT-CONTACT");
	for (const field of [
		"site_address",
		"contract_refs",
		"authorization_refs",
		"internal_notes",
		"evidence_refs",
	]) {
		assert.equal(Object.hasOwn(result.data, field), false, `${field} must be redacted`);
		assert.ok(result.redactedFields.includes(field));
	}
	const serialized = JSON.stringify(result);
	for (const secret of [
		"PRIVATE-SITE-ADDRESS",
		"PRIVATE-CONTRACT-REF",
		"PRIVATE-AUTH-REF",
		"PRIVATE-INTERNAL-NOTE",
		"PRIVATE-EVIDENCE-REF",
	]) {
		assert.equal(serialized.includes(secret), false);
	}
	assert.equal(harness.audits.length, 1);
	const audit = harness.audits[0];
	assert.deepEqual(Object.keys(audit).sort(), [
		"action",
		"actorId",
		"auditId",
		"projectId",
		"requestId",
		"result",
		"timestamp",
	]);
	assert.equal(audit.result, "allowed");
	assert.equal(JSON.stringify(audit).includes("PRIVATE-"), false);

	const adminHarness = projectHarness();
	const adminResult = await adminHarness.service.readProject({
		actor: { id: "admin-1", role: PROJECT_ROLE.ADMIN },
		projectId: "project-1",
	});
	for (const field of PROJECT_RESTRICTED_FIELDS) {
		assert.equal(Object.hasOwn(adminResult.data, field), true, `${field} visible to admin`);
	}
	assert.equal(adminHarness.audits[0].actorId, "admin-1");

	const reviewerGrant = {
		userId: "reviewer-1",
		projectId: "project-1",
		access: "reviewer",
		restrictedFields: ["evidence_refs"],
	};
	const reviewer = { id: "reviewer-1", role: PROJECT_ROLE.CONTRIBUTOR };
	assert.equal(authorizeProjectAction(reviewer, "project.read", reviewerGrant).allowed, true);
	assert.equal(authorizeProjectAction(reviewer, "project.update", reviewerGrant).allowed, false);
	assert.equal(
		authorizeProjectAction(reviewer, "project.publish_state_change", reviewerGrant).allowed,
		true,
	);
	const editorGrant = { ...reviewerGrant, userId: "editor-1", access: "enterprise_editor" };
	assert.equal(
		authorizeProjectAction(editor, "project.publish_state_change", editorGrant).allowed,
		false,
	);
	assert.equal(authorizeProjectAction(editor, "project.update", editorGrant).allowed, true);
});

test("Project audit failure is fail-closed and never returns project data", async () => {
	const harness = projectHarness({ failAudit: true });
	await assert.rejects(
		() =>
			harness.service.readProject({
				actor: { id: "admin-1", role: PROJECT_ROLE.ADMIN },
				projectId: "project-1",
			}),
		(error) => {
			assert.ok(error instanceof ProjectAccessError);
			assert.equal(error.code, "PROJECT_AUDIT_UNAVAILABLE");
			assert.equal(error.status, 503);
			assert.equal(error.message.includes("SECRET"), false);
			return true;
		},
	);
});

test("putGrant requires an atomic grant+audit commit port and never falls back to separate writes", async () => {
	const admin = { id: "admin-1", role: PROJECT_ROLE.ADMIN };
	const grantInput = {
		userId: "reviewer-1",
		projectId: "project-1",
		access: "reviewer",
		restrictedFields: ["evidence_refs"],
	};
	for (const harness of [
		projectHarness({
			omitCommitGrantWithAudit: true,
			includeLegacyPutGrant: true,
		}),
		projectHarness({ unsupportedGrantCommit: true, includeLegacyPutGrant: true }),
		projectHarness({ wrongCommitProof: true }),
	]) {
		await assert.rejects(
			() => harness.service.putGrant({ actor: admin, grant: grantInput, requestId: "req-grant" }),
			(error) => {
				assert.ok(error instanceof ProjectAccessError);
				assert.equal(error.code, "PROJECT_GRANT_COMMIT_FAILED");
				assert.equal(error.status, 503);
				assert.equal(error.message, "Project grant could not be committed");
				assert.equal(error.message.includes("SECRET"), false);
				return true;
			},
		);
		assert.equal(harness.grants.size, 0, "no grant may be committed without verified audit proof");
		assert.equal(harness.legacyPutGrantCalls, 0, "separate putGrant must never be called");
		assert.ok(harness.audits.every((entry) => entry.result === "error"));
	}
});

test("putGrant fails closed when the atomic audit or grant write fails and commits both on normal success", async () => {
	const admin = { id: "admin-1", role: PROJECT_ROLE.ADMIN };
	const grantInput = {
		userId: "reviewer-1",
		projectId: "project-1",
		access: "reviewer",
		restrictedFields: ["evidence_refs"],
	};

	const auditFailure = projectHarness({ failAudit: true });
	await assert.rejects(
		() => auditFailure.service.putGrant({ actor: admin, grant: grantInput, requestId: "req-audit-fail" }),
		(error) =>
			error instanceof ProjectAccessError &&
			error.code === "PROJECT_GRANT_COMMIT_FAILED" &&
			error.status === 503 &&
			error.message === "Project grant could not be committed",
	);
	assert.equal(auditFailure.grants.size, 0, "audit failure must not leave a committed grant");
	assert.equal(auditFailure.audits.length, 0);

	const grantFailure = projectHarness({ failGrantWrite: true });
	await assert.rejects(
		() => grantFailure.service.putGrant({ actor: admin, grant: grantInput, requestId: "req-grant-fail" }),
		(error) =>
			error instanceof ProjectAccessError &&
			error.code === "PROJECT_GRANT_COMMIT_FAILED" &&
			error.status === 503 &&
			error.message.includes("SECRET") === false,
	);
	assert.equal(grantFailure.grants.size, 0);
	assert.equal(grantFailure.audits.length, 1);
	assert.equal(grantFailure.audits[0].result, "error");
	assert.equal(JSON.stringify(grantFailure.audits[0]).includes("SECRET"), false);

	const success = projectHarness();
	const committed = await success.service.putGrant({
		actor: admin,
		grant: grantInput,
		requestId: "req-commit-ok",
	});
	assert.deepEqual(committed, grantInput);
	assert.equal(success.commitCalls.length, 1);
	assert.equal(success.grants.size, 1);
	assert.equal(success.audits.length, 1);
	assert.equal(success.audits[0].result, "allowed");
	assert.equal(success.audits[0].auditId, success.commitCalls[0].audit.auditId);
	assert.equal(success.audits[0].requestId, "req-commit-ok");
});

test("private evidence access requires explicit evidence field permission, private backend, safe media type and durable audit", async () => {
	const evidence = {
		mediaId: "ev-1",
		projectId: "project-1",
		storageKey: "private-bucket/project-1/evidence.pdf",
		contentType: "application/pdf",
		filename: "../secret-report.pdf",
	};
	const payloadBytes = new TextEncoder().encode("PRIVATE-EVIDENCE-BYTES");
	const editor = { id: "editor-1", role: PROJECT_ROLE.EDITOR };

	const deniedHarness = projectHarness({
		grant: {
			userId: editor.id,
			projectId: "project-1",
			access: "enterprise_editor",
			restrictedFields: ["client_contact"],
		},
		evidence,
		backend: () => ({ bytes: payloadBytes, contentType: "application/pdf", filename: "secret-report.pdf" }),
	});
	await assert.rejects(
		() =>
			deniedHarness.service.readPrivateEvidence({
				actor: editor,
				projectId: "project-1",
				mediaId: "ev-1",
				download: false,
			}),
		(error) => error instanceof ProjectAccessError && error.code === "PROJECT_ACCESS_DENIED",
	);
	assert.equal(deniedHarness.backendReads, 0);
	assert.equal(deniedHarness.audits[0].result, "denied");

	const allowedGrant = {
		userId: editor.id,
		projectId: "project-1",
		access: "enterprise_editor",
		restrictedFields: ["evidence_refs"],
	};
	const allowedHarness = projectHarness({
		grant: allowedGrant,
		evidence,
		backend: (reference) => {
			assert.equal(reference.storageKey, evidence.storageKey);
			return { bytes: payloadBytes, contentType: "application/pdf", filename: "secret-report.pdf" };
		},
	});
	const result = await allowedHarness.service.readPrivateEvidence({
		actor: editor,
		projectId: "project-1",
		mediaId: "ev-1",
		download: true,
		requestId: "req-evidence",
	});
	assert.deepEqual(Array.from(result.bytes), Array.from(payloadBytes));
	assert.equal(result.contentType, "application/pdf");
	assert.equal(result.filename, "secret-report.pdf");
	assert.equal(result.download, true);
	assert.equal(allowedHarness.audits.length, 1);
	const auditJson = JSON.stringify(allowedHarness.audits[0]);
	for (const forbidden of [
		"PRIVATE-EVIDENCE-BYTES",
		"private-bucket",
		"secret-report.pdf",
		"project-1/evidence.pdf",
	]) {
		assert.equal(auditJson.includes(forbidden), false);
	}

	const missingBackend = projectHarness({ grant: allowedGrant, evidence });
	await assert.rejects(
		() =>
			missingBackend.service.readPrivateEvidence({
				actor: editor,
				projectId: "project-1",
				mediaId: "ev-1",
				download: false,
			}),
		(error) => error instanceof ProjectAccessError && error.code === "PRIVATE_EVIDENCE_UNAVAILABLE",
	);
	assert.equal(missingBackend.audits[0].result, "unavailable");

	const activeType = projectHarness({
		grant: allowedGrant,
		evidence,
		backend: () => ({
			bytes: new TextEncoder().encode("<svg onload=alert(1)>"),
			contentType: "image/svg+xml",
			filename: "active.svg",
		}),
	});
	await assert.rejects(
		() =>
			activeType.service.readPrivateEvidence({
				actor: editor,
				projectId: "project-1",
				mediaId: "ev-1",
				download: false,
			}),
		(error) => error instanceof ProjectAccessError && error.code === "PRIVATE_EVIDENCE_UNAVAILABLE",
	);
	assert.equal(activeType.audits.at(-1).result, "denied");

	const auditFail = projectHarness({
		grant: allowedGrant,
		evidence,
		backend: () => ({ bytes: payloadBytes, contentType: "application/pdf" }),
		failAudit: true,
	});
	await assert.rejects(
		() =>
			auditFail.service.readPrivateEvidence({
				actor: editor,
				projectId: "project-1",
				mediaId: "ev-1",
				download: true,
			}),
		(error) => error instanceof ProjectAccessError && error.code === "PROJECT_AUDIT_UNAVAILABLE",
	);
});

function routePluginContext(options = {}) {
	const maps = {
		project_access_grants: new Map(),
		project_audit_log: new Map(),
		private_evidence_index: new Map(),
	};
	if (options.grant) {
		maps.project_access_grants.set(
			`grant:${encodeURIComponent(options.grant.userId)}:${encodeURIComponent(options.grant.projectId)}`,
			options.grant,
		);
	}
	if (options.evidence) {
		maps.private_evidence_index.set(`evidence:${encodeURIComponent(options.evidence.mediaId)}`, options.evidence);
	}
	const storage = Object.fromEntries(
		Object.entries(maps).map(([name, map]) => [
			name,
			{
				async get(key) {
					return map.get(key) ?? null;
				},
				async put(key, value) {
					map.set(key, value);
				},
				async delete() {
					throw new Error("append-only audit/grant storage must not be deleted by handlers");
				},
			},
		]),
	);
	return {
		storage,
		content: {
			async get(collection, id) {
				if (collection !== "projects" || id !== (options.projectId ?? "project-1")) return null;
				return { id, status: "draft", data: clone(options.projectData ?? validProjectData()) };
			},
		},
		user: options.user,
		input: options.input,
		request: new Request("https://example.test/_emdash/api/plugins/advertising-governance/route", {
			method: "POST",
			headers: { "X-EmDash-Request": "1" },
		}),
		requestMeta: { ip: "127.0.0.1", userAgent: "test", referer: null, geo: null },
		log: noopLogger(),
		kv: {
			async get() {
				return null;
			},
			async set() {},
		},
		settings: {
			async get() {
				return null;
			},
			async set() {},
		},
		plugin: { id: "advertising-governance", version: "1.0.0" },
		site: { name: "Test", url: "https://example.test", locale: "en" },
		url: (path) => `https://example.test${path}`,
		maps,
	};
}

function createAtomicMapRepository(maps) {
	return {
		async getGrant(userId, projectId) {
			return maps.project_access_grants.get(projectGrantStorageKey(userId, projectId)) ?? null;
		},
		async getPrivateEvidence(mediaId) {
			return maps.private_evidence_index.get(privateEvidenceStorageKey(mediaId)) ?? null;
		},
		async appendAudit(record) {
			maps.project_audit_log.set(record.auditId, record);
		},
		async commitGrantWithAudit({ grant, audit }) {
			maps.project_access_grants.set(
				projectGrantStorageKey(grant.userId, grant.projectId),
				grant,
			);
			maps.project_audit_log.set(audit.auditId, audit);
			return { status: "committed", auditId: audit.auditId };
		},
	};
}

test("native Project routes enforce authorization, strip private fields and return no-store private evidence bytes", async () => {
	let sequence = 0;
	const evidence = {
		mediaId: "ev-route-1",
		projectId: "project-1",
		storageKey: "private-bucket/route-evidence.pdf",
		contentType: "application/pdf",
		filename: "route-evidence.pdf",
	};
	const grant = {
		userId: "editor-1",
		projectId: "project-1",
		access: "enterprise_editor",
		restrictedFields: ["client_contact", "evidence_refs"],
	};
	const plugin = createGovernancePlugin({
		now: () => POLICY_NOW,
		randomId: () => `route-${++sequence}`,
		privateEvidenceBackend: {
			async read() {
				return {
					bytes: new TextEncoder().encode("ROUTE-PRIVATE-BYTES"),
					contentType: "application/pdf",
					filename: "route-evidence.pdf",
				};
			},
		},
	});

	const deniedCtx = routePluginContext({
		user: { id: "editor-ungranted", email: "e@example.test", name: null, role: PROJECT_ROLE.EDITOR, createdAt: "" },
		input: { projectId: "project-1" },
	});
	await assert.rejects(
		() => plugin.routes["projects/read"].handler(deniedCtx),
		(error) => {
			assert.ok(error instanceof PluginRouteError);
			assert.equal(error.code, "PROJECT_ACCESS_DENIED");
			assert.equal(error.status, 403);
			return true;
		},
	);

	const readCtx = routePluginContext({
		user: { id: "editor-1", email: "e@example.test", name: null, role: PROJECT_ROLE.EDITOR, createdAt: "" },
		input: { projectId: "project-1" },
		grant,
	});
	const projectResult = await plugin.routes["projects/read"].handler(readCtx);
	assert.equal(projectResult.id, "project-1");
	assert.equal(projectResult.data.client_contact, "PRIVATE-CLIENT-CONTACT");
	assert.equal(Object.hasOwn(projectResult.data, "site_address"), false);
	assert.equal(JSON.stringify(projectResult).includes("PRIVATE-SITE-ADDRESS"), false);
	assert.equal(readCtx.maps.project_audit_log.size, 1);
	assert.equal([...readCtx.maps.project_audit_log.values()][0].result, "allowed");

	const evidenceCtx = routePluginContext({
		user: { id: "editor-1", email: "e@example.test", name: null, role: PROJECT_ROLE.EDITOR, createdAt: "" },
		input: { projectId: "project-1", mediaId: "ev-route-1", download: true },
		grant,
		evidence,
	});
	const raw = await plugin.routes["projects/evidence/read"].handler(evidenceCtx);
	assert.equal(raw.__emdashPluginResponse, true);
	assert.equal(raw.status, 200);
	assert.equal(raw.body.kind, "bytes");
	assert.equal(new TextDecoder().decode(raw.body.value), "ROUTE-PRIVATE-BYTES");
	const headerMap = new Map(raw.headers);
	assert.match(headerMap.get("content-type"), /^application\/pdf$/i);
	assert.match(headerMap.get("cache-control"), /no-store/i);
	assert.match(headerMap.get("content-disposition"), /^attachment; filename="route-evidence\.pdf"$/i);
	const audit = [...evidenceCtx.maps.project_audit_log.values()][0];
	assert.equal(audit.action, "project.private_media.download");
	assert.equal(JSON.stringify(audit).includes("ROUTE-PRIVATE-BYTES"), false);
	assert.equal(JSON.stringify(audit).includes("private-bucket"), false);
});

test("Project grant administration is admin-only, rejects malformed input, and records append-only audit summaries", async () => {
	let sequence = 0;
	const requestGrant = {
		userId: "reviewer-1",
		projectId: "project-1",
		access: "reviewer",
		restrictedFields: ["evidence_refs"],
	};
	const defaultPlugin = createGovernancePlugin({
		now: () => POLICY_NOW,
		randomId: () => `grant-${++sequence}`,
	});
	const editorCtx = routePluginContext({
		user: { id: "editor-1", email: "e@example.test", name: null, role: PROJECT_ROLE.EDITOR, createdAt: "" },
		input: requestGrant,
	});
	await assert.rejects(
		() => defaultPlugin.routes["projects/grants/put"].handler(editorCtx),
		(error) => error instanceof PluginRouteError && error.status === 403,
	);
	assert.equal(editorCtx.maps.project_access_grants.size, 0);
	assert.equal([...editorCtx.maps.project_audit_log.values()][0].result, "denied");

	const defaultAdminCtx = routePluginContext({
		user: { id: "admin-1", email: "a@example.test", name: null, role: PROJECT_ROLE.ADMIN, createdAt: "" },
		input: requestGrant,
	});
	await assert.rejects(
		() => defaultPlugin.routes["projects/grants/put"].handler(defaultAdminCtx),
		(error) =>
			error instanceof PluginRouteError &&
			error.status === 503 &&
			error.code === "PROJECT_GRANT_COMMIT_FAILED",
	);
	assert.equal(
		defaultAdminCtx.maps.project_access_grants.size,
		0,
		"default plugin storage lacks an atomic grant+audit port and must fail closed",
	);

	const adminCtx = routePluginContext({
		user: { id: "admin-1", email: "a@example.test", name: null, role: PROJECT_ROLE.ADMIN, createdAt: "" },
		input: requestGrant,
	});
	const atomicPlugin = createGovernancePlugin({
		now: () => POLICY_NOW,
		randomId: () => `grant-${++sequence}`,
		projectAccessRepository: createAtomicMapRepository(adminCtx.maps),
	});
	const result = await atomicPlugin.routes["projects/grants/put"].handler(adminCtx);
	assert.equal(result.ok, true);
	assert.deepEqual(result.grant.restrictedFields, ["evidence_refs"]);
	assert.equal(adminCtx.maps.project_access_grants.size, 1);
	const audit = [...adminCtx.maps.project_audit_log.values()][0];
	assert.equal(audit.action, "project.permission.update");
	assert.equal(audit.result, "allowed");
	assert.deepEqual(audit.changedFieldsSummary, ["access", "restrictedFields"]);
	assert.equal(JSON.stringify(audit).includes("evidence_refs"), false);

	const malformedCtx = routePluginContext({
		user: { id: "admin-1", email: "a@example.test", name: null, role: PROJECT_ROLE.ADMIN, createdAt: "" },
		input: {
			userId: "reviewer-1",
			projectId: "project-1",
			access: "reviewer",
			restrictedFields: ["unknown_private_field"],
		},
	});
	await assert.rejects(
		() => atomicPlugin.routes["projects/grants/put"].handler(malformedCtx),
		(error) => error instanceof PluginRouteError && error.status === 400,
	);
});

function validInquiryPayload(overrides = {}) {
	return {
		name: "Ada Lovelace",
		contact: "ada@example.test",
		company: "Example Studio",
		inquiryType: "product",
		subjectRef: { collection: "products", id: "public-product" },
		message: "Please confirm dimensions and lead time.",
		consent: {
			policyVersion: "policy-v1",
			accepted: true,
			timestamp: "2026-12-18T09:59:00.000Z",
		},
		...overrides,
	};
}

function inquiryRequest(payload = validInquiryPayload(), overrides = {}) {
	const headers = new Headers({
		Origin: "https://example.test",
		"Content-Type": "application/json",
		"Sec-Fetch-Site": "same-origin",
	});
	for (const [name, value] of Object.entries(overrides.headers ?? {})) {
		if (value === null) headers.delete(name);
		else headers.set(name, value);
	}
	const method = overrides.method ?? "POST";
	const body =
		overrides.rawBody !== undefined
			? overrides.rawBody
			: method === "GET" || method === "HEAD"
				? undefined
				: JSON.stringify(payload);
	return new Request(overrides.url ?? "https://example.test/api/inquiry", {
		method,
		headers,
		body,
	});
}

function inquiryHarness(overrides = {}) {
	const saved = [];
	const notificationUpdates = [];
	const notificationCalls = [];
	const rateCalls = [];
	let sequence = 0;
	const dependencies = createRuntimeInquiryDependencies({
		acceptedConsentVersions: ["policy-v1"],
		now: () => POLICY_NOW,
		createId: () => `inq_test_${++sequence}`,
		logger: noopLogger(),
		store: {
			async save(record) {
				if (overrides.storageError) throw new Error("SECRET_STORAGE_ERROR");
				saved.push(record);
			},
			async markNotification(id, status) {
				notificationUpdates.push({ id, status });
			},
		},
		rateLimiter: overrides.rateLimiter ?? {
			async consume(input) {
				rateCalls.push(input);
				return { allowed: true };
			},
		},
		subjectDirectory: overrides.subjectDirectory ?? {
			async verify(collection, slug) {
				if (collection === "products" && slug === "public-product") return { status: "public" };
				return { status: "not_found" };
			},
		},
		notifier: overrides.notifier ?? {
			async deliver(record) {
				notificationCalls.push(record.id);
				return { status: "not_configured" };
			},
		},
		maxBodyBytes: overrides.maxBodyBytes,
	});
	return {
		handler: createInquiryPostHandler(dependencies),
		saved,
		notificationUpdates,
		notificationCalls,
		rateCalls,
	};
}

async function expectJson(response) {
	return response.json();
}

test("inquiry endpoint accepts the FE contract, stores normalized consent version, and returns a no-cache redacted 201", async () => {
	const harness = inquiryHarness();
	const response = await harness.handler(
		inquiryRequest(validInquiryPayload({ company: "  ", message: "  Need\r\nspecs  " })),
		{ clientId: "203.0.113.10" },
	);
	assert.equal(response.status, 201);
	assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
	assert.match(response.headers.get("cache-control"), /no-store/);
	assert.equal(response.headers.get("pragma"), "no-cache");
	assert.equal(response.headers.get("x-content-type-options"), "nosniff");
	assert.equal(response.headers.get("referrer-policy"), "no-referrer");
	assert.equal(response.headers.get("vary"), "Origin");
	const body = await expectJson(response);
	assert.deepEqual(body, { ok: true, submissionId: "inq_test_1" });
	assert.equal(JSON.stringify(body).includes("notification"), false);
	assert.equal(harness.saved.length, 1);
	const record = harness.saved[0];
	assert.equal(record.name, "Ada Lovelace");
	assert.equal(record.company, undefined);
	assert.equal(record.message, "Need\nspecs");
	assert.equal(record.consent.policyVersion, "policy-v1");
	assert.equal(record.consent.accepted, true);
	assert.equal(record.consent.serverTimestamp, POLICY_NOW.toISOString());
	assert.equal(record.subjectRef.id, "public-product");
	assert.equal(record.website, undefined);
	assert.match(record.abusePrevention.clientKeyHash, /^[a-f0-9]{64}$/);
	assert.equal(JSON.stringify(record).includes("203.0.113.10"), false);
	assert.deepEqual(harness.notificationUpdates, [
		{ id: "inq_test_1", status: "not_configured" },
	]);
});

test("inquiry Origin, CSRF/fetch-metadata and content-type checks reject before storage", async () => {
	const cases = [
		{ headers: { Origin: null } },
		{ headers: { Origin: "https://evil.example" } },
		{ headers: { Origin: "null" } },
		{ headers: { "Sec-Fetch-Site": "cross-site" } },
		{ headers: { "Sec-Fetch-Site": "same-site" } },
		{ headers: { "Content-Type": "text/plain" } },
		{ headers: { "Content-Type": "application/x-www-form-urlencoded" } },
	];
	for (const input of cases) {
		const harness = inquiryHarness();
		const response = await harness.handler(inquiryRequest(validInquiryPayload(), input));
		assert.equal(response.status, 403, JSON.stringify(input));
		assert.match(response.headers.get("cache-control"), /no-store/);
		assert.deepEqual(await expectJson(response), {
			ok: false,
			error: { code: "CONSENT_OR_ORIGIN_REQUIRED" },
		});
		assert.equal(harness.saved.length, 0);
	}
	assert.equal(
		isSameOriginJsonRequest(
			inquiryRequest(validInquiryPayload(), { headers: { Origin: "https://example.test" } }),
		),
		true,
	);
});

test("inquiry consent and policy version validation rejects missing, false, stale, malformed and mismatched consent", async () => {
	const missingHarness = inquiryHarness();
	const missing = await missingHarness.handler(
		inquiryRequest({
			...validInquiryPayload(),
			consent: undefined,
		}),
	);
	assert.equal(missing.status, 403);
	assert.deepEqual(await expectJson(missing), {
		ok: false,
		error: { code: "CONSENT_OR_ORIGIN_REQUIRED" },
	});

	const falseHarness = inquiryHarness();
	const denied = await falseHarness.handler(
		inquiryRequest({
			...validInquiryPayload(),
			consent: { ...validInquiryPayload().consent, accepted: false },
		}),
	);
	assert.equal(denied.status, 403);
	assert.equal(falseHarness.saved.length, 0);

	for (const consent of [
		{ ...validInquiryPayload().consent, policyVersion: "old-policy-v0" },
		{ ...validInquiryPayload().consent, policyVersion: "" },
		{ ...validInquiryPayload().consent, timestamp: "not-a-timestamp" },
		{ ...validInquiryPayload().consent, timestamp: "2030-01-01T00:00:00.000Z" },
		{ ...validInquiryPayload().consent, timestamp: "2026-12-16T00:00:00.000Z" },
	]) {
		const harness = inquiryHarness();
		const response = await harness.handler(
			inquiryRequest({ ...validInquiryPayload(), consent }),
		);
		assert.equal(response.status, 400, JSON.stringify(consent));
		const body = await expectJson(response);
		assert.equal(body.ok, false);
		assert.equal(body.error.code, "VALIDATION_ERROR");
		assert.ok(body.error.fields.consent, "consent field error required");
		assert.equal(harness.saved.length, 0);
		assert.equal(JSON.stringify(body).includes("policy-v"), false);
	}
});

test("inquiry field validation covers contact formats, lengths, unknown fields and bounded bodies", async () => {
	const invalidPayloads = [
		[{ name: "" }, "name"],
		[{ contact: "not-a-contact" }, "contact"],
		[{ contact: "+123" }, "contact"],
		[{ message: "" }, "message"],
		[{ message: "x".repeat(5001) }, "message"],
		[{ inquiryType: "unknown" }, "inquiryType"],
		[{ company: "x".repeat(201) }, "company"],
	];
	for (const [override, field] of invalidPayloads) {
		const harness = inquiryHarness();
		const response = await harness.handler(inquiryRequest(validInquiryPayload(override)));
		assert.equal(response.status, 400, JSON.stringify(override));
		const body = await expectJson(response);
		assert.equal(body.error.code, "VALIDATION_ERROR");
		assert.ok(body.error.fields[field], `${field} field error expected`);
		assert.equal(harness.saved.length, 0);
	}

	const phoneHarness = inquiryHarness();
	const phone = await phoneHarness.handler(
		inquiryRequest(
			validInquiryPayload({
				contact: "+86 21-5555-0100",
				subjectRef: undefined,
				inquiryType: "contact",
			}),
		),
	);
	assert.equal(phone.status, 201, "valid phone contact remains accepted");

	const unknownHarness = inquiryHarness();
	const unknown = await unknownHarness.handler(
		inquiryRequest({ ...validInquiryPayload(), projectId: "project-secret-id" }),
	);
	assert.equal(unknown.status, 400);
	const unknownBody = await expectJson(unknown);
	assert.deepEqual(unknownBody, {
		ok: false,
		error: { code: "VALIDATION_ERROR", fields: { form: "invalid_payload" } },
	});
	assert.equal(JSON.stringify(unknownBody).includes("project-secret-id"), false);

	const malformedHarness = inquiryHarness();
	const malformed = await malformedHarness.handler(
		inquiryRequest(validInquiryPayload(), { rawBody: "{not-json" }),
	);
	assert.equal(malformed.status, 400);
	assert.equal(malformedHarness.saved.length, 0);

	const largeHarness = inquiryHarness({ maxBodyBytes: 64 });
	const large = await largeHarness.handler(inquiryRequest(validInquiryPayload()));
	assert.equal(large.status, 413);
	const largeBody = await expectJson(large);
	assert.equal(largeBody.error.code, "VALIDATION_ERROR");
	assert.ok(largeBody.error.fields.form);

	const getHarness = inquiryHarness();
	const getResponse = await getHarness.handler(inquiryRequest(undefined, { method: "GET" }));
	assert.equal(getResponse.status, 405);
	assert.equal(getResponse.headers.get("allow"), "POST");
	assert.match(getResponse.headers.get("cache-control"), /no-store/);
});

test("subjectRef accepts only public collection slugs and never reveals Project/private/draft existence", async () => {
	const invalidRefs = [
		{ collection: "projects", id: "project-1" },
		{ collection: "knowledge", id: "article-1" },
		{ collection: "products", id: "en/public-product" },
		{ collection: "products", id: "/en/public-product" },
		{ collection: "projects", id: "01ARZ3NDEKTSV4RRFFQ69G5FAV" },
		{ collection: "projects", id: "01arz3ndektsv4rrffq69g5fav" },
		{ collection: "products", id: "bad%2Fslug" },
		{ collection: "products", id: "bad/slug" },
		{ collection: "products", id: "Bad-Slug" },
		{ collection: "products", id: "bad slug" },
		{ collection: "products", id: "" },
		{ collection: "products", id: "public-product", extra: "project-id" },
	];
	let directoryCalls = 0;
	const directory = {
		async verify() {
			directoryCalls += 1;
			return { status: "public" };
		},
	};
	for (const subjectRef of invalidRefs) {
		const harness = inquiryHarness({ subjectDirectory: directory });
		const response = await harness.handler(
			inquiryRequest(
				validInquiryPayload({
					inquiryType: subjectRef.collection === "products" ? "product" : "project",
					subjectRef,
				}),
			),
		);
		assert.equal(response.status, 400, JSON.stringify(subjectRef));
		const body = await expectJson(response);
		assert.equal(body.error.code, "VALIDATION_ERROR");
		assert.ok(body.error.fields.subjectRef, "subjectRef must be rejected generically");
		assert.equal(harness.saved.length, 0);
	}
	assert.equal(directoryCalls, 0, "syntactically invalid subjectRefs must not query the directory");

	const mismatch = inquiryHarness();
	const mismatchResponse = await mismatch.handler(
		inquiryRequest(
			validInquiryPayload({
				inquiryType: "contact",
				subjectRef: { collection: "products", id: "public-product" },
			}),
		),
	);
	assert.equal(mismatchResponse.status, 400);

	const notFound = inquiryHarness();
	const notFoundResponse = await notFound.handler(
		inquiryRequest(validInquiryPayload({ subjectRef: { collection: "products", id: "private-product" } })),
	);
	const draftDirectory = createPublicSubjectDirectory({
		lookup: async (_collection, slug, locale) =>
			slug === "draft-product" && locale === "en"
				? {
						entry: {
							data: {
								status: "published",
								public_claim_status: "prohibited",
							},
						},
					}
				: { entry: null },
	});
	const unapproved = inquiryHarness({ subjectDirectory: draftDirectory });
	const unapprovedResponse = await unapproved.handler(
		inquiryRequest(validInquiryPayload({ subjectRef: { collection: "products", id: "draft-product" } })),
	);
	const [notFoundBody, unapprovedBody] = await Promise.all([
		expectJson(notFoundResponse),
		expectJson(unapprovedResponse),
	]);
	assert.equal(notFoundResponse.status, 400);
	assert.equal(unapprovedResponse.status, 400);
	assert.deepEqual(notFoundBody, unapprovedBody);
	assert.equal(JSON.stringify(unapprovedBody).includes("draft-product"), false);

	const errorDirectory = inquiryHarness({
		subjectDirectory: {
			async verify() {
				return { status: "error" };
			},
		},
	});
	const directoryError = await errorDirectory.handler(
		inquiryRequest(validInquiryPayload()),
	);
	assert.equal(directoryError.status, 503);
	assert.deepEqual(await expectJson(directoryError), {
		ok: false,
		error: { code: "SUBMISSION_FAILED" },
	});
});

test("rate limiting returns 429 with Retry-After and the memory adapter enforces client and global windows", async () => {
	const deniedHarness = inquiryHarness({
		rateLimiter: {
			async consume() {
				return { allowed: false, retryAfterSeconds: 120 };
			},
		},
	});
	const denied = await deniedHarness.handler(inquiryRequest());
	assert.equal(denied.status, 429);
	assert.equal(denied.headers.get("retry-after"), "120");
	assert.match(denied.headers.get("cache-control"), /no-store/);
	assert.deepEqual(await expectJson(denied), {
		ok: false,
		error: { code: "RATE_LIMITED" },
	});
	assert.equal(deniedHarness.saved.length, 0);

	const limiter = new InMemoryInquiryRateLimiter({
		windowMs: 60_000,
		maxPerClient: 2,
		maxGlobal: 10,
	});
	const input = { clientKeyHash: "client-a", fingerprint: "fp", now: 1_000_000 };
	assert.equal((await limiter.consume(input)).allowed, true);
	assert.equal((await limiter.consume({ ...input, now: 1_001_000 })).allowed, true);
	const limited = await limiter.consume({ ...input, now: 1_002_000 });
	assert.equal(limited.allowed, false);
	assert.ok(limited.retryAfterSeconds >= 1);
	assert.equal(
		(await limiter.consume({ ...input, clientKeyHash: "client-b", now: 1_061_000 })).allowed,
		true,
	);

	const globalLimiter = new InMemoryInquiryRateLimiter({
		windowMs: 60_000,
		maxPerClient: 10,
		maxGlobal: 1,
	});
	assert.equal(
		(await globalLimiter.consume({ clientKeyHash: "a", fingerprint: "f", now: 2_000 })).allowed,
		true,
	);
	assert.equal(
		(
			await globalLimiter.consume({
				clientKeyHash: "b",
				fingerprint: "g",
				now: 2_001,
			})
		).allowed,
		false,
	);
});

test("honeypot and spam heuristics silently discard without store/notify and without exposing spam classification", async () => {
	const payloads = [
		validInquiryPayload({ website: "https://bot-farm.example" }),
		validInquiryPayload({
			subjectRef: undefined,
			inquiryType: "contact",
			message: "Visit https://a.example https://b.example https://c.example now",
		}),
		validInquiryPayload({
			subjectRef: undefined,
			inquiryType: "contact",
			message: "<script>alert(1)</script>",
		}),
		validInquiryPayload({
			subjectRef: undefined,
			inquiryType: "contact",
			message: "spam " + "x".repeat(40),
		}),
	];
	for (const payload of payloads) {
		const harness = inquiryHarness();
		const response = await harness.handler(inquiryRequest(payload));
		assert.equal(response.status, 201);
		const body = await expectJson(response);
		assert.equal(body.ok, true);
		assert.match(body.submissionId, /^inq_test_/);
		assert.equal(JSON.stringify(body).includes("spam"), false);
		assert.equal(harness.saved.length, 0);
		assert.equal(harness.notificationCalls.length, 0);
	}
	const oneUrlHarness = inquiryHarness();
	const allowed = await oneUrlHarness.handler(
		inquiryRequest(
			validInquiryPayload({
				subjectRef: undefined,
				inquiryType: "contact",
				message: "Please review https://example.test/reference",
			}),
		),
	);
	assert.equal(allowed.status, 201);
	assert.equal(oneUrlHarness.saved.length, 1);
});

test("storage failures are redacted 503s, and notification failures never convert a stored inquiry into an error or a sent claim", async () => {
	const storageHarness = inquiryHarness({ storageError: true });
	const storageResponse = await storageHarness.handler(inquiryRequest());
	assert.equal(storageResponse.status, 503);
	assert.match(storageResponse.headers.get("cache-control"), /no-store/);
	const storageBody = await expectJson(storageResponse);
	assert.deepEqual(storageBody, {
		ok: false,
		error: { code: "SUBMISSION_FAILED" },
	});
	assert.equal(JSON.stringify(storageBody).includes("SECRET"), false);

	const notifierHarness = inquiryHarness({
		notifier: {
			async deliver() {
				throw new Error("SECRET_PROVIDER_TOKEN");
			},
		},
	});
	const notifierResponse = await notifierHarness.handler(inquiryRequest());
	assert.equal(notifierResponse.status, 201);
	const notifierBody = await expectJson(notifierResponse);
	assert.deepEqual(notifierBody, { ok: true, submissionId: "inq_test_1" });
	assert.equal(JSON.stringify(notifierBody).includes("SECRET_PROVIDER_TOKEN"), false);
	assert.equal(notifierHarness.saved.length, 1);
	assert.deepEqual(notifierHarness.notificationUpdates, [
		{ id: "inq_test_1", status: "failed" },
	]);

	const sentHarness = inquiryHarness({
		notifier: {
			async deliver() {
				return { status: "sent", providerReference: "sandbox-message-1" };
			},
		},
	});
	const sentResponse = await sentHarness.handler(inquiryRequest());
	assert.equal(sentResponse.status, 201);
	const sentBody = await expectJson(sentResponse);
	assert.deepEqual(sentBody, { ok: true, submissionId: "inq_test_1" });
	assert.equal(sentHarness.notificationUpdates[0].status, "sent");
	assert.equal(JSON.stringify(sentBody).includes("sandbox-message-1"), false);
});

test("actual /api/inquiry Astro POST export is wired to the hardened handler without touching DB/network in the smoke path", async () => {
	assert.equal(typeof inquiryRoutePost, "function");
	const request = new Request("http://localhost/api/inquiry", {
		method: "POST",
		headers: {
			Origin: "http://localhost",
			"Content-Type": "application/json",
			"Sec-Fetch-Site": "same-origin",
		},
		body: JSON.stringify({
			name: "Smoke User",
			contact: "smoke@example.test",
			inquiryType: "contact",
			message: "Local endpoint smoke test",
			consent: {
				policyVersion: "placeholder-policy-v1",
				accepted: true,
				timestamp: new Date().toISOString(),
			},
		}),
	});
	const response = await inquiryRoutePost({
		request,
		clientAddress: "127.0.0.1",
	});
	assert.equal(response.status, 201);
	assert.match(response.headers.get("cache-control"), /no-store/);
	const body = await response.json();
	assert.equal(body.ok, true);
	assert.equal(typeof body.submissionId, "string");
	assert.equal(JSON.stringify(body).includes("notification"), false);
});
