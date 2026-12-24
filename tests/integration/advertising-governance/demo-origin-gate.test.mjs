import assert from "node:assert/strict";
import test from "node:test";

import { ContentSaveRejectedError } from "emdash";
import {
	createAdvertisingGovernanceHostPlugin,
	createPlugin as createHostPlugin,
} from "../../../src/integrations/advertising-governance/plugin-entry.ts";
import {
	MAX_PUBLISH_REJECTION_REASON_LENGTH,
	createPlugin as createGovernancePlugin,
	evaluateDemoClaimSaveGuard,
	evaluateDemoOriginPublishGate,
	isUnpublishableDraftOrigin,
	toSaveRejectionMessage,
} from "../../../src/plugins/advertising-governance/index.ts";

const POLICY_NOW = new Date("2026-12-18T10:00:00.000Z");
const GOVERNED = ["products", "knowledge", "cases", "solutions", "services"];

function clone(value) {
	return structuredClone(value);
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

function validProductData(overrides = {}) {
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

function policyEvent(collection, data, options = {}) {
	const timestamp = "2026-12-18T09:55:00.000Z";
	return {
		content: {
			id: "entry-1",
			type: collection,
			authorId: "editor-1",
			status: "draft",
			slug: "example-entry",
			locale: options.locale ?? "en",
			translationGroup: `${collection}-group-1`,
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
		actor: { id: "editor-1", role: 40, source: "api" },
		...(options.scheduledAt ? { scheduledAt: options.scheduledAt } : {}),
	};
}

function saveEvent({ collection = "products", isNew = false, id = "entry-1", content }) {
	return {
		collection,
		isNew,
		...(isNew ? {} : { id }),
		content,
		locale: "zh-cn",
		editedBy: ["editor-1"],
	};
}

function hookContext(existingEntries = {}) {
	return {
		content: {
			async get(collection, id) {
				const key = `${collection}:${id}`;
				const entry = existingEntries[key];
				if (entry instanceof Error) throw entry;
				return entry ?? null;
			},
		},
	};
}

function hostPluginWithSaveGuard() {
	return createGovernancePlugin({
		now: () => POLICY_NOW,
		projectAccessRepository: {
			async getGrant() {
				return null;
			},
			async getPrivateEvidence() {
				return null;
			},
			async appendAudit() {},
		},
	});
}

test("bare plugin keeps its historical hook surface while host-wired plugin registers the narrow save guard", () => {
	const bare = createGovernancePlugin({ now: () => POLICY_NOW });
	assert.equal(bare.hooks["content:beforeSave"], undefined);
	assert.equal(bare.hooks["content:afterSave"], undefined);
	assert.equal(bare.capabilities.includes("content:write"), false);
	assert.equal(typeof bare.hooks["content:beforePublish"]?.handler, "function");
	assert.equal(typeof bare.hooks["content:beforeSchedule"]?.handler, "function");

	for (const wired of [hostPluginWithSaveGuard(), createAdvertisingGovernanceHostPlugin(), createHostPlugin()]) {
		assert.equal(typeof wired.hooks["content:beforeSave"]?.handler, "function");
		assert.ok(wired.capabilities.includes("content:write"));
		assert.ok(wired.capabilities.includes("hooks.content-policy:register"));
		assert.ok(wired.capabilities.includes("content:read"));
		assert.equal(typeof wired.hooks["content:beforePublish"]?.handler, "function");
		assert.equal(typeof wired.hooks["content:beforeSchedule"]?.handler, "function");
	}
});

test("beforePublish and beforeSchedule unconditionally reject demo_draft and ai_assisted_draft even with human review and evidence", async () => {
	const plugin = createGovernancePlugin({ now: () => POLICY_NOW });
	const publish = plugin.hooks["content:beforePublish"].handler;
	const schedule = plugin.hooks["content:beforeSchedule"].handler;
	const ctx = hookContext();

	for (const origin of ["demo_draft", "ai_assisted_draft"]) {
		for (const collection of GOVERNED) {
			const data = validProductData({
				content_origin: origin,
				public_claim_status: "public_approved",
				authorization_scope: "public web en es human_review_approved",
				evidence_refs: ["evidence:verified:1", "review:approved:1"],
			});
			const event = policyEvent(collection, data, { locale: "en" });
			const decision = await publish(event, ctx);
			assert.equal(decision?.cancel, true, `${collection}/${origin} publish must cancel`);
			assert.match(decision.reason, /common\.demo_origin/);
			assert.match(decision.reason, new RegExp(origin));
			assert.match(decision.reason, /never be published or scheduled/);

			const scheduled = await schedule(
				{
					...event,
					scheduledAt: "2027-01-01T00:00:00.000Z",
				},
				ctx,
			);
			assert.equal(scheduled?.cancel, true, `${collection}/${origin} schedule must cancel`);
			assert.match(scheduled.reason, /common\.demo_origin/);
			assert.match(scheduled.reason, new RegExp(origin));
		}
	}
});

test("template_draft and enterprise_authored keep existing publish/schedule behavior", async () => {
	const plugin = createGovernancePlugin({ now: () => POLICY_NOW });
	const publish = plugin.hooks["content:beforePublish"].handler;
	const schedule = plugin.hooks["content:beforeSchedule"].handler;
	const ctx = hookContext();

	for (const origin of ["enterprise_authored", "template_draft"]) {
		const data = validProductData({
			content_origin: origin,
			authorization_scope: "public web en es human_review_approved",
		});
		const event = policyEvent("products", data, { locale: "en" });
		assert.equal(await publish(event, ctx), undefined, `${origin} publish should pass existing rules`);
		assert.equal(
			await schedule({ ...event, scheduledAt: "2027-01-01T00:00:00.000Z" }, ctx),
			undefined,
			`${origin} schedule should pass existing rules`,
		);
	}

	// template_draft without human review still follows the old review requirement.
	const templateWithoutReview = validProductData({
		content_origin: "template_draft",
		authorization_scope: "public web en",
	});
	const denied = await publish(policyEvent("products", templateWithoutReview, { locale: "en" }), ctx);
	assert.equal(denied?.cancel, true);
	assert.match(denied.reason, /common\.origin/);
	assert.equal(/common\.demo_origin/.test(denied.reason), false);

	// enterprise_authored normal publish still works.
	const enterprise = validProductData();
	assert.equal(await publish(policyEvent("products", enterprise, { locale: "en" }), ctx), undefined);
});

test("origin gate helper only blocks demo/ai governed drafts", () => {
	assert.equal(isUnpublishableDraftOrigin("demo_draft"), true);
	assert.equal(isUnpublishableDraftOrigin("ai_assisted_draft"), true);
	assert.equal(isUnpublishableDraftOrigin("template_draft"), false);
	assert.equal(isUnpublishableDraftOrigin("enterprise_authored"), false);
	assert.equal(isUnpublishableDraftOrigin(undefined), false);
	for (const collection of GOVERNED) {
		for (const origin of ["demo_draft", "ai_assisted_draft"]) {
			const issues = evaluateDemoOriginPublishGate(collection, { content_origin: origin });
			assert.equal(issues.length, 1);
			assert.equal(issues[0].ruleId, "common.demo_origin");
		}
		for (const origin of ["enterprise_authored", "template_draft", "unknown", undefined]) {
			assert.deepEqual(evaluateDemoOriginPublishGate(collection, { content_origin: origin }), []);
		}
	}
	assert.deepEqual(evaluateDemoOriginPublishGate("projects", { content_origin: "demo_draft" }), []);
	assert.deepEqual(evaluateDemoOriginPublishGate("posts", { content_origin: "demo_draft" }), []);
	assert.deepEqual(evaluateDemoOriginPublishGate("products", null), []);
});

test("beforeSave rejects public_approved only when the effective origin is demo_draft or ai_assisted_draft", async () => {
	const plugin = hostPluginWithSaveGuard();
	const beforeSave = plugin.hooks["content:beforeSave"].handler;

	for (const origin of ["demo_draft", "ai_assisted_draft"]) {
		// Create path.
		await assert.rejects(
			() =>
				beforeSave(
					saveEvent({
						isNew: true,
						content: {
							title: "Demo product SECRET_TITLE_VALUE",
							public_claim_status: "public_approved",
							content_origin: origin,
							SECRET_FIELD: "SECRET_EXTRA_VALUE",
						},
					}),
					hookContext(),
				),
			(error) => {
				assert.ok(error instanceof ContentSaveRejectedError);
				assert.match(error.message, /^Save rejected\./);
				assert.match(error.message, /public_claim_status/);
				assert.match(error.message, /content_origin/);
				assert.match(error.message, new RegExp(origin));
				assert.equal(error.message.includes("SECRET_TITLE_VALUE"), false);
				assert.equal(error.message.includes("SECRET_EXTRA_VALUE"), false);
				assert.ok(error.message.length <= MAX_PUBLISH_REJECTION_REASON_LENGTH);
				return true;
			},
		);

		// Update path where existing entry already carries the demo/ai origin and
		// the incoming partial update only flips public_claim_status.
		const existingEntry = {
			id: "entry-1",
			status: "draft",
			data: {
				title: "Existing demo title",
				content_origin: origin,
				public_claim_status: "pending_verification",
				authorization_scope: "internal_import:content-pack-v1:abc",
				evidence_refs: [],
			},
		};
		await assert.rejects(
			() =>
				beforeSave(
					saveEvent({
						isNew: false,
						content: { public_claim_status: "public_approved", title: "Updated" },
					}),
					hookContext({ "products:entry-1": existingEntry }),
				),
			(error) => {
				assert.ok(error instanceof ContentSaveRejectedError);
				assert.match(error.message, /common\.demo_claim_save/);
				assert.match(error.message, /public_claim_status/);
				assert.match(error.message, /content_origin/);
				assert.match(error.message, new RegExp(origin));
				return true;
			},
		);

		// Changing content_origin to a demo/ai origin while public_approved is
		// already present is also rejected.
		const enterpriseExisting = {
			id: "entry-1",
			status: "draft",
			data: {
				title: "Enterprise",
				content_origin: "enterprise_authored",
				public_claim_status: "public_approved",
			},
		};
		await assert.rejects(
			() =>
				beforeSave(
					saveEvent({
						isNew: false,
						content: { content_origin: origin },
					}),
					hookContext({ "products:entry-1": enterpriseExisting }),
				),
			(error) => {
				assert.ok(error instanceof ContentSaveRejectedError);
				assert.match(error.message, /content_origin/);
				return true;
			},
		);
	}
});

test("beforeSave keeps other draft field saves and enterprise/template claims working", async () => {
	const plugin = hostPluginWithSaveGuard();
	const beforeSave = plugin.hooks["content:beforeSave"].handler;
	const demoExisting = {
		id: "entry-1",
		status: "draft",
		data: {
			title: "Demo title",
			content_origin: "demo_draft",
			public_claim_status: "pending_verification",
			authorization_scope: "internal_import:content-pack-v1:abc",
			evidence_refs: [],
		},
	};
	const enterpriseExisting = {
		id: "entry-1",
		status: "draft",
		data: {
			title: "Enterprise title",
			content_origin: "enterprise_authored",
			public_claim_status: "pending_verification",
			evidence_refs: [],
		},
	};

	// Ordinary draft edits remain saveable.
	assert.equal(
		await beforeSave(
			saveEvent({ isNew: true, content: { title: "New demo draft", public_claim_status: "pending_verification", content_origin: "demo_draft" } }),
			hookContext(),
		),
		undefined,
	);
	assert.equal(
		await beforeSave(
			saveEvent({ isNew: true, content: { title: "New demo draft without claim" , content_origin: "ai_assisted_draft" } }),
			hookContext(),
		),
		undefined,
	);
	assert.equal(
		await beforeSave(
			saveEvent({ isNew: false, content: { title: "Edited demo title", excerpt: "Edited excerpt" } }),
			hookContext({ "products:entry-1": demoExisting }),
		),
		undefined,
	);
	assert.equal(
		await beforeSave(
			saveEvent({ isNew: false, content: { public_claim_status: "pending_verification" } }),
			hookContext({ "products:entry-1": demoExisting }),
		),
		undefined,
	);

	// Enterprise and template origins are not part of the narrow demo/AI guard.
	for (const origin of ["enterprise_authored", "template_draft"]) {
		assert.equal(
			await beforeSave(
				saveEvent({ isNew: true, content: { public_claim_status: "public_approved", content_origin: origin } }),
				hookContext(),
			),
			undefined,
			`${origin} create with public_approved stays allowed`,
		);
		assert.equal(
			await beforeSave(
				saveEvent({ isNew: false, content: { public_claim_status: "public_approved", title: "Promoted" } }),
				hookContext({ "products:entry-1": { ...enterpriseExisting, data: { ...enterpriseExisting.data, content_origin: origin } } }),
			),
			undefined,
			`${origin} update with public_approved stays allowed`,
		);
	}
	assert.equal(
		await beforeSave(
			saveEvent({ isNew: false, content: { public_claim_status: "public_approved" } }),
			hookContext({ "products:entry-1": enterpriseExisting }),
		),
		undefined,
	);
});

test("beforeSave fails closed when an update cannot verify existing content_origin", async () => {
	const plugin = hostPluginWithSaveGuard();
	const beforeSave = plugin.hooks["content:beforeSave"].handler;

	for (const ctx of [
		hookContext({ "products:entry-1": new Error("read failed") }),
		hookContext({}),
		{},
		{ content: { async get() { return null; } } },
	]) {
		await assert.rejects(
			() =>
				beforeSave(
					saveEvent({ isNew: false, content: { public_claim_status: "public_approved" } }),
					ctx,
				),
			(error) => {
				assert.ok(error instanceof ContentSaveRejectedError);
				assert.match(error.message, /public_claim_status/);
				assert.match(error.message, /content_origin/);
				return true;
			},
		);
		// Ordinary draft edits still pass even when the read port is unavailable.
		assert.equal(
			await beforeSave(
				saveEvent({ isNew: false, content: { title: "Draft edit only" } }),
				ctx,
			),
			undefined,
		);
		// An explicit non-demo origin on the incoming payload resolves the guard.
		assert.equal(
			await beforeSave(
				saveEvent({
					isNew: false,
					content: { public_claim_status: "public_approved", content_origin: "enterprise_authored" },
				}),
				ctx,
			),
			undefined,
		);
	}
});

test("save guard helper handles merge semantics, collection scope and bounded reasons", () => {
	assert.equal(evaluateDemoClaimSaveGuard({
		collection: "products",
		incomingData: { public_claim_status: "public_approved" },
		existingData: { content_origin: "demo_draft", public_claim_status: "pending_verification" },
	}).length, 1);
	assert.equal(evaluateDemoClaimSaveGuard({
		collection: "knowledge",
		incomingData: { public_claim_status: "public_approved", content_origin: "ai_assisted_draft" },
	}).length, 1);
	assert.deepEqual(evaluateDemoClaimSaveGuard({
		collection: "products",
		incomingData: { public_claim_status: "public_approved" },
		existingData: { content_origin: "enterprise_authored" },
	}), []);
	assert.deepEqual(evaluateDemoClaimSaveGuard({
		collection: "products",
		incomingData: { public_claim_status: "public_approved", content_origin: "template_draft" },
	}), []);
	assert.deepEqual(evaluateDemoClaimSaveGuard({
		collection: "products",
		incomingData: { public_claim_status: "pending_verification" },
		existingData: { content_origin: "demo_draft" },
	}), []);
	assert.deepEqual(evaluateDemoClaimSaveGuard({
		collection: "projects",
		incomingData: { public_claim_status: "public_approved", content_origin: "demo_draft" },
	}), []);
	assert.deepEqual(evaluateDemoClaimSaveGuard({
		collection: "products",
		incomingData: { public_claim_status: "public_approved", content_origin: "enterprise_authored" },
		existingResolved: false,
	}), []);

	const issue = evaluateDemoClaimSaveGuard({
		collection: "products",
		incomingData: { public_claim_status: "public_approved", content_origin: "demo_draft" },
	})[0];
	const message = toSaveRejectionMessage([
		issue,
		{ ruleId: "common.extra", message: "bad\u0000control\ncharacters" },
	]);
	assert.match(message, /^Save rejected\./);
	assert.ok(message.length <= MAX_PUBLISH_REJECTION_REASON_LENGTH);
	assert.equal(/[\u0000-\u001f\u007f]/.test(message), false);
	assert.equal(toSaveRejectionMessage([]), "");

	// A long unfriendly payload still produces a bounded reason.
	const longMessage = toSaveRejectionMessage([
		{ ruleId: "common.demo_claim_save", message: "x".repeat(900) },
	]);
	assert.ok(longMessage.length <= MAX_PUBLISH_REJECTION_REASON_LENGTH);
});
