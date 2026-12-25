import assert from "node:assert/strict";
import test from "node:test";
import { runCommercialListQuery } from "../../src/components/commercial/public-source.ts";
import {
	fixtureCollectionLoader,
	previewFixtureTaxonomyTerms,
	previewFixtureTermsForEntries,
} from "../fixtures/commercial-test-fixtures.ts";
import {
	findTaxonomyTermPath,
	flattenTaxonomyTerms,
	taxonomyTermWithDescendants,
} from "../../src/components/content/taxonomy.ts";
import { readText } from "./helpers.mjs";

test("preview product taxonomy preserves editorial parent and child levels", async () => {
	const result = { data: previewFixtureTaxonomyTerms("product_category", "zh-cn") };
	const storefront = result.data.find((term) => term.slug === "storefront_signage");
	assert.ok(storefront);
	assert.equal(storefront.label, "门头招牌与商业门面");
	assert.deepEqual(
		storefront.children?.map((term) => term.slug),
		["storefront_signage_letters", "storefront_signage_lightbox", "storefront_signage_panel"],
	);
	assert.equal(storefront.count, 2);
	assert.equal(
		result.data.some((term) => term.slug === "storefront_signage_lightbox"),
		false,
		"a child category must not be rendered as another root category",
	);
	assert.deepEqual(
		findTaxonomyTermPath(result.data, "storefront_signage_lightbox").map((term) => term.label),
		["门头招牌与商业门面", "灯箱门头"],
	);
	assert.equal(flattenTaxonomyTerms(result.data).length, 34);
});

test("parent archives include descendants while child archives stay specific", async () => {
	const taxonomyTerms = previewFixtureTaxonomyTerms("product_category", "zh-cn");
	const parentArchive = await runCommercialListQuery(
		{
			centerId: "products",
			locale: "zh-cn",
			searchParams: new URLSearchParams(),
			taxonomy: {
				name: "product_category",
				slug: "storefront_signage",
				slugs: taxonomyTermWithDescendants(taxonomyTerms, "storefront_signage").map(
					(term) => term.slug,
				),
			},
			loader: fixtureCollectionLoader,
		},
	);
	assert.equal(parentArchive.status, "ready");
	assert.deepEqual(
		parentArchive.entries.map((entry) => entry.data.slug),
		["preview-product-a", "preview-product-d"],
	);

	const childArchive = await runCommercialListQuery(
		{
			centerId: "products",
			locale: "zh-cn",
			searchParams: new URLSearchParams(),
			taxonomy: {
				name: "product_category",
				slug: "storefront_signage_lightbox",
				slugs: taxonomyTermWithDescendants(
					taxonomyTerms,
					"storefront_signage_lightbox",
				).map((term) => term.slug),
			},
			loader: fixtureCollectionLoader,
		},
	);
	assert.equal(childArchive.status, "ready");
	assert.deepEqual(childArchive.entries.map((entry) => entry.data.slug), ["preview-product-d"]);

	const lettersArchive = await runCommercialListQuery(
		{
			centerId: "products",
			locale: "zh-cn",
			searchParams: new URLSearchParams(),
			taxonomy: {
				name: "product_category",
				slug: "letters",
				slugs: taxonomyTermWithDescendants(taxonomyTerms, "letters").map((term) => term.slug),
			},
			loader: fixtureCollectionLoader,
		},
	);
	assert.deepEqual(lettersArchive.entries.map((entry) => entry.data.slug), ["preview-product-b"]);
});

test("preview products use precise leaf categories instead of unrelated parent categories", async () => {
	const terms = previewFixtureTermsForEntries(
		"products",
		["preview-preview-product-d", "preview-preview-product-e", "preview-preview-product-f"],
		"zh-cn",
	);
	assert.deepEqual(
		terms.get("preview-preview-product-d")?.product_category?.map((term) => term.label),
		["灯箱门头"],
	);
	assert.deepEqual(
		terms.get("preview-preview-product-e")?.product_category?.map((term) => term.slug),
		["metal_veneer"],
	);
	assert.deepEqual(
		terms.get("preview-preview-product-f")?.product_category?.map((term) => term.slug),
		["site_pack_branding"],
	);
});

test("list templates retain category hierarchy while primary navigation stays one level", () => {
	const list = readText("src/layouts/ContentCenterListPage.astro");
	assert.match(list, /findTaxonomyTermPath/);
	assert.match(list, /commercial-chip-list--primary/);
	assert.match(list, /commercial-chip-list--secondary/);
	assert.doesNotMatch(list, /taxonomyTerms\.slice\(0, 30\)/);

	const base = readText("src/layouts/Base.astro");
	assert.doesNotMatch(base, /taxonomyNavigationLinks|attachNavigationChildren/);
	assert.doesNotMatch(base, /loadCommercialTaxonomyTerms/);

	const header = readText("src/components/navigation/Header.astro");
	assert.doesNotMatch(header, /data-nav-dropdown|desktop-nav__dropdown|mobile-nav-group/);
});
