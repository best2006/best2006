import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
	AI_LABEL,
	ALLOWED_TAG_SLUGS,
	CASES,
	COLLECTION_ORDER,
	EXPECTED_COUNTS,
	EXIT_CODES,
	KNOWLEDGE,
	OWNERSHIP_SCOPE_PREFIX,
	PARAMETER_NOTES,
	PRODUCTS,
	REFERENCE_FIELD_TARGET,
	RESERVED_LOCAL_PORTS,
	SERVICES,
	SOLUTIONS,
	assertLocalIsolatedUrl,
	buildDataset,
	createEmDashAdapter,
	diffDraftData,
	executeImport,
	isReservedLocalPort,
	markdownFragmentToPortableText,
	planMedia,
	runCli,
	selectDrafts,
	validateDataset,
	validateDraftEntry,
	validateDraftPayload,
} from "../../scripts/content-import/index.mjs";
import {
	assertSameOriginRequestUrl,
	resolveQaEvidencePaths,
	safeFetchSameOrigin,
	tamperPreviewToken,
} from "../../scripts/content-import/qa-signed-preview.mjs";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(TEST_DIR, "../..");
const SOURCE_ROOT = path.resolve(PROJECT_ROOT, "../../06-内容");

const dataset = buildDataset(SOURCE_ROOT);

function clone(value) {
	return JSON.parse(JSON.stringify(value));
}

function findDraft(collection, slug) {
	const draft = dataset.drafts[collection].find((item) => item.slug === slug);
	assert.ok(draft, `missing draft ${collection}/${slug}`);
	return draft;
}

function collectStrings(value, out = []) {
	if (typeof value === "string") out.push(value);
	else if (Array.isArray(value)) for (const item of value) collectStrings(item, out);
	else if (value && typeof value === "object") for (const item of Object.values(value)) collectStrings(item, out);
	return out;
}

function bodyText(draft) {
	const parts = [];
	for (const block of draft.data.body ?? []) {
		if (Array.isArray(block.children)) {
			parts.push(block.children.map((child) => child.text ?? "").join(""));
		}
	}
	return parts.join("\n");
}

function makeTempDir(t) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "content-import-test-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	return dir;
}

function makeCapturedIo() {
	const out = [];
	const err = [];
	return {
		out,
		err,
		stdout: (text) => out.push(text),
		stderr: (text) => err.push(text),
		text: () => out.join("") + err.join(""),
	};
}

function createFakeAdapter(seedItems = [], seedMedia = []) {
	const collections = Object.fromEntries(COLLECTION_ORDER.map((collection) => [collection, []]));
	for (const entry of seedItems) {
		collections[entry.collection].push(clone(entry));
	}
	const media = seedMedia.map(clone);
	const writes = [];
	const reads = [];
	let idCounter = 0;
	let revCounter = 0;

	const nextId = (prefix) => {
		idCounter += 1;
		return `${prefix}_${String(idCounter).padStart(4, "0")}`;
	};
	const nextRev = () => {
		revCounter += 1;
		return `rev-${revCounter}`;
	};
	const findItem = (collection, id) => {
		const item = collections[collection].find((candidate) => candidate.id === id || candidate.slug === id);
		if (!item) throw new Error(`NOT_FOUND: ${collection}/${id}`);
		return item;
	};

	const adapter = {
		writes,
		reads,
		collections,
		media,
		async listCollection(collection, options) {
			reads.push({ op: "listCollection", collection, options });
			return collections[collection].map(clone);
		},
		async getEntry(collection, id) {
			reads.push({ op: "getEntry", collection, id });
			const item = findItem(collection, id);
			return { item: clone(item), rev: item._rev };
		},
		async getEntryTaxonomies(collection, id, taxonomy) {
			reads.push({ op: "getEntryTaxonomies", collection, id, taxonomy });
			const item = findItem(collection, id);
			return [...(item.taxonomies?.[taxonomy] ?? [])];
		},
		async listMedia() {
			reads.push({ op: "listMedia" });
			return media.map(clone);
		},
		async uploadMedia(mediaRecord, bytes) {
			writes.push({ op: "uploadMedia", key: mediaRecord.key });
			const id = nextId("media");
			const item = {
				id,
				filename: mediaRecord.filename,
				contentHash: mediaRecord.contentHash,
				alt: mediaRecord.alt,
				caption: mediaRecord.caption,
				url: `/_emdash/api/media/file/${id}/${mediaRecord.filename}`,
				width: 1024,
				height: 768,
				mimeType: mediaRecord.mimeType,
				bytes: bytes.length,
			};
			media.push(item);
			return clone(item);
		},
		async createDraft(input) {
			writes.push({ op: "createDraft", collection: input.collection, slug: input.slug });
			const id = nextId(input.collection.slice(0, 3));
			const rev = nextRev();
			const item = {
				id,
				slug: input.slug,
				locale: input.locale,
				status: "draft",
				data: clone(input.data),
				taxonomies: clone(input.taxonomies ?? {}),
				references: {},
				_rev: rev,
				liveRevisionId: null,
				publishedAt: null,
				scheduledAt: null,
				deletedAt: null,
			};
			collections[input.collection].push(item);
			return { id, rev };
		},
		async updateDraft(input) {
			writes.push({ op: "updateDraft", collection: input.collection, id: input.id });
			const item = findItem(input.collection, input.id);
			if (input.rev && input.rev !== item._rev) throw new Error("CONFLICT: stale rev");
			item.data = clone(input.data);
			item.slug = input.slug;
			item._rev = nextRev();
			return { rev: item._rev };
		},
		async putTaxonomies(input) {
			writes.push({ op: "putTaxonomies", collection: input.collection, id: input.id });
			const item = findItem(input.collection, input.id);
			if (input.rev && input.rev !== item._rev) throw new Error("CONFLICT: stale rev");
			for (const [name, slugs] of Object.entries(input.taxonomies)) {
				item.taxonomies[name] = [...slugs];
			}
			item._rev = nextRev();
			return { rev: item._rev };
		},
		async putReferences(input) {
			writes.push({ op: "putReferences", collection: input.collection, id: input.id });
			const item = findItem(input.collection, input.id);
			if (input.rev && input.rev !== item._rev) throw new Error("CONFLICT: stale rev");
			const references = {};
			for (const [field, ids] of Object.entries(input.references)) {
				const targetCollection = REFERENCE_FIELD_TARGET[field];
				references[field] = {
					children: ids.map((id) => {
						const target = collections[targetCollection].find((candidate) => candidate.id === id);
						if (!target) throw new Error(`REFERENCE_TARGET_NOT_FOUND: ${targetCollection}/${id}`);
						return {
							id: target.id,
							slug: target.slug,
							collection: targetCollection,
							title: target.data?.title ?? "",
							locale: target.locale,
							translationGroup: target.id,
						};
					}),
				};
			}
			item.references = references;
			item._rev = nextRev();
			return { rev: item._rev };
		},
	};
	return adapter;
}

function existingEntry(collection, slug, dataOverrides = {}, extra = {}) {
	return {
		collection,
		id: `${collection}_existing_${slug}`,
		slug,
		locale: "zh-cn",
		status: "draft",
		data: {
			content_origin: "demo_draft",
			public_claim_status: "pending_verification",
			authorization_scope: `${OWNERSHIP_SCOPE_PREFIX}seed`,
			evidence_refs: [],
			...(dataOverrides ?? {}),
		},
		taxonomies: {},
		references: {},
		_rev: "rev-existing",
		liveRevisionId: null,
		publishedAt: null,
		scheduledAt: null,
		deletedAt: null,
		...extra,
	};
}

test("full 06-内容 pack maps to frozen counts, media and read-only manifests", () => {
	assert.equal(dataset.validation, undefined);
	const validation = validateDataset(dataset);
	assert.equal(validation.ok, true, JSON.stringify(validation.errors, null, 2));
	assert.deepEqual(validation.warnings, []);
	assert.deepEqual(dataset.counts, { ...EXPECTED_COUNTS });
	assert.deepEqual(
		Object.fromEntries(COLLECTION_ORDER.map((collection) => [collection, dataset.drafts[collection].length])),
		{ products: 12, knowledge: 10, cases: 6, services: 5, solutions: 4 },
	);
	assert.equal(dataset.drafts.projects, undefined);
	assert.equal(dataset.faq.cmsEntries, 0);
	assert.equal(dataset.faq.sourceItems, 6);
	assert.equal(dataset.faq.items.length, 6);
	for (const item of dataset.faq.items) {
		assert.ok(item.question.length > 0);
		assert.ok(item.answer.length > 0);
		assert.equal(item.cmsWrite, false);
	}
	assert.equal(dataset.pageCopy.length, 7);
	for (const group of dataset.pageCopy) {
		assert.equal(group.readOnly, true);
		assert.equal(group.cmsWrite, false);
		assert.match(group.sha256, /^sha256:[0-9a-f]{64}$/);
	}
	const demoPageIds = dataset.pageCopy.filter((group) => group.demoOrPlaceholder).map((group) => group.id);
	assert.ok(demoPageIds.includes("contact"));
	assert.ok(demoPageIds.includes("search-legal"));
	assert.equal(dataset.linkSuggestions.body.length > 0, true);
	assert.equal(dataset.linkSuggestions.matrixRows, 12);
	assert.ok(dataset.linkSuggestions.body.every((link) => link.autoWritten === false));
	assert.equal(dataset.media.length, 54);
	assert.equal(dataset.media.filter((item) => item.role === "product_main").length, 12);
	assert.equal(dataset.media.filter((item) => item.role === "product_detail").length, 36);
	assert.equal(dataset.media.filter((item) => item.role === "case_cover").length, 6);
	for (const media of dataset.media) {
		assert.ok(media.alt.includes(AI_LABEL), media.key);
		assert.ok(media.caption.includes(AI_LABEL), media.key);
		assert.match(media.sha256, /^sha256:[0-9a-f]{64}$/);
		assert.match(media.contentHash, /^sha1:[0-9a-f]{40}$/);
		assert.equal(media.mimeType, "image/jpeg");
		assert.equal(/视觉参考|\.png$/i.test(media.sourcePath), false);
	}
	const second = buildDataset(SOURCE_ROOT);
	assert.deepEqual(second.counts, dataset.counts);
	assert.deepEqual(second.drafts, dataset.drafts);
	assert.deepEqual(second.media, dataset.media);
});

