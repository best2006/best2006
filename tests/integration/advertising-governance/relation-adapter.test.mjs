import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";

import {
	createHostProjectCaseRelationResolver,
} from "../../../src/integrations/advertising-governance/project-case-relation-adapter.ts";
import {
	createAdvertisingGovernanceHostDescriptor,
} from "../../../src/integrations/advertising-governance/plugin-descriptor.ts";
import {
	createAdvertisingGovernanceHostPlugin,
	createPlugin,
} from "../../../src/integrations/advertising-governance/plugin-entry.ts";

const CASE_INPUT = Object.freeze({
	relation: "project_cases",
	caseEntryId: "case-entry-1",
	caseTranslationGroup: "case-group-1",
	caseLocale: "en",
	caseSlug: "public-case",
});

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

function validCase(overrides = {}) {
	return {
		title: "Approved public case",
		...approvedEvidence(),
		redaction_completed: true,
		image_authorization_refs: ["authorization:case-image:1"],
		cover: {
			id: "case-cover-1",
			src: "https://cdn.example.test/case-cover.jpg",
		},
		body: [{ _type: "block", children: [{ _type: "span", text: "Redacted" }] }],
		...overrides,
	};
}

function validProjectData(overrides = {}) {
	return {
		title: "Internal Project",
		project_no: "P-001",
		project_status: "completed",
		client_contact: "PRIVATE-CLIENT-CONTACT",
		site_address: "PRIVATE-SITE-ADDRESS",
		public_reuse_status: "public_approved",
		source_owner: "owner-1",
		reviewer: "reviewer-1",
		verified_at: "2026-05-01T00:00:00.000Z",
		expires_at: "2027-01-01T00:00:00.000Z",
		evidence_refs: ["PRIVATE-EVIDENCE-REF"],
		authorization_scope: "public web en",
		...overrides,
	};
}

function projectSnapshot(id = "project-1", overrides = {}) {
	return {
		id,
		type: "projects",
		slug: `slug-${id}`,
		status: "draft",
		locale: "en",
		translationGroup: `group-${id}`,
		data: validProjectData(),
		...overrides,
	};
}

function projectRef(id, group) {
	return {
		id,
		slug: `slug-${id}`,
		collection: "projects",
		title: `Project ${id}`,
		locale: "en",
		translationGroup: group,
		sortOrder: 0,
	};
}

function createContentReader(options = {}) {
	const calls = [];
	const liveRefs = options.liveRefs ?? [projectRef("project-live", "group-live")];
	const stagedRefs = options.stagedRefs ?? [projectRef("project-1", "group-project-1")];
	const projects = new Map(
		(options.projects ?? [projectSnapshot("project-1"), projectSnapshot("project-live")]).map(
			(project) => [project.id, project],
		),
	);
	const projectDrafts = new Map(Object.entries(options.projectDrafts ?? {}));
	let caseReferencesMode = options.caseReferencesMode ?? "normal";
	let casePageCursor = options.casePageCursor;

	return {
		calls,
		setCaseReferencesMode(mode) {
			caseReferencesMode = mode;
		},
		setCasePageCursor(cursor) {
			casePageCursor = cursor;
		},
		async getContent(_db, collection, id, locale, referenceOptions, getOptions) {
			calls.push({
				collection,
				id,
				locale,
				referenceOptions,
				getOptions,
			});
			if (collection === "cases") {
				const selectedRefs =
					referenceOptions?.includeDrafts === true ? stagedRefs : liveRefs;
				const references =
					caseReferencesMode === "missing"
						? undefined
						: {
								project: {
									children: caseReferencesMode === "none" ? [] : selectedRefs,
									...(casePageCursor ? { nextCursor: casePageCursor } : {}),
								},
							};
				return {
					success: true,
					data: {
						item: {
							id,
							type: "cases",
							status: "draft",
							slug: "public-case",
							locale,
							translationGroup: "case-group-1",
							data: validCase(),
							...(references ? { references } : {}),
						},
					},
				};
			}

			if (collection === "projects") {
				const project = projects.get(id);
				if (!project) {
					return {
						success: false,
						error: { code: "NOT_FOUND", message: "Project not found" },
					};
				}
				const draft = projectDrafts.get(id);
				return {
					success: true,
					data: {
						item: structuredClone({
							...project,
							...(draft ? { draftRevisionId: draft.id } : {}),
						}),
					},
				};
			}

			throw new Error(`Unexpected collection ${collection}`);
		},
		async getRevision(_db, revisionId) {
			calls.push({ collection: "revisions", revisionId });
			for (const revision of projectDrafts.values()) {
				if (revision.id === revisionId) return structuredClone(revision);
			}
			return null;
		},
	};
}

function hookContext() {
	return {
		plugin: { id: "advertising-governance", version: "1.0.0" },
		storage: {},
		kv: {},
		settings: {},
		log: { info() {}, warn() {}, error() {} },
		site: {},
		url: (path) => `https://example.test${path}`,
	};
}

