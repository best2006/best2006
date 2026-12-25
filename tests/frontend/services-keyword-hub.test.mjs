import assert from "node:assert/strict";
import test from "node:test";
import { readText } from "./helpers.mjs";

test("the services page exposes a product, attribute and scenario keyword hub", () => {
	const listPage = readText("src/layouts/ContentCenterListPage.astro");
	assert.match(listPage, /<ServicesKeywordHub/);
	assert.match(listPage, /loadCommercialTaxonomyTerms\("product_category"/);
	assert.match(listPage, /loadCommercialTaxonomyTerms\("case_category"/);
	assert.match(listPage, /loadCommercialTaxonomyTerms\("solution_category"/);
	assert.match(listPage, /publicFieldLabel\("products", field, locale\)/);
	assert.match(listPage, /filter\.\$\{field\}/);

	const hub = readText("src/components/commercial/ServicesKeywordHub.astro");
	assert.match(hub, /data-services-keyword-hub/);
	assert.match(hub, /services\.hubProductsTitle/);
	assert.match(hub, /services\.hubAttributesTitle/);
	assert.match(hub, /services\.hubScenariosTitle/);
	assert.match(hub, /root\.children\.map/);
	assert.match(hub, /scenario\.caseHref/);
	assert.match(hub, /scenario\.solutionHref/);
	assert.match(hub, /grid-template-columns: repeat\(auto-fit/);
});

test("the site-pack module supports knowledge entries so hoarding FAQs can be published", () => {
	const sitePackModule = JSON.parse(readText("industry-packs/advertising/modules/site-pack.json"));
	assert.ok(sitePackModule.contentCenters.includes("knowledge"));
	const knowledgeCenter = JSON.parse(
		readText("industry-packs/advertising/content-centers/knowledge.json"),
	);
	assert.ok(knowledgeCenter.moduleIds.includes("site-pack"));
	const hoardingFaq = JSON.parse(readText("seed/cms-sample-content.seed.json")).content.knowledge.find(
		(entry) => entry.data.title === "围挡公益广告比例和报批要求？",
	);
	assert.equal(hoardingFaq.data.primary_module, "site-pack");
});

test("all eight service-stage categories now have at least one public service record", () => {
	const sample = JSON.parse(readText("seed/cms-sample-content.seed.json"));
	const categories = new Set(sample.content.services.map((entry) => entry.taxonomies.service_category[0]));
	assert.deepEqual([...categories].sort(), ["s01", "s02", "s03", "s04", "s05", "s06", "s07", "s08"]);
	for (const [slug, category, title] of [
		["cms-service-06", "s04", "制作加工"],
		["cms-service-07", "s07", "更新维护"],
		["cms-service-08", "s08", "项目统筹"],
	]) {
		const entry = sample.content.services.find((item) => item.slug === slug);
		assert.ok(entry, slug);
		assert.equal(entry.data.title, title);
		assert.deepEqual(entry.taxonomies.service_category, [category]);
		assert.ok(Array.isArray(entry.data.body) && entry.data.body.length > 0);
	}
});

test("the ten requested knowledge FAQs are published in the starter CMS content", () => {
	const sample = JSON.parse(readText("seed/cms-sample-content.seed.json"));
	const titles = [
		"发光字有哪些工艺可选？",
		"门头底板材料怎么选？",
		"户外与室内画面材料怎么选？",
		"报价包含哪些内容？",
		"同样尺寸为什么报价不同？",
		"工期多久？",
		"灯珠坏了怎么维修？",
		"质保范围包含什么？",
		"围挡公益广告比例和报批要求？",
		"高空安装和旧招拆除是否包含？",
	];
	const entries = sample.content.knowledge.filter((entry) =>
		titles.includes(entry.data.title),
	);
	assert.equal(entries.length, titles.length);
	for (const title of titles) {
		const entry = entries.find((item) => item.data.title === title);
		assert.ok(entry, title);
		assert.equal(entry.data.article_type, "faq_explain");
		assert.equal(entry.status, "published");
		assert.ok(Array.isArray(entry.data.body) && entry.data.body.length > 0);
		assert.ok(entry.data.excerpt.length > 0);
		assert.ok(entry.data.seo_title.length > 0);
		assert.ok(entry.data.seo_description.length > 0);
		assert.ok(entry.taxonomies.knowledge_category.length >= 2);
		assert.ok(entry.taxonomies.tag.length > 0);
	}
});

test("all locales include the services hub labels", () => {
	const dictionary = readText("src/i18n/dictionaries.ts");
	for (const key of [
		"services.hubEyebrow",
		"services.hubTitle",
		"services.hubBody",
		"services.hubProductsTitle",
		"services.hubAttributesTitle",
		"services.hubScenariosTitle",
	]) {
		assert.equal(dictionary.split(`"${key}":`).length - 1, 5, `${key} should exist in five locales`);
	}
});
