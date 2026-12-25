import assert from "node:assert/strict";
import test from "node:test";
import { readText } from "./helpers.mjs";
import {
	publicCenterFilterHref,
	publicTaxonomyTermHref,
} from "../../src/components/content/public-programmatic-links.ts";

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

test("product and knowledge cards and detail pages expose linked taxonomy labels and the manufacturing process filter", () => {
	const card = readText("src/components/commercial/CenterEntryCard.astro");
	assert.match(card, /publicTaxonomyTermHref\(centerId, term, locale\)/);
	assert.match(card, /commercial-entry-card__term-link/);
	assert.match(card, /manufacturingProcessLabel/);
	assert.match(card, /publicCenterFilterHref\(centerId, "manufacturing_process", manufacturingProcess, locale\)/);

	const detail = readText("src/layouts/ContentCenterDetailPage.astro");
	assert.match(detail, /publicTaxonomyTermHref\(centerId, term, locale\)/);
	assert.match(detail, /const productTagLinks/);
	assert.match(detail, /const knowledgeCategoryLinks/);
	assert.match(detail, /const knowledgeTagLinks/);
	assert.match(detail, /productSpecFilterHref/);
	assert.match(detail, /product-spec-filter-link/);
	assert.match(detail, /commercial-detail-tags/);
});
