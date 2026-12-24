import assert from "node:assert/strict";
import test from "node:test";
import {
	applyContentCenterResponseStatus,
	prepareContentCenterDetailRoute,
	prepareContentCenterListRoute,
} from "../../src/components/content/route-preflight.ts";

function context(pathname, slug) {
	return {
		params: { slug },
		url: new URL(`http://localhost${pathname}`),
		originPathname: pathname,
		currentLocale: undefined,
		response: { status: 200 },
	};
}

test("content-center detail preflight rejects invalid slugs before layout streaming", async () => {
	for (const centerId of ["products", "services", "solutions", "cases", "knowledge"]) {
		const requestContext = context(`/${centerId}/invalid_slug_/`, "invalid_slug_");
		const preflight = await prepareContentCenterDetailRoute(requestContext, centerId);
		assert.equal(preflight.status, 404);
		assert.equal(preflight.lookup.status, "not-found");

		applyContentCenterResponseStatus(requestContext, preflight.status);
		assert.equal(requestContext.response.status, 404);
	}
});

test("content-center archive preflight rejects invalid archive taxonomy and slug inputs", async () => {
	const wrongTaxonomy = context("/products/category/invalid_slug_/", "invalid_slug_");
	const wrongTaxonomyPreflight = await prepareContentCenterListRoute(wrongTaxonomy, {
		centerId: "products",
		archiveType: "category",
		taxonomyName: "tag",
	});
	assert.equal(wrongTaxonomyPreflight.invalidArchive, true);
	assert.equal(wrongTaxonomyPreflight.status, 404);
	applyContentCenterResponseStatus(wrongTaxonomy, wrongTaxonomyPreflight.status);
	assert.equal(wrongTaxonomy.response.status, 404);

	const invalidSlug = context("/products/tag/invalid_slug_/", "invalid_slug_");
	const invalidSlugPreflight = await prepareContentCenterListRoute(invalidSlug, {
		centerId: "products",
		archiveType: "tag",
		taxonomyName: "tag",
	});
	assert.equal(invalidSlugPreflight.invalidArchive, true);
	assert.equal(invalidSlugPreflight.status, 404);
	applyContentCenterResponseStatus(invalidSlug, invalidSlugPreflight.status);
	assert.equal(invalidSlug.response.status, 404);
});