test("frozen product mapping writes verified categories and keeps unverified parameters empty", () => {
	const byId = new Map(dataset.drafts.products.map((draft) => [draft.sourceId, draft]));
	for (const mapping of PRODUCTS) {
		const draft = byId.get(mapping.id);
		assert.ok(draft, mapping.id);
		assert.equal(draft.slug, mapping.slug);
		assert.equal(draft.title, mapping.title);
		assert.equal(draft.data.primary_module, mapping.primaryModule);
		assert.deepEqual(draft.taxonomies.product_category, [mapping.productCategory]);
		assert.equal(draft.data.parameter_notes, PARAMETER_NOTES);
		assert.equal(draft.data.main_images.length, 1);
		assert.equal(draft.data.detail_images.length, 3);
		assert.equal(draft.data.cover.$media, `${mapping.id}:main`);
		assert.equal(draft.data.main_images[0].image.$media, `${mapping.id}:main`);
		for (const row of [...draft.data.main_images, ...draft.data.detail_images]) {
			assert.ok(row.alt.includes(AI_LABEL));
			assert.ok(row.caption.includes(AI_LABEL));
		}
		for (const forbidden of [
			"model_no",
			"material",
			"light_source_type",
			"power_watt",
			"input_voltage_v",
			"ip_rating",
			"installation_method",
			"width_min_mm",
			"width_max_mm",
			"height_min_mm",
			"height_max_mm",
			"thickness_mm",
			"customizable",
			"warranty_months",
			"finish_options",
			"certifications",
		]) {
			const value = draft.data[forbidden];
			assert.ok(value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0), `${mapping.id} ${forbidden}`);
		}
		const text = bodyText(draft);
		assert.equal(/发布前核验|图片建议与映射|关联标签|SEO 标题|Meta Description|V1\.2 图片素材说明/.test(text), false, mapping.id);
		for (const tags of Object.values(draft.taxonomies)) {
			for (const tag of tags) {
				if (draft.taxonomies.tag?.includes(tag)) assert.ok(ALLOWED_TAG_SLUGS.includes(tag));
			}
		}
	}
	assert.equal(byId.get("P04").data.primary_module, "letters");
	assert.deepEqual(byId.get("P04").taxonomies.product_category, ["letters"]);
	assert.equal(byId.get("P10").data.primary_module, "general");
	assert.deepEqual(byId.get("P10").taxonomies.product_category, ["metal_component"]);
	assert.deepEqual(byId.get("P06").taxonomies.product_category, ["metal_veneer"]);
	assert.deepEqual(byId.get("P09").taxonomies.product_category, ["metal_veneer"]);
	assert.deepEqual(byId.get("P03").taxonomies.product_category, ["metal_component"]);
	assert.deepEqual(byId.get("P11").taxonomies.product_category, ["metal_component"]);
});

test("frozen knowledge mapping keeps cover/author/sources empty and removes internal checklists", () => {
	const byId = new Map(dataset.drafts.knowledge.map((draft) => [draft.sourceId, draft]));
	for (const mapping of KNOWLEDGE) {
		const draft = byId.get(mapping.id);
		assert.ok(draft, mapping.id);
		assert.equal(draft.slug, mapping.slug);
		assert.equal(draft.data.article_type, mapping.articleType);
		assert.deepEqual(draft.taxonomies.knowledge_category, [mapping.knowledgeCategory]);
		assert.equal(draft.data.primary_module, mapping.primaryModule);
		assert.equal(draft.data.cover, undefined);
		assert.equal(draft.data.author_name, undefined);
		assert.equal(draft.data.author_role, undefined);
		assert.deepEqual(draft.data.sources, []);
		assert.ok(draft.data.excerpt.length > 0);
		assert.notEqual(draft.data.article_type, "faq_explain");
		const text = bodyText(draft);
		assert.ok(text.length > 0);
		assert.equal(/发布审核|图片与图注建议|SEO 信息|Meta Description|建议 URL Slug/.test(text), false, mapping.id);
		assert.equal(/^目录$/m.test(text), false, mapping.id);
	}
	assert.ok(bodyText(byId.get("K01")).includes("是否可以直接按参考图片加工"));
	assert.equal(byId.get("K05").data.primary_module, "letters");
	assert.equal(byId.get("K07").data.primary_module, "general");
	assert.equal(byId.get("K10").data.primary_module, "general");
	assert.equal(dataset.drafts.knowledge.some((draft) => draft.data.article_type === "faq_explain"), false);
});

test("cases remain fictional demo drafts with empty Project, false flags and no real claims", () => {
	const byId = new Map(dataset.drafts.cases.map((draft) => [draft.sourceId, draft]));
	assert.equal(dataset.drafts.cases.length, 6);
	for (const mapping of CASES) {
		const draft = byId.get(mapping.id);
		assert.ok(draft, mapping.id);
		assert.equal(draft.data.content_origin, "demo_draft");
		assert.equal(draft.data.public_claim_status, "pending_verification");
		assert.equal(draft.data.project, undefined);
		assert.equal(draft.data.independent_source_approved, false);
		assert.equal(draft.data.redaction_completed, false);
		assert.equal(draft.data.public_client_name, "");
		assert.deepEqual(draft.data.independent_source_evidence_refs, []);
		assert.deepEqual(draft.data.image_authorization_refs, []);
		assert.deepEqual(draft.data.evidence_refs, []);
		assert.equal(draft.taxonomies.case_category[0], mapping.caseCategory);
		assert.equal(draft.data.primary_module, mapping.primaryModule);
		assert.equal(draft.data.cover.$media, `${mapping.id}:cover`);
		assert.ok(draft.data.cover.alt.includes(AI_LABEL));
		assert.ok(draft.data.cover.caption.includes(AI_LABEL));
		const text = bodyText(draft);
		assert.equal(/项目概览|图片素材与图注|关联内容|发布审核|SEO 标题/.test(text), false, mapping.id);
		assert.equal(/有限公司|集团|真实客户|已完工/.test(text), false, mapping.id);
	}
	assert.equal(byId.get("C05").data.primary_module, "letters");
	assert.equal(byId.get("C01").taxonomies.case_category[0], "metal");
});

test("solutions and services copy only source copy, use safe cta values and existing hub references", () => {
	assert.equal(dataset.drafts.solutions.length, 4);
	for (const mapping of SOLUTIONS) {
		const draft = findDraft("solutions", mapping.slug);
		assert.equal(draft.data.title, mapping.title);
		assert.equal(draft.data.primary_module, mapping.primaryModule);
		assert.deepEqual(draft.taxonomies.solution_category, [mapping.solutionCategory]);
		assert.ok(draft.data.solution_definition.length > 0);
		assert.ok(draft.data.excerpt.length <= 600);
		assert.ok(draft.data.body.length > 0);
		assert.equal(/https?:\/\/|www\./i.test(bodyText(draft)), false);
		assert.ok(draft.data.cta_url === undefined || draft.data.cta_url === "" || draft.data.cta_url === "/contact/");
		for (const field of ["problem_statement", "applicable_conditions", "exclusion_conditions", "solution_components", "cta_label"]) {
			const value = draft.data[field];
			assert.ok(value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0), `${mapping.slug} ${field}`);
		}
		assert.deepEqual(Object.keys(draft.references).sort(), ["related_cases", "related_products", "related_services"]);
		const productSlugs = new Set(dataset.drafts.products.map((item) => item.slug));
		const caseSlugs = new Set(dataset.drafts.cases.map((item) => item.slug));
		const serviceSlugs = new Set(dataset.drafts.services.map((item) => item.slug));
		for (const slug of draft.references.related_products) assert.ok(productSlugs.has(slug), slug);
		for (const slug of draft.references.related_cases) assert.ok(caseSlugs.has(slug), slug);
		for (const slug of draft.references.related_services) assert.ok(serviceSlugs.has(slug), slug);
	}

	assert.equal(dataset.drafts.services.length, 5);
	const serviceCategories = new Set(SERVICES.map((item) => item.serviceCategory));
	assert.equal(serviceCategories.size, 5);
	for (const mapping of SERVICES) {
		const draft = findDraft("services", mapping.slug);
		assert.equal(draft.data.title, mapping.title);
		assert.deepEqual(draft.taxonomies.service_category, [mapping.serviceCategory]);
		assert.equal(draft.data.primary_module, "general");
		assert.equal(draft.data.process_stages.length, 5);
		assert.deepEqual(
			draft.data.process_stages.map((stage) => stage.stage_name),
			["需求沟通", "方案协同", "深化配合", "制作安装协作", "交付与维护"],
		);
		for (const stage of draft.data.process_stages) {
			assert.ok(stage.stage_name.length > 0);
			assert.ok(stage.stage_description.length > 0);
			assert.equal(stage.deliverable, undefined);
			assert.equal(stage.responsible_role, undefined);
		}
		assert.ok(draft.data.service_scope.includes("需求沟通：梳理使用场景、设计目标、现场条件和交付边界。"));
		assert.ok(draft.data.boundaries.includes("不得暗示企业具备尚未核实的设计资质"));
		for (const field of ["excerpt", "deliverables", "roles", "after_sales", "service_area", "cta_url", "cta_label"]) {
			const value = draft.data[field];
			assert.ok(value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0), `${mapping.slug} ${field}`);
		}
		assert.equal(/https?:\/\/|www\./i.test(bodyText(draft)), false);
	}
});

