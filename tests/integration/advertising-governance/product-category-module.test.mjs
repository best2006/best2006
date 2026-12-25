import assert from "node:assert/strict";
import test from "node:test";
import { readJson } from "../../frontend/helpers.mjs";
import { createPlugin } from "../../../src/plugins/advertising-governance/index.ts";
import {
	PRODUCT_CATEGORY_MODULE_MAP,
	evaluateProductCategoryModuleConsistency,
	productCategoryRootSlugs,
	productModuleForCategoryRoot,
} from "../../../src/lib/content/product-module-map.ts";

const terms = [
	{ id: "root-letters", slug: "letters", label: "发光字与立体字", parentId: null, translationGroup: "root-letters" },
	{ id: "child-letters", slug: "letters_frontlit", label: "正面发光字", parentId: "root-letters", translationGroup: "child-letters" },
	{ id: "root-lightbox", slug: "lightbox", label: "灯箱与软膜灯箱", parentId: null, translationGroup: "root-lightbox" },
];

const categoryReadContext = (assigned = [terms[1]]) => ({
	taxonomies: {
		getTerms: async () => terms,
		getEntryTerms: async () => assigned,
	},
});

test("product category roots resolve to explicit business module codes", () => {
	assert.deepEqual(productCategoryRootSlugs([terms[1]], terms), ["letters"]);
	assert.equal(productModuleForCategoryRoot("letters"), "letters");
	assert.equal(productModuleForCategoryRoot("outdoor_facility"), "facility");
	assert.equal(productModuleForCategoryRoot("accessories"), "general");
	assert.equal(productModuleForCategoryRoot("unknown_root"), null);

	const categoryRoots = readJson("seed/cms-sample-content.seed.json")
		.taxonomies.find((taxonomy) => taxonomy.name === "product_category")
		.terms.filter((term) => !term.parent)
		.map((term) => term.slug)
		.sort();
	assert.deepEqual(Object.keys(PRODUCT_CATEGORY_MODULE_MAP).sort(), categoryRoots);
});

test("product publish and schedule gates require primary_module to agree with the top-level product category", async () => {
	const plugin = createPlugin({ publishPolicyEnabled: false });
	assert.ok(plugin.capabilities.includes("taxonomies:read"));
	const publish = plugin.hooks["content:beforePublish"].handler;
	const schedule = plugin.hooks["content:beforeSchedule"].handler;
	const event = (primaryModule, id = "product-1") => ({
		collection: "products",
		content: { id, data: { primary_module: primaryModule }, locale: "zh-cn" },
	});

	assert.equal(await publish(event("letters"), categoryReadContext()), undefined);
	for (const hook of [publish, schedule]) {
		const mismatch = await hook(event("storefront"), categoryReadContext());
		assert.equal(mismatch?.cancel, true);
		assert.match(mismatch.reason, /products\.category_module/);
		assert.match(mismatch.reason, /letters/);

		const missing = await hook(event("letters"), categoryReadContext([]));
		assert.equal(missing?.cancel, true);
		assert.match(missing.reason, /请先选择产品分类/);

		const unknown = await hook(
			event("letters"),
			categoryReadContext([{ ...terms[1], parentId: "not-found" }]),
		);
		assert.equal(unknown?.cancel, true);
		assert.match(unknown.reason, /尚未配置主业务模块映射/);
	}

	const readFailure = await publish(event("letters"), {
		taxonomies: {
			getTerms: async () => terms,
			getEntryTerms: async () => {
				throw new Error("read unavailable");
			},
		},
	});
	assert.equal(readFailure?.cancel, true);
	assert.match(readFailure.reason, /无法核验产品分类与主业务模块/);
});

test("category consistency is scoped to products and reports multiple roots clearly", () => {
	assert.deepEqual(
		evaluateProductCategoryModuleConsistency("knowledge", { primary_module: "letters" }, [], terms),
		[],
	);
	const issues = evaluateProductCategoryModuleConsistency(
		"products",
		{ primary_module: "letters" },
		[terms[1], terms[2]],
		terms,
	);
	assert.equal(issues.length, 1);
	assert.match(issues[0].message, /只能归属一个一级产品分类/);
});