function realShapedCaseEvent(data = validCase(), overrides = {}) {
	return {
		content: {
			id: "case-entry-1",
			type: "cases",
			status: "draft",
			slug: "public-case",
			locale: "en",
			translationGroup: "case-group-1",
			authorId: "editor-1",
			primaryBylineId: null,
			createdAt: "2026-12-18T09:55:00.000Z",
			updatedAt: "2026-12-18T09:55:00.000Z",
			publishedAt: null,
			scheduledAt: null,
			liveRevisionId: null,
			draftRevisionId: "revision-case-1",
			version: 1,
			data,
			...overrides,
		},
		collection: "cases",
		origin: { source: "api" },
		actor: { id: "editor-1", role: 40, source: "api" },
	};
}

test("native descriptor registers the host wrapper as a resolvable native plugin entry", () => {
	const descriptor = createAdvertisingGovernanceHostDescriptor();
	assert.equal(descriptor.id, "advertising-governance");
	assert.equal(descriptor.version, "1.0.0");
	assert.equal(descriptor.format, "native");
	assert.deepEqual(descriptor.options, { publishPolicyEnabled: false });
	assert.match(descriptor.entrypoint.replaceAll("\\", "/"), /\/src\/integrations\/advertising-governance\/plugin-entry\.ts$/);
	assert.equal(existsSync(descriptor.entrypoint), true);

	const plugin = createPlugin();
	assert.equal(typeof plugin.hooks["content:beforePublish"]?.handler, "function");
	assert.equal(typeof plugin.hooks["content:beforeSchedule"]?.handler, "function");
	// A1: the host-wired production plugin registers the narrow demo/AI claim
	// save guard (the bare factory without host ports keeps no save hook).
	assert.equal(typeof plugin.hooks["content:beforeSave"]?.handler, "function");
	assert.ok(plugin.capabilities.includes("content:write"));
	assert.deepEqual(Object.keys(plugin.routes).sort(), [
		"projects/evidence/read",
		"projects/grants/put",
		"projects/read",
	]);
});

test("host relation adapter requests draft-aware content and prefers staged references over live edges", async () => {
	const reader = createContentReader();
	const resolver = createHostProjectCaseRelationResolver({
		getDb: async () => ({ marker: "db" }),
		getContent: reader.getContent,
	});

	const result = await resolver.resolve(CASE_INPUT);
	assert.equal(result.status, "linked");
	assert.equal(result.project.id, "project-1");
	assert.equal(result.project.data.client_contact, "PRIVATE-CLIENT-CONTACT");
	assert.equal(reader.calls[0].collection, "cases");
	assert.equal(reader.calls[0].id, "case-entry-1");
	assert.deepEqual(reader.calls[0].referenceOptions, { includeDrafts: true });
	assert.deepEqual(reader.calls[0].getOptions, { exactId: true });
	assert.equal(reader.calls[1].collection, "projects");
	assert.equal(reader.calls[1].id, "project-1");
	assert.deepEqual(reader.calls[1].getOptions, { exactId: true });
});

test("real-shaped Case hook events use the host resolver for linked and independent Cases", async () => {
	const reader = createContentReader();
	const plugin = createAdvertisingGovernanceHostPlugin({
		getDb: async () => ({ marker: "db" }),
		getContent: reader.getContent,
	});
	const event = realShapedCaseEvent();
	assert.equal("references" in event.content, false);
	assert.equal("project" in event.content.data, false);

	const publishDecision = await plugin.hooks["content:beforePublish"].handler(
		event,
		hookContext(),
	);
	assert.equal(publishDecision, undefined);

	const scheduleDecision = await plugin.hooks["content:beforeSchedule"].handler(
		{ ...event, scheduledAt: "2027-01-01T00:00:00.000Z" },
		hookContext(),
	);
	assert.equal(scheduleDecision, undefined);
	assert.equal(
		reader.calls.filter(
			(call) =>
				call.collection === "cases" &&
				call.referenceOptions?.includeDrafts === true,
		).length,
		2,
	);

	const independentReader = createContentReader({ stagedRefs: [], liveRefs: [] });
	const independentPlugin = createAdvertisingGovernanceHostPlugin({
		getDb: async () => ({ marker: "db" }),
		getContent: independentReader.getContent,
	});
	const independentDecision =
		await independentPlugin.hooks["content:beforePublish"].handler(
			realShapedCaseEvent(
				validCase({
					independent_source_approved: true,
					independent_source_policy_ref: "policy:independent:1",
					independent_source_evidence_refs: ["evidence:independent:1"],
				}),
			),
			hookContext(),
		);
	assert.equal(independentDecision, undefined);
});