test("all 37 drafts are draft-only pending_verification demo/ai with empty audit fields", () => {
	const seenKeys = new Set();
	const allDrafts = COLLECTION_ORDER.flatMap((collection) => dataset.drafts[collection]);
	assert.equal(allDrafts.length, 37);
	for (const draft of allDrafts) {
		const key = `${draft.collection}:${draft.slug}:${draft.locale}`;
		assert.equal(seenKeys.has(key), false, key);
		seenKeys.add(key);
		assert.equal(draft.locale, "zh-cn");
		assert.equal(draft.status, "draft");
		assert.ok(["demo_draft", "ai_assisted_draft"].includes(draft.data.content_origin));
		assert.equal(draft.data.public_claim_status, "pending_verification");
		assert.deepEqual(draft.data.evidence_refs, []);
		for (const field of ["source_owner", "reviewer", "verified_at", "expires_at", "publishedAt", "published_at"]) {
			assert.ok(draft.data[field] === undefined || draft.data[field] === null || draft.data[field] === "", `${key} ${field}`);
		}
		assert.equal(draft.publishedAt, undefined);
		assert.ok(draft.data.authorization_scope.startsWith(OWNERSHIP_SCOPE_PREFIX));
		assert.equal(/\b(?:public|human[_-]review[_-]approved|detail[_-]images[_-]exception[_-]approved)\b/i.test(draft.data.authorization_scope), false);
		assert.ok(draft.data.title.length >= 1 && draft.data.title.length <= 200);
		assert.ok((draft.data.excerpt ?? "").length <= 600);
		assert.ok((draft.data.seo_title ?? "").length <= 120);
		assert.ok((draft.data.seo_description ?? "").length <= 320);
		assert.equal(JSON.stringify(draft.data).includes("published_at"), false);
	}
});

test("importer draft guard rejects public_approved, non-draft status, bad origin and audit violations", () => {
	const base = findDraft("products", "aluminum-baffle-ceiling");
	const makePayload = (mutate) => {
		const copy = clone(base);
		const payload = {
			collection: copy.collection,
			slug: copy.slug,
			locale: copy.locale,
			status: copy.status,
			data: copy.data,
		};
		mutate(payload);
		return payload;
	};
	const codesFor = (mutate) => validateDraftPayload(makePayload(mutate)).errors.map((error) => `${error.code}@${error.field}`);

	assert.equal(validateDraftPayload(makePayload(() => {})).ok, true);
	for (const [mutate, expected] of [
		[(p) => { p.data.public_claim_status = "public_approved"; }, "CLAIM_STATUS_NOT_ALLOWED@public_claim_status"],
		[(p) => { p.data.public_claim_status = "prohibited"; }, "CLAIM_STATUS_NOT_ALLOWED@public_claim_status"],
		[(p) => { delete p.data.public_claim_status; }, "CLAIM_STATUS_NOT_ALLOWED@public_claim_status"],
		[(p) => { p.status = "published"; }, "STATUS_NOT_DRAFT@status"],
		[(p) => { p.status = "scheduled"; }, "STATUS_NOT_DRAFT@status"],
		[(p) => { delete p.status; }, "STATUS_NOT_DRAFT@status"],
		[(p) => { p.data.content_origin = "enterprise_authored"; }, "ORIGIN_NOT_ALLOWED@content_origin"],
		[(p) => { p.data.content_origin = "template_draft"; }, "ORIGIN_NOT_ALLOWED@content_origin"],
		[(p) => { p.data.content_origin = "unknown"; }, "ORIGIN_NOT_ALLOWED@content_origin"],
		[(p) => { p.publishedAt = "2027-01-01T00:00:00.000Z"; }, "PUBLISHED_AT_FORBIDDEN@publishedAt"],
		[(p) => { p.data.published_at = "2027-01-01"; }, "PUBLISHED_AT_FORBIDDEN@data.published_at"],
		[(p) => { p.data.evidence_refs = ["evidence:1"]; }, "AUDIT_FIELD_NOT_EMPTY@evidence_refs"],
		[(p) => { p.data.source_owner = "Owner"; }, "AUDIT_FIELD_NOT_EMPTY@source_owner"],
		[(p) => { p.data.reviewer = "Reviewer"; }, "AUDIT_FIELD_NOT_EMPTY@reviewer"],
		[(p) => { p.data.verified_at = "2026-01-01T00:00:00.000Z"; }, "AUDIT_FIELD_NOT_EMPTY@verified_at"],
		[(p) => { p.data.expires_at = "2027-01-01T00:00:00.000Z"; }, "AUDIT_FIELD_NOT_EMPTY@expires_at"],
		[(p) => { p.data.authorization_scope = "public web zh-cn human_review_approved"; }, "AUTHORIZATION_SCOPE_INVALID@authorization_scope"],
		[(p) => { p.data.authorization_scope = `${OWNERSHIP_SCOPE_PREFIX}public`; }, "AUTHORIZATION_SCOPE_INVALID@authorization_scope"],
		[(p) => { p.data.material = "aluminum"; }, "UNVERIFIED_PARAMETER_PRESENT@material"],
		[(p) => { p.data.parameter_notes = "verified values"; }, "PARAMETER_NOTES_INVALID@parameter_notes"],
	]) {
		assert.ok(codesFor(mutate).includes(expected), `${expected} missing for ${JSON.stringify(mutate.toString())}`);
	}

	const caseDraft = findDraft("cases", "commercial-complex-facade-signage");
	const casePayload = () => ({
		collection: caseDraft.collection,
		slug: caseDraft.slug,
		locale: caseDraft.locale,
		status: caseDraft.status,
		data: clone(caseDraft.data),
	});
	for (const [mutate, expected] of [
		[(p) => { p.data.independent_source_approved = true; }, "CASE_FLAG_INVALID@independent_source_approved"],
		[(p) => { p.data.redaction_completed = true; }, "CASE_FLAG_INVALID@redaction_completed"],
		[(p) => { p.data.public_client_name = "Real Client"; }, "CASE_CLIENT_FORBIDDEN@public_client_name"],
		[(p) => { p.data.project = "project-1"; }, "CASE_PROJECT_FORBIDDEN@project"],
	]) {
		const payload = casePayload();
		mutate(payload);
		assert.ok(
			validateDraftPayload(payload).errors.some((error) => `${error.code}@${error.field}` === expected),
			expected,
		);
	}

	const knowledgeDraft = findDraft("knowledge", "ceiling-baffle-vs-grille");
	const knowledgePayload = {
		collection: "knowledge",
		slug: knowledgeDraft.slug,
		locale: "zh-cn",
		status: "draft",
		data: { ...clone(knowledgeDraft.data), article_type: "faq_explain" },
	};
	assert.ok(validateDraftPayload(knowledgePayload).errors.some((error) => error.code === "FAQ_CMS_ENTRY_FORBIDDEN"));

	const projectPayload = validateDraftPayload({
		collection: "projects",
		slug: "project-x",
		locale: "zh-cn",
		status: "draft",
		data: {},
	});
	assert.ok(projectPayload.errors.some((error) => error.code === "PROJECT_FORBIDDEN"));
});

test("dataset validation catches tampered drafts, AI label loss, internal body text and taxonomy drift", () => {
	const tampered = clone(dataset);
	tampered.drafts.products[0].data.public_claim_status = "public_approved";
	const validation = validateDataset(tampered);
	assert.equal(validation.ok, false);
	assert.ok(validation.errors.some((error) => error.code === "CLAIM_STATUS_NOT_ALLOWED"));
	assert.ok(validation.errors.some((error) => error.code === "FINGERPRINT_MISMATCH"));

	const noLabel = clone(findDraft("products", "aluminum-baffle-ceiling"));
	noLabel.data.main_images[0].alt = "铝方通吊顶系统 实拍图";
	const noLabelResult = validateDraftEntry(noLabel, dataset);
	assert.equal(noLabelResult.ok, false);
	assert.ok(noLabelResult.errors.some((error) => error.code === "AI_LABEL_MISSING"));

	const internalBody = clone(findDraft("products", "aluminum-baffle-ceiling"));
	internalBody.data.body.push(...markdownFragmentToPortableText(["## 发布前核验"], "tamper").blocks);
	const internalResult = validateDraftEntry(internalBody, dataset);
	assert.ok(internalResult.errors.some((error) => error.code === "INTERNAL_CHECKLIST_IN_BODY"));

	const drift = clone(findDraft("products", "aluminum-baffle-ceiling"));
	drift.taxonomies.product_category = ["letters"];
	const driftResult = validateDraftEntry(drift, dataset);
	assert.ok(driftResult.errors.some((error) => error.code === "TAXONOMY_MAPPING_MISMATCH"));

	const wrongOrigin = clone(findDraft("products", "aluminum-baffle-ceiling"));
	wrongOrigin.data.content_origin = "enterprise_authored";
	assert.ok(validateDraftEntry(wrongOrigin, dataset).errors.some((error) => error.code === "ORIGIN_NOT_ALLOWED"));

	const wrongLocale = clone(findDraft("products", "aluminum-baffle-ceiling"));
	wrongLocale.locale = "en";
	assert.ok(validateDraftEntry(wrongLocale, dataset).errors.some((error) => error.code === "LOCALE_NOT_ALLOWED"));

	const badTags = clone(findDraft("products", "aluminum-baffle-ceiling"));
	badTags.taxonomies.tag = ["铝方通", "metal_grille"];
	const tagResult = validateDraftEntry(badTags, dataset);
	assert.ok(tagResult.errors.some((error) => error.code === "TAG_INVALID"));
});

