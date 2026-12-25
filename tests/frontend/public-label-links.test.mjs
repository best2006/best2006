import assert from "node:assert/strict";
import test from "node:test";
import { readText } from "./helpers.mjs";
import {
	publicCenterFilterHref,
	publicTaxonomyTermHref,
} from "../../src/components/content/public-programmatic-links.ts";
import { prioritizeCardTaxonomyTerms } from "../../src/components/commercial/card-label-priority.ts";

test("taxonomy labels use canonical localized archive URLs and attributes use public filter URLs", () => {
	assert.equal(
		publicTaxonomyTermHref("products", { name: "product_category", slug: "letters_frontlit" }, "zh-cn"),
		"/products/category/letters_frontlit/",
	);
	assert.equal(
		publicTaxonomyTermHref("knowledge", { name: "tag", slug: "light_source" }, "en"),
		"/en/knowledge/tag/light_source/",
	);
	assert.equal(
		publicTaxonomyTermHref("knowledge", { name: "tag", slug: "light_source" }, "ar"),
		"/ar/knowledge/tag/light_source/",
	);
	assert.equal(publicTaxonomyTermHref("products", { name: "tag", slug: "" }, "zh-cn"), null);
	assert.equal(publicTaxonomyTermHref("products", { name: "unknown", slug: "x" }, "zh-cn"), null);
	assert.equal(
		publicCenterFilterHref("products", "manufacturing_process", "welding", "zh-cn"),
		"/products/?filter.manufacturing_process=welding",
	);
	assert.equal(
		publicCenterFilterHref("products", "manufacturing_process", "welding", "en"),
		"/en/products/?filter.manufacturing_process=welding",
	);
	assert.equal(publicCenterFilterHref("products", "not_a_field", "welding", "zh-cn"), null);
	assert.equal(publicCenterFilterHref("products", "manufacturing_process", " ", "zh-cn"), null);
});

test("card labels put the category chain before shared tags, with top-level before child terms", () => {
	const terms = [
		{ name: "tag", slug: "accent", label: "共享标签" },
		{ name: "knowledge_category", slug: "child", label: "二级分类", parentId: "parent-id" },
		{ name: "tag", slug: "extra", label: "第三个共享标签" },
		{ name: "knowledge_category", slug: "parent", label: "一级分类" },
		{ name: "product_category", slug: "irrelevant", label: "其他分类" },
	];
	assert.deepEqual(
		prioritizeCardTaxonomyTerms(terms, "knowledge_category").map((term) => term.slug),
		["parent", "child", "accent", "extra"],
	);
	assert.deepEqual(
		prioritizeCardTaxonomyTerms(terms, "product_category").map((term) => term.slug),
		["irrelevant", "accent", "extra"],
	);
});

test("product and knowledge cards and detail pages expose linked taxonomy labels and the manufacturing process filter", () => {
	const card = readText("src/components/commercial/CenterEntryCard.astro");
	assert.match(card, /publicTaxonomyTermHref\(centerId, term, locale\)/);
	assert.match(card, /commercial-entry-card__term-link/);
	assert.match(card, /prioritizeCardTaxonomyTerms\(terms, primaryCategoryTaxonomy\)/);
	assert.match(card, /\["manufacturing_process", "material", "installation_method"\]/);
	assert.match(card, /textList\(data\.related_processes\)/);
	assert.match(card, /publicFieldLabel\("knowledge", "related_processes", locale\)/);

	const detail = readText("src/layouts/ContentCenterDetailPage.astro");
	assert.match(detail, /publicTaxonomyTermHref\(centerId, term, locale\)/);
	assert.match(detail, /const productTagLinks/);
	assert.match(detail, /const knowledgeCategoryLinks/);
	assert.match(detail, /const knowledgeTagLinks/);
	assert.match(detail, /productSpecFilterHref/);
	assert.match(detail, /product-spec-filter-link/);
	assert.match(detail, /commercial-detail-tags/);
	assert.match(detail, /knowledgeProcessLinks/);
	assert.match(detail, /publicFieldLabel\("knowledge", "related_processes", locale\)/);
});

test("starter product and knowledge content fills the new structured labels with valid options", () => {
	const sample = JSON.parse(readText("seed/cms-sample-content.seed.json"));
	const processOptions = new Set([
		"laser_cutting",
		"welding",
		"bending",
		"engraving",
		"uv_printing",
		"screen_printing",
		"large_format_printing",
		"thermoforming",
		"other",
	]);
	const finishOptions = new Set([
		"brushed",
		"mirror",
		"painted",
		"powder_coated",
		"galvanized",
		"anodized",
		"raw",
	]);
	const products = sample.content.products;
	assert.equal(products.length, 6);
	for (const entry of products) {
		assert.ok(processOptions.has(entry.data.manufacturing_process), entry.slug);
		for (const option of entry.data.finish_options ?? []) {
			assert.ok(finishOptions.has(option), `${entry.slug}: ${option}`);
		}
	}
	const knowledge = sample.content.knowledge;
	assert.ok(knowledge.some((entry) => (entry.data.related_processes ?? []).length > 0));
	for (const entry of knowledge) {
		for (const process of entry.data.related_processes ?? []) {
			assert.ok(processOptions.has(process), `${entry.slug}: ${process}`);
		}
	}
});
