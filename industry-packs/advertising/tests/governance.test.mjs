import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { PACK_DIR, pack, readPackJson } from "./helpers.mjs";

test("publish policy declares publish/schedule/unpublish checks with drafts saveable", () => {
	const policy = readPackJson("governance/publish-policy.json");
	assert.equal(policy.saveTime.draftIncompleteAllowed, true);
	assert.ok(policy.hooks.beforePublish.includes("validate"));
	assert.ok(policy.hooks.beforeSchedule.includes("same validation"));
	assert.ok(policy.hooks.beforeUnpublish.length > 0);
	const commonIds = policy.commonRules.map((rule) => rule.id);
	for (const required of [
		"common.public_claim_status",
		"common.evidence",
		"common.authorization",
		"common.origin",
		"common.module",
		"common.relation_targets",
		"common.project_exclusion",
	]) {
		assert.ok(commonIds.includes(required), `missing ${required}`);
	}
	assert.ok(policy.commonRules.find((rule) => rule.id === "common.project_exclusion").rule.includes("never publish"));
	assert.ok(policy.commonRules.find((rule) => rule.id === "common.relation_targets").rule.includes("published"));
	for (const slug of ["products", "cases", "solutions", "services", "knowledge"]) {
		assert.ok(Array.isArray(policy.collectionRules[slug]), `collection rules for ${slug}`);
	}
	const productsRules = policy.collectionRules.products.map((rule) => rule.id);
	assert.ok(productsRules.includes("products.main_images"));
	assert.ok(productsRules.includes("products.detail_images"));
	assert.ok(productsRules.includes("products.groups_separate"));
});

test("product content-type schema avoids save-time required/minItems on image groups while declaring limits", () => {
	const products = readPackJson("content-types/products.json");
	const main = products.collection.fields.find((item) => item.slug === "main_images");
	const detail = products.collection.fields.find((item) => item.slug === "detail_images");
	assert.equal(main.validation.maxItems, 4);
	assert.equal(detail.validation.maxItems, 10);
	assert.equal(main.required, undefined);
	assert.equal(detail.required, undefined);
	assert.equal(main.validation.minItems, undefined);
	assert.equal(detail.validation.minItems, undefined);
	const policyText = JSON.stringify(products.publishPolicy);
	assert.ok(policyText.includes("beforePublish") || policyText.includes("content:beforePublish"));
	assert.ok(policyText.includes("main_images"));
	assert.ok(policyText.includes("detail_images"));
});

test("AI/DEMO/template policy restricts generated content to drafts and never publishes facts", () => {
	const policy = readPackJson("governance/ai-demo-policy.json");
	const ruleIds = policy.rules.map((rule) => rule.id);
	for (const id of ["origin.required", "origin.draftOnly", "origin.publishReview", "demo.notFact", "ai.highRiskFacts", "ai.translation"]) {
		assert.ok(ruleIds.includes(id), `missing policy rule ${id}`);
	}
	assert.equal(policy.templateInput.targetStatus, "draft");
	assert.equal(policy.templateInput.productionImportByDefault, false);

	const template = readPackJson("templates/enterprise-drafts.json");
	assert.equal(template.targetStatus, "draft");
	assert.equal(template.contentOrigin, "template_draft");
	assert.equal(template.productionImportByDefault, false);
	assert.equal(template.requiresExplicitImport, true);
	assert.equal(template.templates.length, 6);
	for (const item of template.templates) {
		assert.equal(item.kind === "draft-scaffold" || item.kind === "internal-draft-scaffold", true, `${item.id} must be draft-only`);
		if (item.draft.content_origin) assert.equal(item.draft.content_origin, "template_draft");
		if (item.draft.public_claim_status) assert.equal(item.draft.public_claim_status, "pending_verification");
		if (Object.hasOwn(item.draft, "status")) assert.equal(item.draft.status, "draft");
		const serialized = JSON.stringify(item.draft);
		assert.equal(serialized.includes("public_approved"), false, `${item.id} must not pre-approve claims`);
		assert.equal(serialized.includes("published"), false, `${item.id} must not publish content`);
	}
	const html = readFileSync(resolve(PACK_DIR, "templates/enterprise-drafts.json"), "utf8");
	assert.ok(html.includes("TODO_VERIFY_BY_ENTERPRISE"));
});

test("case source policy encodes linked Project OR approved independent source with evidence and authorization", () => {
	const policy = readPackJson("governance/case-source-policy.json");
	const linked = policy.sourceModes.linked_project;
	const independent = policy.sourceModes.approved_independent_source;
	assert.equal(linked.requiredRelation, "project_cases");
	assert.equal(linked.side, "child");
	assert.ok(linked.projectConditions.some((item) => item.includes("public_reuse_status == 'public_approved'")));
	assert.ok(linked.projectConditions.some((item) => item.includes("expires_at")));
	assert.ok(linked.publicRule.includes("永不进入公开响应"));
	assert.equal(independent.requiredFlags.independent_source_approved, true);
	assert.ok(independent.requiredFlags.independent_source_policy_ref.includes("non-empty"));
	assert.ok(independent.requiredFlags.independent_source_evidence_refs.includes("non-empty"));
	const checkIds = policy.publishChecks.rules.map((rule) => rule.id);
	for (const id of [
		"case.source_present",
		"case.client_or_project_name_authorization",
		"case.image_authorization",
		"case.redaction",
		"case.fact_accuracy",
		"case.review",
	]) {
		assert.ok(checkIds.includes(id), `missing ${id}`);
	}
	assert.equal(policy.publishChecks.hook, "content:beforePublish");
	assert.ok(policy.demotionTriggers.length >= 3);
	assert.ok(policy.publicRendering.neverExpose.includes("project"));
});