test("CLI usage guards reject missing report, non-local URLs, publish flags and unsafe report paths", async () => {
	const tempDir = makeTempDir(test);
	const reportPath = path.join(tempDir, "report.json");

	for (const argv of [
		["--apply", "--url", "http://127.0.0.1:43211"],
		["--apply", "--report", reportPath],
		["--dry-run", "--apply", "--report", reportPath, "--url", "http://127.0.0.1:43211"],
		["--publish"],
		["--public"],
		["--schedule"],
		["--dry-run", "positional"],
		["--remote", "https://example.com"],
	]) {
		const io = makeCapturedIo();
		let adapterCreated = false;
		const code = await runCli(argv, {
			stdout: io.stdout,
			stderr: io.stderr,
			env: {},
			createAdapter: () => {
				adapterCreated = true;
				return createFakeAdapter();
			},
		});
		assert.equal(code, EXIT_CODES.USAGE_ERROR, argv.join(" "));
		assert.equal(adapterCreated, false);
		assert.match(io.err.join(""), /Error \[/);
	}

	for (const badUrl of [
		"https://example.com",
		"http://192.168.1.20:4321",
		"http://127.0.0.1.evil.example:4321",
		"http://user:pass@127.0.0.1:4321",
		"http://localhost:4321/some-path",
		"ftp://127.0.0.1:4321",
	]) {
		const io = makeCapturedIo();
		let adapterCreated = false;
		const code = await runCli(
			["--dry-run", "--url", badUrl, "--report", reportPath],
			{
				stdout: io.stdout,
				stderr: io.stderr,
				env: {},
				createAdapter: () => {
					adapterCreated = true;
					return createFakeAdapter();
				},
			},
		);
		assert.equal(code, EXIT_CODES.USAGE_ERROR, badUrl);
		assert.equal(adapterCreated, false, badUrl);
		assert.match(io.err.join(""), /Error \[(?:NON_LOCAL_URL|INVALID_URL|URL_CREDENTIALS_FORBIDDEN|URL_PATH_FORBIDDEN)\]/);
	}

	const insideSource = makeCapturedIo();
	const code = await runCli(
		["--dry-run", "--source", SOURCE_ROOT, "--report", path.join(SOURCE_ROOT, "forbidden-report.json")],
		{ stdout: insideSource.stdout, stderr: insideSource.stderr, env: {} },
	);
	assert.equal(code, EXIT_CODES.USAGE_ERROR);
	assert.match(insideSource.err.join(""), /REPORT_PATH_IN_SOURCE/);
	assert.equal(fs.existsSync(path.join(SOURCE_ROOT, "forbidden-report.json")), false);

	const missingSourceIo = makeCapturedIo();
	const missingSourceReport = path.join(tempDir, "missing-source.json");
	const missingCode = await runCli(
		["--dry-run", "--source", path.join(tempDir, "does-not-exist"), "--report", missingSourceReport],
		{ stdout: missingSourceIo.stdout, stderr: missingSourceIo.stderr, env: {} },
	);
	assert.equal(missingCode, EXIT_CODES.VALIDATION_ERROR);
	assert.match(missingSourceIo.err.join(""), /SOURCE_MISSING/);
	const missingReport = JSON.parse(fs.readFileSync(missingSourceReport, "utf8"));
	assert.equal(missingReport.validation.ok, false);

	const helpIo = makeCapturedIo();
	const helpCode = await runCli(["--help"], { stdout: helpIo.stdout, stderr: helpIo.stderr, env: {} });
	assert.equal(helpCode, EXIT_CODES.OK);
	assert.match(helpIo.out.join(""), /--dry-run/);
	assert.match(helpIo.out.join(""), /never publishes/);
});

test("dry-run against an empty CMS is read-only and plans 37 creates + 54 uploads", async () => {
	const tempDir = makeTempDir(test);
	const reportPath = path.join(tempDir, "dry-run.json");
	const adapter = createFakeAdapter();
	const io = makeCapturedIo();
	const code = await runCli(
		["--dry-run", "--source", SOURCE_ROOT, "--url", "http://127.0.0.1:43211", "--report", reportPath, "--json"],
		{ adapter, stdout: io.stdout, stderr: io.stderr, env: {}, now: () => 1_800_000_000_000 },
	);
	assert.equal(code, EXIT_CODES.OK, io.err.join(""));
	assert.equal(adapter.writes.length, 0);
	assert.equal(adapter.reads.filter((read) => read.op === "listCollection").length, 5);
	assert.equal(adapter.reads.filter((read) => read.op === "listMedia").length, 1);
	assert.equal(adapter.reads.some((read) => read.op === "getEntry"), false);
	const stdoutReport = JSON.parse(io.out.join(""));
	const fileReport = JSON.parse(fs.readFileSync(reportPath, "utf8"));
	assert.deepEqual(stdoutReport.contentPlan, fileReport.contentPlan);
	assert.deepEqual(fileReport.contentPlan.counts, { create: 37, update: 0, skip: 0, conflict: 0 });
	assert.deepEqual(fileReport.mediaPlan.counts, { upload: 54, reuse: 0 });
	assert.equal(fileReport.guards.readOnlyInDryRun, true);
	assert.equal(fileReport.guards.publishScheduleFlagsSupported, false);
	assert.equal(fileReport.mappingTable.length, 37);
	assert.equal(fileReport.sourceManifest.media.length, 54);
	assert.equal(fileReport.validation.ok, true);
});

test("pilot dry-run selects the 1+1+1+1+1 slice and lists body links as suggestions only", async () => {
	const tempDir = makeTempDir(test);
	const reportPath = path.join(tempDir, "pilot-dry-run.json");
	const adapter = createFakeAdapter();
	const io = makeCapturedIo();
	const code = await runCli(
		["--dry-run", "--pilot", "--source", SOURCE_ROOT, "--url", "http://127.0.0.1:43211", "--report", reportPath, "--json"],
		{ adapter, stdout: io.stdout, stderr: io.stderr, env: {} },
	);
	assert.equal(code, EXIT_CODES.OK, io.err.join(""));
	assert.equal(adapter.writes.length, 0);
	const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
	assert.deepEqual(report.selection.counts, { products: 1, knowledge: 1, cases: 1, services: 1, solutions: 1 });
	assert.equal(report.selection.mediaCount, 5);
	assert.deepEqual(report.contentPlan.counts, { create: 5, update: 0, skip: 0, conflict: 0 });
	assert.deepEqual(report.mediaPlan.counts, { upload: 5, reuse: 0 });
	const solutionAction = report.contentPlan.actions.find((action) => action.collection === "solutions");
	assert.ok(solutionAction.warnings.some((warning) => warning.code === "REFERENCE_TARGET_NOT_IN_SELECTION"));
	assert.deepEqual(
		report.mediaPlan.actions.map((action) => action.key).sort(),
		["C01:cover", "P01:detail:1", "P01:detail:2", "P01:detail:3", "P01:main"],
	);
});

test("full apply creates 37 drafts, 54 media and solution hub references; second apply is fully idempotent", async () => {
	const tempDir = makeTempDir(test);
	const firstReportPath = path.join(tempDir, "apply-1.json");
	const secondReportPath = path.join(tempDir, "apply-2.json");
	const adapter = createFakeAdapter();
	const secretToken = "ec_pat_TEST_SECRET_TOKEN_NEVER_PRINT";

	const io1 = makeCapturedIo();
	const code1 = await runCli(
		["--apply", "--source", SOURCE_ROOT, "--url", "http://127.0.0.1:43211", "--report", firstReportPath],
		{
			adapter,
			stdout: io1.stdout,
			stderr: io1.stderr,
			env: { EMDASH_IMPORT_TOKEN: secretToken },
			now: () => 1_800_000_000_000,
		},
	);
	assert.equal(code1, EXIT_CODES.OK, io1.err.join(""));
	const report1 = JSON.parse(fs.readFileSync(firstReportPath, "utf8"));
	assert.equal(report1.applySummary.applied, true);
	assert.equal(report1.applySummary.created, 37);
	assert.equal(report1.applySummary.updated, 0);
	assert.equal(report1.applySummary.skipped, 0);
	assert.equal(report1.applySummary.conflicts, 0);
	assert.equal(report1.applySummary.mediaUploaded, 54);
	assert.equal(report1.applySummary.mediaReused, 0);
	assert.equal(report1.applySummary.referencesUpdated, 4);
	assert.equal(adapter.media.length, 54);
	for (const entry of COLLECTION_ORDER.flatMap((collection) => adapter.collections[collection])) {
		assert.equal(entry.status, "draft");
		assert.equal(entry.data.public_claim_status, "pending_verification");
		assert.ok(["demo_draft", "ai_assisted_draft"].includes(entry.data.content_origin));
		assert.equal(entry.publishedAt, null);
		assert.equal("publishedAt" in entry.data, false);
	}
	for (const solution of adapter.collections.solutions) {
		const refs = solution.references;
		assert.ok(refs.related_products?.children?.length > 0, solution.slug);
		assert.ok(refs.related_cases?.children?.length > 0, solution.slug);
		assert.ok(refs.related_services?.children?.length > 0, solution.slug);
	}
	for (const item of adapter.media) {
		assert.ok(item.alt.includes(AI_LABEL));
		assert.ok(item.caption.includes(AI_LABEL));
	}
	assert.equal(io1.text().includes(secretToken), false);
	assert.equal(fs.readFileSync(firstReportPath, "utf8").includes(secretToken), false);
	assert.equal(report1.guards.authSource, "env:EMDASH_IMPORT_TOKEN");
	assert.equal(io1.text().includes(secretToken), false);

	const writesAfterFirst = adapter.writes.length;
	const io2 = makeCapturedIo();
	const code2 = await runCli(
		["--apply", "--source", SOURCE_ROOT, "--url", "http://127.0.0.1:43211", "--report", secondReportPath],
		{ adapter, stdout: io2.stdout, stderr: io2.stderr, env: {} },
	);
	assert.equal(code2, EXIT_CODES.OK, io2.err.join(""));
	const report2 = JSON.parse(fs.readFileSync(secondReportPath, "utf8"));
	assert.equal(report2.applySummary.created, 0);
	assert.equal(report2.applySummary.updated, 0);
	assert.equal(report2.applySummary.skipped, 37);
	assert.equal(report2.applySummary.mediaUploaded, 0);
	assert.equal(report2.applySummary.mediaReused, 54);
	assert.equal(report2.applySummary.referencesUpdated, 0);
	assert.equal(report2.applySummary.errors, 0);
	assert.deepEqual(report2.contentPlan.counts, { create: 0, update: 0, skip: 37, conflict: 0 });
	assert.deepEqual(report2.mediaPlan.counts, { upload: 0, reuse: 54 });
	assert.equal(adapter.writes.length, writesAfterFirst, "second apply must not mutate CMS state");
	assert.equal(adapter.collections.products.length, 12);
	assert.equal(adapter.collections.knowledge.length, 10);
	assert.equal(adapter.collections.cases.length, 6);
	assert.equal(adapter.collections.solutions.length, 4);
	assert.equal(adapter.collections.services.length, 5);
	assert.equal(adapter.media.length, 54);
});

test("pilot apply then full apply upgrades only owned drafts and re-apply stays idempotent", async () => {
	const tempDir = makeTempDir(test);
	const adapter = createFakeAdapter();
	const pilotReport = path.join(tempDir, "pilot.json");

	const pilotIo = makeCapturedIo();
	const pilotCode = await runCli(
		["--apply", "--pilot", "--source", SOURCE_ROOT, "--url", "http://127.0.0.1:43211", "--report", pilotReport],
		{ adapter, stdout: pilotIo.stdout, stderr: pilotIo.stderr, env: {} },
	);
	assert.equal(pilotCode, EXIT_CODES.OK, pilotIo.err.join(""));
	const pilot = JSON.parse(fs.readFileSync(pilotReport, "utf8"));
	assert.equal(pilot.applySummary.created, 5);
	assert.equal(pilot.applySummary.mediaUploaded, 5);
	assert.equal(pilot.applySummary.referencesUpdated, 1);
	const solution = adapter.collections.solutions.find((item) => item.slug === "advertising-engineering");
	assert.equal(solution.references.related_cases.children.length, 1);
	assert.equal(solution.references.related_services.children.length, 1);
	assert.equal(solution.references.related_products, undefined);

	const secondPilotReport = path.join(tempDir, "pilot-2.json");
	const pilotIo2 = makeCapturedIo();
	const pilotCode2 = await runCli(
		["--apply", "--pilot", "--source", SOURCE_ROOT, "--url", "http://127.0.0.1:43211", "--report", secondPilotReport],
		{ adapter, stdout: pilotIo2.stdout, stderr: pilotIo2.stderr, env: {} },
	);
	assert.equal(pilotCode2, EXIT_CODES.OK, pilotIo2.err.join(""));
	const pilot2 = JSON.parse(fs.readFileSync(secondPilotReport, "utf8"));
	assert.equal(pilot2.applySummary.skipped, 5);
	assert.equal(pilot2.applySummary.referencesUpdated, 0);

	const fullReport = path.join(tempDir, "full.json");
	const fullIo = makeCapturedIo();
	const fullCode = await runCli(
		["--apply", "--source", SOURCE_ROOT, "--url", "http://127.0.0.1:43211", "--report", fullReport],
		{ adapter, stdout: fullIo.stdout, stderr: fullIo.stderr, env: {} },
	);
	assert.equal(fullCode, EXIT_CODES.OK, fullIo.err.join(""));
	const full = JSON.parse(fs.readFileSync(fullReport, "utf8"));
	assert.equal(full.applySummary.created, 32);
	assert.equal(full.applySummary.updated, 1);
	assert.equal(full.applySummary.skipped, 4);
	assert.equal(full.applySummary.mediaUploaded, 49);
	assert.equal(full.applySummary.mediaReused, 5);
	assert.equal(full.applySummary.referencesUpdated, 4);
	const fullSolution = adapter.collections.solutions.find((item) => item.slug === "advertising-engineering");
	assert.equal(fullSolution.references.related_products.children.length, 3);
	assert.equal(fullSolution.references.related_cases.children.length, 2);
	assert.equal(fullSolution.references.related_services.children.length, 3);

	const finalReport = path.join(tempDir, "full-2.json");
	const finalIo = makeCapturedIo();
	const finalCode = await runCli(
		["--apply", "--source", SOURCE_ROOT, "--url", "http://127.0.0.1:43211", "--report", finalReport],
		{ adapter, stdout: finalIo.stdout, stderr: finalIo.stderr, env: {} },
	);
	assert.equal(finalCode, EXIT_CODES.OK, finalIo.err.join(""));
	const final = JSON.parse(fs.readFileSync(finalReport, "utf8"));
	assert.equal(final.applySummary.skipped, 37);
	assert.equal(final.applySummary.mediaReused, 54);
	assert.equal(final.applySummary.referencesUpdated, 0);
});

test("conflicts are reported as CONFLICT_NOT_OWNED, abort apply before any write and never overwrite enterprise entries", async () => {
	const tempDir = makeTempDir(test);
	for (const conflictCase of [
		{ name: "enterprise_authored", overrides: { content_origin: "enterprise_authored", authorization_scope: "public web zh-cn" } },
		{ name: "foreign-scope-demo", overrides: { authorization_scope: "internal_import:someone-else" } },
		{ name: "public-approved", overrides: { public_claim_status: "public_approved" } },
		{ name: "evidence-filled", overrides: { evidence_refs: ["doc:1"] } },
		{ name: "extra-fields", overrides: {}, extra: { status: "published", liveRevisionId: "live-rev-1" } },
		{ name: "published-at", overrides: {}, extra: { publishedAt: "2027-01-01T00:00:00.000Z" } },
		{ name: "scheduled", overrides: {}, extra: { scheduledAt: "2027-01-01T00:00:00.000Z" } },
		{ name: "trashed", overrides: {}, extra: { deletedAt: "2027-01-01T00:00:00.000Z", status: "trashed" } },
	]) {
		const existing = existingEntry(
			"products",
			"aluminum-baffle-ceiling",
			{ ...conflictCase.overrides, title: "企业原创内容，不可覆盖" },
			conflictCase.extra,
		);
		const adapter = createFakeAdapter([existing]);
		const reportPath = path.join(tempDir, `conflict-${conflictCase.name}.json`);
		const io = makeCapturedIo();
		const code = await runCli(
			["--apply", "--pilot", "--source", SOURCE_ROOT, "--url", "http://127.0.0.1:43211", "--report", reportPath],
			{ adapter, stdout: io.stdout, stderr: io.stderr, env: {} },
		);
		assert.equal(code, EXIT_CODES.CONFLICT, conflictCase.name);
		const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
		const action = report.contentPlan.actions.find((item) => item.slug === "aluminum-baffle-ceiling");
		assert.equal(action.action, "conflict", conflictCase.name);
		assert.equal(action.conflictCode, "CONFLICT_NOT_OWNED", conflictCase.name);
		assert.equal(report.applySummary.applied, false, conflictCase.name);
		assert.equal(report.applySummary.aborted, true, conflictCase.name);
		assert.equal(report.applySummary.abortReason, "CONFLICT_NOT_OWNED", conflictCase.name);
		assert.equal(adapter.writes.length, 0, `${conflictCase.name} must not write anything`);
		assert.equal(adapter.collections.products.length, 1, conflictCase.name);
		assert.equal(adapter.media.length, 0, conflictCase.name);
		assert.equal(adapter.collections.products[0].data.title, "企业原创内容，不可覆盖", conflictCase.name);
	}

	// Dry-run also reports the conflict with a non-zero exit code and no writes.
	const adapter = createFakeAdapter([
		existingEntry("products", "aluminum-baffle-ceiling", { content_origin: "enterprise_authored", authorization_scope: "" }),
	]);
	const dryIo = makeCapturedIo();
	const dryCode = await runCli(
		["--dry-run", "--pilot", "--source", SOURCE_ROOT, "--url", "http://127.0.0.1:43211"],
		{ adapter, stdout: dryIo.stdout, stderr: dryIo.stderr, env: {} },
	);
	assert.equal(dryCode, EXIT_CODES.CONFLICT);
	assert.match(dryIo.out.join(""), /CONFLICT products\/aluminum-baffle-ceiling: CONFLICT_NOT_OWNED/);
	assert.equal(adapter.writes.length, 0);
});

test("media with the same content hash is reused without silently mutating existing metadata", async () => {
	const tempDir = makeTempDir(test);
	const mainMedia = dataset.media.find((item) => item.key === "P01:main");
	const existingMedia = {
		id: "media_existing_main",
		filename: "other-name.jpg",
		contentHash: mainMedia.contentHash,
		alt: "企业原有 alt",
		caption: "企业原有 caption",
		url: "/_emdash/api/media/file/existing/main.jpg",
		width: 800,
		height: 600,
		mimeType: "image/jpeg",
	};
	const adapter = createFakeAdapter([], [existingMedia]);
	const reportPath = path.join(tempDir, "media-reuse.json");
	const io = makeCapturedIo();
	const code = await runCli(
		["--apply", "--pilot", "--source", SOURCE_ROOT, "--url", "http://127.0.0.1:43211", "--report", reportPath],
		{ adapter, stdout: io.stdout, stderr: io.stderr, env: {} },
	);
	assert.equal(code, EXIT_CODES.OK, io.err.join(""));
	const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
	const mainAction = report.mediaPlan.actions.find((action) => action.key === "P01:main");
	assert.equal(mainAction.action, "reuse");
	assert.equal(mainAction.mediaId, "media_existing_main");
	assert.equal(mainAction.metadataDiffers, true);
	assert.ok(mainAction.warnings.some((warning) => warning.code === "MEDIA_METADATA_DIFFERS_NOT_MODIFIED"));
	assert.equal(adapter.media.length, 5);
	assert.equal(adapter.media.filter((item) => item.contentHash === mainMedia.contentHash).length, 1);
	const kept = adapter.media.find((item) => item.id === "media_existing_main");
	assert.equal(kept.alt, "企业原有 alt");
	assert.equal(kept.caption, "企业原有 caption");
	assert.equal(kept.filename, "other-name.jpg");
	assert.equal(adapter.writes.some((write) => write.op === "uploadMedia" && write.key === "P01:main"), false);
	const created = adapter.collections.products.find((item) => item.slug === "aluminum-baffle-ceiling");
	assert.equal(created.data.main_images[0].image.id, "media_existing_main");
	assert.ok(created.data.main_images[0].alt.includes(AI_LABEL));
});

test("tampered dataset exits non-zero with validation report and no adapter writes", async () => {
	const tempDir = makeTempDir(test);
	const tampered = clone(dataset);
	tampered.drafts.products[0].data.public_claim_status = "public_approved";
	tampered.drafts.products[0].status = "published";
	const adapter = createFakeAdapter();
	const reportPath = path.join(tempDir, "tampered.json");
	const io = makeCapturedIo();
	const code = await runCli(
		["--apply", "--source", SOURCE_ROOT, "--url", "http://127.0.0.1:43211", "--report", reportPath],
		{ adapter, dataset: tampered, stdout: io.stdout, stderr: io.stderr, env: {} },
	);
	assert.equal(code, EXIT_CODES.VALIDATION_ERROR);
	const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
	assert.equal(report.validation.ok, false);
	assert.ok(report.validation.errors.some((error) => error.code === "CLAIM_STATUS_NOT_ALLOWED"));
	assert.ok(report.validation.errors.some((error) => error.code === "STATUS_NOT_DRAFT"));
	assert.equal(report.applySummary.applied, false);
	assert.equal(adapter.writes.length, 0);
	assert.equal(adapter.reads.length, 0);
});

test("runtime errors are redacted and never leak EMDASH_IMPORT_TOKEN", async () => {
	const tempDir = makeTempDir(test);
	const secretToken = "ec_pat_SECRET_RUNTIME_TOKEN_123";
	const adapter = createFakeAdapter();
	adapter.listCollection = async () => {
		throw new Error(`upstream failed with token ${secretToken}`);
	};
	const reportPath = path.join(tempDir, "runtime-error.json");
	const io = makeCapturedIo();
	const code = await runCli(
		["--apply", "--source", SOURCE_ROOT, "--url", "http://127.0.0.1:43211", "--report", reportPath],
		{ adapter, stdout: io.stdout, stderr: io.stderr, env: { EMDASH_IMPORT_TOKEN: secretToken } },
	);
	assert.equal(code, EXIT_CODES.RUNTIME_ERROR);
	assert.equal(io.text().includes(secretToken), false);
	assert.match(io.err.join(""), /\[REDACTED\]/);
	const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
	assert.equal(JSON.stringify(report).includes(secretToken), false);
	assert.equal(report.error.code, "RUNTIME_ERROR");
});

test("pure planning helpers: media reuse, ownership and portable text conversion stay deterministic", () => {
	const selected = selectDrafts(dataset, { pilot: true });
	assert.deepEqual(selected.drafts.products.map((draft) => draft.sourceId), ["P01"]);
	assert.deepEqual(selected.drafts.knowledge.map((draft) => draft.sourceId), ["K01"]);
	assert.deepEqual(selected.drafts.cases.map((draft) => draft.sourceId), ["C01"]);
	assert.deepEqual(selected.drafts.solutions.map((draft) => draft.sourceId), ["S01"]);
	assert.deepEqual(selected.drafts.services.map((draft) => draft.sourceId), ["SV01"]);
	assert.equal(selected.media.length, 5);

	const mediaPlan = planMedia(selected.media, []);
	assert.equal(mediaPlan.actions.every((action) => action.action === "upload" && action.cmsChecked === true), true);
	assert.equal(mediaPlan.stateByKey.size, 0);

	const media = dataset.media.find((item) => item.key === "P01:main");
	const reusePlan = planMedia(selected.media, [
		{ id: "m-1", contentHash: media.contentHash, alt: media.alt, caption: media.caption },
	]);
	assert.equal(reusePlan.actions.find((action) => action.key === "P01:main").action, "reuse");
	assert.equal(reusePlan.actions.find((action) => action.key === "P01:main").metadataDiffers, false);
	assert.equal(reusePlan.stateByKey.get("P01:main").id, "m-1");

	// SQLite/D1 may return boolean columns as 0/1; false flags must still compare equal.
	const caseDraft = findDraft("cases", "commercial-complex-facade-signage");
	assert.deepEqual(
		diffDraftData(
			caseDraft,
			{
				...clone(caseDraft.data),
				cover: { id: reusePlan.stateByKey.get("P01:main")?.id ?? "unused", alt: "x", caption: "x" },
				independent_source_approved: 0,
				redaction_completed: 0,
			},
			new Map(),
		).filter((field) => field === "independent_source_approved" || field === "redaction_completed"),
		[],
	);

	const converted = markdownFragmentToPortableText(["## 标题", "段落一", "", "- 列表一", "- 列表二", "1. 步骤一"], "k");
	assert.deepEqual(
		converted.blocks.map((block) => ({
			style: block.style,
			listItem: block.listItem ?? null,
			text: block.children[0].text,
		})),
		[
			{ style: "h2", listItem: null, text: "标题" },
			{ style: "normal", listItem: null, text: "段落一" },
			{ style: "normal", listItem: "bullet", text: "列表一" },
			{ style: "normal", listItem: "bullet", text: "列表二" },
			{ style: "normal", listItem: "number", text: "步骤一" },
		],
	);
});

test("QA signed-preview verifier CLI documents opt-in rules and rejects non-local URLs without leaking tokens", () => {
	const script = path.resolve(PROJECT_ROOT, "scripts/content-import/qa-signed-preview.mjs");
	const help = spawnSync(process.execPath, [script, "--help"], { encoding: "utf8" });
	assert.equal(help.status, 0);
	assert.match(help.stdout, /PUBLIC_SIGNED_DRAFT_PREVIEW=1/);
	assert.match(help.stdout, /default build has no signed draft preview/);
	assert.match(help.stdout, /tokens\/cookies are kept in memory only/i);
	assert.equal(/_preview=|ec_pat_/.test(help.stdout + help.stderr), false);

	const missingUrl = spawnSync(process.execPath, [script], { encoding: "utf8" });
	assert.equal(missingUrl.status, 2);
	assert.match(missingUrl.stderr, /URL_REQUIRED/);

	for (const badUrl of [
		"https://example.com",
		"http://192.168.1.20:4321",
		"http://user:pass@127.0.0.1:4321",
		"http://localhost:4321/some-path",
	]) {
		const result = spawnSync(process.execPath, [script, "--url", badUrl], { encoding: "utf8" });
		assert.equal(result.status, 2, badUrl);
		assert.match(result.stderr, /NON_LOCAL_URL|URL_CREDENTIALS_FORBIDDEN|URL_PATH_FORBIDDEN/);
		assert.equal(/_preview=|ec_pat_/.test(result.stdout + result.stderr), false);
	}
});

test("URL guards hard-reject reserved shared ports and require an explicit non-privileged isolated port", async (t) => {
	assert.deepEqual([...RESERVED_LOCAL_PORTS].sort((a, b) => a - b), [4321, 4322, 43230]);
	for (const port of RESERVED_LOCAL_PORTS) {
		assert.equal(isReservedLocalPort(port), true);
		for (const host of ["127.0.0.1", "localhost", "[::1]"]) {
			assert.throws(
				() => assertLocalIsolatedUrl(`http://${host}:${port}`),
				(error) => error.code === "RESERVED_PORT_FORBIDDEN",
				`${host}:${port}`,
			);
		}
	}
	assert.equal(assertLocalIsolatedUrl("http://127.0.0.1:43212").origin, "http://127.0.0.1:43212");
	assert.equal(assertLocalIsolatedUrl("http://127.0.0.1:43212", { isolatedPort: "43212" }).port, "43212");
	assert.equal(assertLocalIsolatedUrl("http://127.0.0.1:43212", { allowedPorts: [43212] }).port, "43212");

	for (const [url, code] of [
		["http://127.0.0.1", "EXPLICIT_ISOLATED_PORT_REQUIRED"],
		["http://127.0.0.1:80", "EXPLICIT_ISOLATED_PORT_REQUIRED"],
		["http://127.0.0.1:443", "ISOLATED_PORT_INVALID"],
		["http://127.0.0.1:300", "ISOLATED_PORT_INVALID"],
		["http://127.0.0.1:0", "ISOLATED_PORT_INVALID"],
	]) {
		assert.throws(() => assertLocalIsolatedUrl(url), (error) => error.code === code, `${url} -> ${code}`);
	}
	assert.throws(
		() => assertLocalIsolatedUrl("http://127.0.0.1:43212", { isolatedPort: 43213 }),
		(error) => error.code === "ISOLATED_PORT_MISMATCH",
	);
	assert.throws(
		() => assertLocalIsolatedUrl("http://127.0.0.1:43212", { allowedPorts: [43213] }),
		(error) => error.code === "PORT_NOT_ALLOWED",
	);
	assert.throws(
		() => assertLocalIsolatedUrl("http://127.0.0.1:43212", { isolatedPort: 4321 }),
		(error) => error.code === "RESERVED_PORT_FORBIDDEN",
	);

	// Importer CLI must reject reserved ports before creating an adapter or writing a report.
	const tempDir = makeTempDir(t);
	const reportPath = path.join(tempDir, "cli-report.json");
	let adapterCreated = false;
	for (const port of RESERVED_LOCAL_PORTS) {
		const io = makeCapturedIo();
		const code = await runCli(
			["--dry-run", "--url", `http://127.0.0.1:${port}`, "--report", reportPath],
			{
				stdout: io.stdout,
				stderr: io.stderr,
				env: {},
				createAdapter: () => {
					adapterCreated = true;
					return createFakeAdapter();
				},
			},
		);
		assert.equal(code, EXIT_CODES.USAGE_ERROR, `CLI reserved port ${port}`);
		assert.match(io.err.join(""), /RESERVED_PORT_FORBIDDEN/);
		assert.equal(adapterCreated, false);
		assert.equal(fs.existsSync(reportPath), false);
	}
	const mismatchIo = makeCapturedIo();
	const mismatchCode = await runCli(
		["--dry-run", "--url", "http://127.0.0.1:43212", "--isolated-port", "43213", "--report", reportPath],
		{
			stdout: mismatchIo.stdout,
			stderr: mismatchIo.stderr,
			env: {},
			createAdapter: () => {
				adapterCreated = true;
				return createFakeAdapter();
			},
		},
	);
	assert.equal(mismatchCode, EXIT_CODES.USAGE_ERROR);
	assert.match(mismatchIo.err.join(""), /ISOLATED_PORT_MISMATCH/);
	assert.equal(adapterCreated, false);

	// QA verifier CLI also hard-rejects reserved ports / implicit ports.
	const script = path.resolve(PROJECT_ROOT, "scripts/content-import/qa-signed-preview.mjs");
	for (const badUrl of [
		"http://127.0.0.1:4321",
		"http://127.0.0.1:4322",
		"http://localhost:43230",
		"http://127.0.0.1",
	]) {
		const result = spawnSync(process.execPath, [script, "--url", badUrl], { encoding: "utf8" });
		assert.equal(result.status, 2, badUrl);
		assert.match(
			result.stderr,
			/RESERVED_PORT_FORBIDDEN|EXPLICIT_ISOLATED_PORT_REQUIRED/,
			badUrl,
		);
		assert.equal(/_preview=|ec_pat_/.test(result.stdout + result.stderr), false);
	}
	const qaMismatch = spawnSync(
		process.execPath,
		[script, "--url", "http://127.0.0.1:43212", "--isolated-port", "43213"],
		{ encoding: "utf8" },
	);
	assert.equal(qaMismatch.status, 2);
	assert.match(qaMismatch.stderr, /ISOLATED_PORT_MISMATCH/);
});

test("QA verifier report and evidence directory guards reject project, state, env and outside paths without writes", (t) => {
	const script = path.resolve(PROJECT_ROOT, "scripts/content-import/qa-signed-preview.mjs");
	const tempDir = makeTempDir(t);
	const evidenceDir = path.join(tempDir, "evidence");
	const projectEvidenceDir = path.join(PROJECT_ROOT, `.tmp-qa-evidence-${process.pid}`);
	const parentReport = path.join(path.dirname(PROJECT_ROOT), `qa-forbidden-${process.pid}.json`);
	const projectReport = path.join(PROJECT_ROOT, `qa-forbidden-${process.pid}.json`);
	const cloudflareReport = path.join(tempDir, ".cloudflare", "state", "report.json");
	const emdashReport = path.join(tempDir, ".emdash", "report.json");
	const envReport = path.join(evidenceDir, ".env");
	const envLocalReport = path.join(evidenceDir, ".dev.vars");
	const outsideReport = path.join(tempDir, "other-dir", "report.json");
	const reservedReport = path.join(evidenceDir, "reserved-report.json");

	const cases = [
		{
			name: "report inside formal project",
			args: ["--url", "http://127.0.0.1:43212", "--evidence-dir", evidenceDir, "--report", projectReport],
			pattern: /REPORT_PATH_IN_PROJECT/,
			forbidden: [projectReport],
		},
		{
			name: "evidence dir inside formal project",
			args: [
				"--url",
				"http://127.0.0.1:43212",
				"--evidence-dir",
				projectEvidenceDir,
				"--report",
				path.join(projectEvidenceDir, "report.json"),
			],
			pattern: /EVIDENCE_DIR_FORBIDDEN/,
			forbidden: [projectEvidenceDir],
		},
		{
			name: "evidence dir is ancestor of formal project",
			args: [
				"--url",
				"http://127.0.0.1:43212",
				"--evidence-dir",
				path.dirname(PROJECT_ROOT),
				"--report",
				parentReport,
			],
			pattern: /EVIDENCE_DIR_FORBIDDEN/,
			forbidden: [parentReport],
		},
		{
			name: "report inside .cloudflare/state",
			args: ["--url", "http://127.0.0.1:43212", "--evidence-dir", tempDir, "--report", cloudflareReport],
			pattern: /REPORT_PATH_FORBIDDEN/,
			forbidden: [cloudflareReport],
		},
		{
			name: "report inside .emdash",
			args: ["--url", "http://127.0.0.1:43212", "--evidence-dir", tempDir, "--report", emdashReport],
			pattern: /REPORT_PATH_FORBIDDEN/,
			forbidden: [emdashReport],
		},
		{
			name: "report named .env",
			args: ["--url", "http://127.0.0.1:43212", "--evidence-dir", evidenceDir, "--report", envReport],
			pattern: /REPORT_PATH_FORBIDDEN/,
			forbidden: [envReport],
		},
		{
			name: "report named .dev.vars",
			args: ["--url", "http://127.0.0.1:43212", "--evidence-dir", evidenceDir, "--report", envLocalReport],
			pattern: /REPORT_PATH_FORBIDDEN/,
			forbidden: [envLocalReport],
		},
		{
			name: "report outside evidence dir",
			args: [
				"--url",
				"http://127.0.0.1:43212",
				"--evidence-dir",
				path.join(tempDir, "evidence-a"),
				"--report",
				outsideReport,
			],
			pattern: /REPORT_OUTSIDE_EVIDENCE_DIR/,
			forbidden: [outsideReport],
		},
		{
			name: "report without evidence dir",
			args: ["--url", "http://127.0.0.1:43212", "--report", reservedReport],
			pattern: /EVIDENCE_DIR_REQUIRED/,
			forbidden: [reservedReport],
		},
		{
			name: "reserved port rejected before report write",
			args: ["--url", "http://127.0.0.1:4321", "--evidence-dir", evidenceDir, "--report", reservedReport],
			pattern: /RESERVED_PORT_FORBIDDEN/,
			forbidden: [reservedReport],
		},
	];

	for (const testCase of cases) {
		const result = spawnSync(process.execPath, [script, ...testCase.args], { encoding: "utf8" });
		assert.equal(result.status, 2, `${testCase.name}: ${result.stderr}`);
		assert.match(result.stderr, testCase.pattern, testCase.name);
		assert.equal(/_preview=|ec_pat_/.test(result.stdout + result.stderr), false, testCase.name);
		for (const forbiddenPath of testCase.forbidden) {
			assert.equal(fs.existsSync(forbiddenPath), false, `${testCase.name} must not create ${forbiddenPath}`);
		}
	}

	// Direct helper contract as well.
	const tempResolution = resolveQaEvidencePaths(
		{ evidenceDir, report: path.join(evidenceDir, "ok.json") },
		SOURCE_ROOT,
		PROJECT_ROOT,
	);
	assert.equal(tempResolution.reportPath, path.resolve(evidenceDir, "ok.json"));
	assert.throws(
		() => resolveQaEvidencePaths({ evidenceDir, report: projectReport }, SOURCE_ROOT, PROJECT_ROOT),
		(error) => error.code === "REPORT_PATH_IN_PROJECT",
	);
	assert.throws(
		() =>
			resolveQaEvidencePaths(
				{ evidenceDir: path.join(tempDir, ".cloudflare", "state"), report: cloudflareReport },
				SOURCE_ROOT,
				PROJECT_ROOT,
			),
		(error) => error.code === "EVIDENCE_DIR_FORBIDDEN",
	);
});

test("safeFetchSameOrigin blocks every 3xx redirect and cross-origin/port/protocol/credential targets without leaking tokens", async (t) => {
	const counters = { a: {}, b: {} };
	function listen(handler, countersMap) {
		return new Promise((resolve, reject) => {
			const server = createServer((req, res) => {
				const pathname = new URL(req.url, "http://127.0.0.1").pathname;
				countersMap[pathname] = (countersMap[pathname] || 0) + 1;
				handler(req, res, pathname);
			});
			server.once("error", reject);
			server.listen(0, "127.0.0.1", () => resolve(server));
		});
	}
	let serverA;
	let serverB;
	try {
		serverB = await listen(
			(_req, res) => {
				res.writeHead(200, { "content-type": "text/plain" });
				res.end("SECRET_B");
			},
			counters.b,
		);
		const portB = serverB.address().port;
		serverA = await listen(
			(_req, res, pathname) => {
				if (pathname === "/same-redirect") {
					res.writeHead(302, { Location: "/ok" });
					res.end();
					return;
				}
				if (pathname === "/cross-port") {
					res.writeHead(302, { Location: `http://127.0.0.1:${portB}/secret` });
					res.end();
					return;
				}
				if (pathname === "/_emdash/api/auth/dev-bypass") {
					res.writeHead(302, { Location: `http://127.0.0.1:${portB}/secret` });
					res.end();
					return;
				}
				res.writeHead(pathname === "/ok" ? 200 : 404, { "content-type": "text/plain" });
				res.end(pathname === "/ok" ? "OK" : "MISSING");
			},
			counters.a,
		);
		const portA = serverA.address().port;
		assert.equal(isReservedLocalPort(portA), false);
		assert.equal(isReservedLocalPort(portB), false);
		const baseUrl = `http://127.0.0.1:${portA}`;

		const normal = await safeFetchSameOrigin("/ok", { baseUrl, method: "GET" });
		assert.equal(normal.status, 200);
		assert.equal(await normal.text(), "OK");
		const notFound = await safeFetchSameOrigin("/missing", { baseUrl, method: "GET" });
		assert.equal(notFound.status, 404);

		const beforeOkHits = counters.a["/ok"];
		await assert.rejects(
			() => safeFetchSameOrigin(`/same-redirect?_preview=TOPSECRET`, { baseUrl, method: "GET" }),
			(error) => {
				assert.equal(error.code, "REDIRECT_BLOCKED");
				assert.equal(error.message.includes("TOPSECRET"), false);
				return true;
			},
		);
		assert.equal(counters.a["/ok"], beforeOkHits, "same-origin redirect target must not be followed");

		await assert.rejects(
			() => safeFetchSameOrigin("/cross-port", { baseUrl, method: "GET" }),
			(error) => error.code === "REDIRECT_BLOCKED",
		);
		assert.equal(counters.b["/secret"] || 0, 0, "cross-port redirect target must never be requested");

		for (const [target, code] of [
			[`http://127.0.0.1:${portB}/secret`, "CROSS_ORIGIN_REQUEST_FORBIDDEN"],
			["http://127.0.0.1:4321/secret", "CROSS_ORIGIN_REQUEST_FORBIDDEN"],
			["http://127.0.0.1:4322/secret", "CROSS_ORIGIN_REQUEST_FORBIDDEN"],
			["http://127.0.0.1:43230/secret", "CROSS_ORIGIN_REQUEST_FORBIDDEN"],
			[`https://127.0.0.1:${portA}/ok`, "CROSS_ORIGIN_REQUEST_FORBIDDEN"],
			[`http://user:pass@127.0.0.1:${portA}/ok`, "REQUEST_CREDENTIALS_FORBIDDEN"],
		]) {
			await assert.rejects(
				() => safeFetchSameOrigin(target, { baseUrl, method: "GET" }),
				(error) => {
					assert.equal(error.code, code, target);
					assert.equal(error.message.includes("user:pass"), false);
					return true;
				},
				target,
			);
		}
		assert.equal(counters.b["/secret"] || 0, 0);
		assert.throws(
			() => assertSameOriginRequestUrl(`http://127.0.0.1:${portB}/secret`, baseUrl),
			(error) => error.code === "CROSS_ORIGIN_REQUEST_FORBIDDEN",
		);

		// The REST adapter used for imports shares the same guarded fetch: a 3xx
		// from its auth endpoint (same- or cross-port) is blocked without following.
		const adapter = createEmDashAdapter({ baseUrl });
		await assert.rejects(
			() => adapter.listCollection("products"),
			(error) => error.code === "REDIRECT_BLOCKED",
		);
		assert.equal(counters.b["/secret"] || 0, 0, "adapter must not follow redirect to another port");
	} finally {
		await new Promise((resolve) => (serverA ? serverA.close(resolve) : resolve()));
		await new Promise((resolve) => (serverB ? serverB.close(resolve) : resolve()));
	}
});

test("tamperPreviewToken changes real decoded signature bytes and never flips base64url padding-only bits", () => {
	const payload = Buffer.from("cid:products:tamper-test").toString("base64url");
	const fixedSignatures = [
		Buffer.from([1, 2, 3, 4]), // base64url "AQIDBA": ends with padding-only "A" (former false-failure case)
		Buffer.from([0, 0, 0, 0]),
		Buffer.from([255, 255, 255, 254]),
	];
	for (let i = 0; i < 64; i += 1) fixedSignatures.push(randomBytes(32));
	for (const signatureBytes of fixedSignatures) {
		const signature = signatureBytes.toString("base64url");
		const token = `${payload}.${signature}`;
		const tampered = tamperPreviewToken(token);
		const [originalPayload, originalSignature] = token.split(".");
		const [tamperedPayload, tamperedSignature] = tampered.split(".");
		assert.equal(tamperedPayload, originalPayload);
		assert.notEqual(tamperedSignature, originalSignature);
		assert.equal(tampered.includes("="), false);
		const originalDecoded = Buffer.from(originalSignature, "base64url");
		const tamperedDecoded = Buffer.from(tamperedSignature, "base64url");
		assert.equal(originalDecoded.equals(tamperedDecoded), false);
		assert.equal(originalDecoded.length, tamperedDecoded.length);
		assert.notEqual(originalDecoded[0], tamperedDecoded[0]);
	}
	// Explicitly document the former bug: changing trailing "A" to "B" can keep decoded bytes identical.
	const endingA = Buffer.from([1, 2, 3, 4]).toString("base64url");
	assert.equal(endingA.endsWith("A"), true);
	assert.equal(
		Buffer.from(endingA.slice(0, -1) + "B", "base64url").equals(Buffer.from(endingA, "base64url")),
		true,
	);
	// Repeated calls on the same token are deterministic and always decode differently.
	const repeated = `${payload}.${Buffer.from([1, 2, 3, 4]).toString("base64url")}`;
	const first = tamperPreviewToken(repeated);
	for (let i = 0; i < 32; i += 1) assert.equal(tamperPreviewToken(repeated), first);
	assert.equal(Buffer.from(first.split(".")[1], "base64url").equals(Buffer.from([1, 2, 3, 4])), false);
	for (const malformed of ["not-a-token", "", "a.b.c", ".abc", "abc."]) {
		assert.throws(
			() => tamperPreviewToken(malformed),
			(error) => error.code === "TOKEN_MALFORMED",
			JSON.stringify(malformed),
		);
	}
});

test("executeImport without an adapter is local-only and reports cmsChecked=false", async () => {
	const execution = await executeImport({ dataset, pilot: false, adapter: null, mode: "dry-run" });
	assert.equal(execution.validation.ok, true);
	assert.equal(execution.cmsChecked, false);
	assert.equal(execution.mediaActions.length, 54);
	assert.ok(execution.mediaActions.every((action) => action.cmsChecked === false && action.action === "upload"));
	assert.equal(execution.contentActions.length, 37);
	assert.ok(execution.contentActions.every((action) => action.cmsChecked === false && action.action === "create"));
	assert.equal(execution.applySummary.mediaReused, 0);
	assert.equal(execution.applySummary.conflicts, 0);
});