test("forged content fields never replace stage resolution and multi/missing/error cases fail closed", async () => {
	const reader = createContentReader({
		stagedRefs: [
			projectRef("project-1", "group-1"),
			projectRef("project-2", "group-2"),
		],
		projects: [projectSnapshot("project-1"), projectSnapshot("project-2")],
	});
	const plugin = createAdvertisingGovernanceHostPlugin({
		getDb: async () => ({ marker: "db" }),
		getContent: reader.getContent,
	});

	const multiple = await plugin.hooks["content:beforePublish"].handler(
		realShapedCaseEvent(),
		hookContext(),
	);
	assert.equal(multiple?.cancel, true);
	assert.equal(JSON.stringify(multiple).includes("PRIVATE-"), false);

	const forgedReader = createContentReader({ stagedRefs: [], liveRefs: [] });
	const forgedPlugin = createAdvertisingGovernanceHostPlugin({
		getDb: async () => ({ marker: "db" }),
		getContent: forgedReader.getContent,
	});
	const forged = await forgedPlugin.hooks["content:beforePublish"].handler(
		realShapedCaseEvent(validCase({ project: "project-1" })),
		hookContext(),
	);
	assert.equal(forged?.cancel, true);

	const missingReader = createContentReader({ projects: [] });
	const missingPlugin = createAdvertisingGovernanceHostPlugin({
		getDb: async () => ({ marker: "db" }),
		getContent: missingReader.getContent,
	});
	const missing = await missingPlugin.hooks["content:beforePublish"].handler(
		realShapedCaseEvent(),
		hookContext(),
	);
	assert.equal(missing?.cancel, true);

	const noPageReader = createContentReader({ caseReferencesMode: "missing" });
	const noPageResolver = createHostProjectCaseRelationResolver({
		getDb: async () => ({ marker: "db" }),
		getContent: noPageReader.getContent,
	});
	assert.equal((await noPageResolver.resolve(CASE_INPUT)).status, "error");

	const truncatedReader = createContentReader({ casePageCursor: "cursor-2" });
	const truncatedResolver = createHostProjectCaseRelationResolver({
		getDb: async () => ({ marker: "db" }),
		getContent: truncatedReader.getContent,
	});
	assert.equal((await truncatedResolver.resolve(CASE_INPUT)).status, "error");

	const missingInputPlugin = createAdvertisingGovernanceHostPlugin({
		getDb: async () => ({ marker: "db" }),
		getContent: reader.getContent,
	});
	const missingGroup = await missingInputPlugin.hooks["content:beforePublish"].handler(
		realShapedCaseEvent(validCase(), { translationGroup: undefined }),
		hookContext(),
	);
	assert.equal(missingGroup?.cancel, true);
});

test("Project snapshots overlay the current draft revision rather than stale content columns", async () => {
	const staleProject = projectSnapshot("project-1", {
		data: validProjectData({
			public_reuse_status: "prohibited",
			evidence_refs: [],
			authorization_scope: "internal_only",
		}),
	});
	const currentDraft = {
		id: "revision-project-current",
		collection: "projects",
		entryId: "project-1",
		data: validProjectData({
			authorization_scope: "public web en es",
			evidence_refs: ["CURRENT-DRAFT-EVIDENCE"],
		}),
	};
	const reader = createContentReader({
		projects: [staleProject],
		projectDrafts: { "project-1": currentDraft },
	});
	const resolver = createHostProjectCaseRelationResolver({
		getDb: async () => ({ marker: "db" }),
		getContent: reader.getContent,
		getRevision: reader.getRevision,
	});

	const result = await resolver.resolve(CASE_INPUT);
	assert.equal(result.status, "linked");
	assert.equal(result.project.data.public_reuse_status, "public_approved");
	assert.equal(result.project.data.authorization_scope, "public web en es");
	assert.equal(result.project.data.evidence_refs[0], "CURRENT-DRAFT-EVIDENCE");
	assert.equal(
		reader.calls.some(
			(call) =>
				call.collection === "revisions" &&
				call.revisionId === "revision-project-current",
		),
		true,
	);

	const plugin = createAdvertisingGovernanceHostPlugin({
		getDb: async () => ({ marker: "db" }),
		getContent: reader.getContent,
		getRevision: reader.getRevision,
	});
	const decision = await plugin.hooks["content:beforePublish"].handler(
		realShapedCaseEvent(),
		hookContext(),
	);
	assert.equal(decision, undefined);
});

test("missing, mismatched or unreadable Project draft revisions fail closed", async () => {
	const variants = [
		{
			label: "missing revision",
			project: projectSnapshot("project-1", {
				draftRevisionId: "revision-missing",
			}),
			projectDrafts: {},
		},
		{
			label: "mismatched entry",
			project: projectSnapshot("project-1"),
			projectDrafts: {
				"project-1": {
					id: "revision-wrong-entry",
					collection: "projects",
					entryId: "project-2",
					data: validProjectData(),
				},
			},
		},
		{
			label: "mismatched collection",
			project: projectSnapshot("project-1"),
			projectDrafts: {
				"project-1": {
					id: "revision-wrong-collection",
					collection: "cases",
					entryId: "project-1",
					data: validProjectData(),
				},
			},
		},
	];

	for (const variant of variants) {
		const reader = createContentReader({
			projects: [variant.project],
			projectDrafts: variant.projectDrafts,
		});
		const resolver = createHostProjectCaseRelationResolver({
			getDb: async () => ({ marker: "db" }),
			getContent: reader.getContent,
			getRevision: reader.getRevision,
		});
		const result = await resolver.resolve(CASE_INPUT);
		assert.equal(result.status, "error", variant.label);
	}
});