test("projects access governance requires server-side permission, private storage, audit and rejects hidden/preview as permission", () => {
	const policy = readPackJson("governance/projects-access.json");
	assert.equal(policy.routable, false);
	assert.equal(policy.hiddenIsNotPermission.statement.includes("/content/:collection"), true);
	assert.equal(policy.serverSidePermission.required, true);
	assert.equal(policy.serverSidePermission.enforceByDefault ?? policy.serverSidePermission.denyByDefault, true);
	assert.ok(policy.serverSidePermission.model.anonymous.includes("无任何读取权限"));
	assert.equal(policy.privateEvidenceStorage.required, true);
	assert.equal(policy.privateEvidenceStorage.mustNotUse.length >= 3, true);
	assert.equal(policy.audit.required, true);
	assert.equal(policy.audit.appendOnly, true);
	assert.ok(policy.audit.events.length >= 6);
	const extra = policy.serverSidePermission.fieldLevelControls.extraRestrictedFields;
	assert.equal(new Set(extra).size, extra.length, "restricted field list must not contain duplicates");
	for (const restrictedField of ["client_contact", "site_address", "contract_refs", "authorization_refs", "evidence_refs"]) {
		assert.ok(extra.includes(restrictedField));
	}
	assert.equal(policy.preview.tokenSufficient, false);
	assert.equal(policy.editorialBoundary.projectIsNotPublicCase, true);
});

test("taxonomy governance defines shared tag dedupe and synonym handling", () => {
	const policy = readPackJson("governance/taxonomy-governance.json");
	assert.deepEqual(policy.hierarchy.product_category, { hierarchical: true, maxDepth: 2 });
	assert.deepEqual(policy.hierarchy.case_category, { hierarchical: true, maxDepth: 2 });
	assert.deepEqual(policy.hierarchy.solution_category, { hierarchical: true, maxDepth: 2 });
	assert.equal(policy.hierarchy.knowledge_category.hierarchical, true);
	assert.equal(policy.hierarchy.knowledge_category.firstPhaseTopLevelCount, 7);
	assert.equal(policy.hierarchy.service_category.hierarchical, false);
	assert.equal(policy.hierarchy.service_category.optional, true);
	assert.equal(policy.hierarchy.tag.hierarchical, false);
	assert.equal(policy.tagRules.deduplicateCaseInsensitive, true);
	assert.equal(policy.tagRules.notAProductParameter, true);
	assert.equal(policy.aggregationPages.tagPagesNoindex, true);
	assert.ok(policy.tagRules.controlSynonymMechanism.includes("dictionaries/tag-synonyms.json"));

	const synonyms = readPackJson("dictionaries/tag-synonyms.json");
	const tagTerms = readPackJson("taxonomies/tag.json").seed.terms.map((item) => item.slug).sort();
	assert.deepEqual(synonyms.canonicalTags.map((item) => item.slug).sort(), tagTerms);
	for (const tag of synonyms.canonicalTags) {
		assert.ok(Array.isArray(tag.synonyms) && tag.synonyms.length > 0);
	}
});

test("unique constraints are enforced outside EmDash unique:true; migrations are declared not executed", () => {
	const unique = readPackJson("governance/unique-constraints.json");
	for (const constraint of unique.constraints) {
		assert.equal(Object.hasOwn(constraint, "emDashUnique"), true);
	}
	const modelNo = unique.constraints.find((item) => item.id === "products.model_no");
	assert.equal(modelNo.emDashUnique, false);
	const projectNo = unique.constraints.find((item) => item.id === "projects.project_no");
	assert.equal(projectNo.emDashUnique, false);
	assert.ok(unique.nonGuarantees.some((item) => item.includes("unique:true")));
	assert.ok(unique.nonGuarantees.some((item) => item.includes("multiSelect")));

	const plan = readPackJson("migrations/plan.json");
	assert.equal(plan.executionStatus, "declared-not-executed");
	assert.equal(plan.executedByBE01, false);
	assert.ok(plan.migrations.length >= 2);
	for (const migration of plan.migrations) {
		assert.equal(migration.status === "not-executed" || migration.status === "applied-in-code-not-deployed", true);
		assert.equal(typeof migration.rollback, "string");
		assert.ok(migration.rollback.length > 0);
		assert.equal(migration.approvalRequired, true);
	}
	assert.equal(pack.governance.publishPolicy, "governance/publish-policy.json");
	assert.equal(pack.governance.projectsAccess, "governance/projects-access.json");
});
