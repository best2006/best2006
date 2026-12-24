import assert from "node:assert/strict";
import test from "node:test";
import { makeEntry } from "./helpers.mjs";
import {
	collectPublicSitemapEntries,
	createSitemapCollectionEndpoint,
	createSitemapIndexEndpoint,
} from "../../src/components/seo/sitemap.ts";
import { resolveModuleRuntime } from "../../src/theme/module-visibility.ts";

const approvedZh = makeEntry("product-ok", {
	id: "01PRODUCTZH",
	slug: "product-ok",
	status: "published",
	public_claim_status: "public_approved",
	primary_module: "general",
	locale: "zh-cn",
	title: "Approved product",
	updated_at: "2026-12-18T10:00:00.000Z",
});
const pendingZh = makeEntry("pending-product", {
	id: "01PENDING",
	slug: "pending-product",
	status: "published",
	public_claim_status: "pending_verification",
	primary_module: "general",
	locale: "zh-cn",
	title: "Pending product",
});
const prohibitedZh = makeEntry("prohibited-product", {
	id: "01PROHIBITED",
	slug: "prohibited-product",
	status: "published",
	public_claim_status: "prohibited",
	primary_module: "general",
	locale: "zh-cn",
	title: "Prohibited product",
});
const draftZh = makeEntry("draft-product", {
	id: "01DRAFT",
	slug: "draft-product",
	status: "draft",
	public_claim_status: "public_approved",
	primary_module: "general",
	locale: "zh-cn",
	title: "Draft product",
});
const disabledModuleZh = makeEntry("facility-product", {
	id: "01FACILITY",
	slug: "facility-product",
	status: "published",
	public_claim_status: "public_approved",
	primary_module: "facility",
	locale: "zh-cn",
	title: "Disabled module product",
});
const approvedEn = makeEntry("en/en-product", {
	id: "01PRODUCTEN",
	slug: "en-product",
	status: "published",
	public_claim_status: "public_approved",
	primary_module: "general",
	locale: "en",
	title: "Approved English product",
	updated_at: "2026-12-18T11:00:00.000Z",
});
const approvedPost = makeEntry("hello-world", {
	id: "01POST",
	slug: "hello-world",
	status: "published",
	locale: "zh-cn",
	title: "Approved post",
});

function createLoader({ calls = [] } = {}) {
	return async (collection, filter) => {
		calls.push({ collection, filter });
		const locale = filter.locale;
		if (collection === "products") {
			if (locale === "zh-cn") {
				return {
					entries: [approvedZh, pendingZh, prohibitedZh, draftZh, disabledModuleZh],
					cacheHint: { tags: ["content:products"] },
				};
			}
			if (locale === "en") {
				// Simulate EmDash fallback: the zh-cn row is returned for the en
				// query alongside a real en row. Only the real en row is Sitemap-eligible.
				return {
					entries: [approvedZh, approvedEn],
					cacheHint: { tags: ["content:products"] },
				};
			}
			return { entries: [], cacheHint: { tags: [] } };
		}
		if (collection === "cases" && locale === "zh-cn") {
			return {
				entries: [
					makeEntry("pending-case", {
						id: "01CASE1",
						slug: "pending-case",
						status: "published",
						public_claim_status: "pending_verification",
						locale: "zh-cn",
						primary_module: "general",
					}),
					makeEntry("prohibited-case", {
						id: "01CASE2",
						slug: "prohibited-case",
						status: "published",
						public_claim_status: "prohibited",
						locale: "zh-cn",
						primary_module: "general",
					}),
				],
				cacheHint: { tags: [] },
			};
		}
		if (collection === "posts" && locale === "zh-cn") {
			return { entries: [approvedPost], cacheHint: { tags: ["content:posts"] } };
		}
		return { entries: [], cacheHint: { tags: [] } };
	};
}

test("actual Sitemap collection output contains only published + public_approved entries and never Project/draft rows", async () => {
	const calls = [];
	const loader = createLoader({ calls });
	const endpoint = createSitemapCollectionEndpoint({
		getSiteSettings: async () => ({ url: "https://www.example.test" }),
		loader,
		runtime: resolveModuleRuntime(),
	});
	const response = await endpoint({
		params: { collection: "products" },
		url: new URL("https://internal.example.test/sitemap-products.xml"),
	});
	assert.equal(response.status, 200);
	assert.match(response.headers.get("Content-Type") ?? "", /application\/xml/);
	const xml = await response.text();
	assert.match(xml, /<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/);
	assert.ok(xml.includes("<loc>https://www.example.test/products/product-ok/</loc>"));
	assert.ok(xml.includes("<loc>https://www.example.test/en/products/en-product/</loc>"));
	assert.equal(xml.includes("/en/products/product-ok/"), false, "fallback row must not duplicate into en Sitemap");
	for (const forbidden of [
		"pending-product",
		"prohibited-product",
		"draft-product",
		"facility-product",
		"projects",
	]) {
		assert.equal(xml.includes(forbidden), false, `${forbidden} must not appear in Sitemap`);
	}
	assert.equal(calls.some((call) => call.collection === "projects"), false);
	assert.equal(calls.every((call) => call.filter.status === "published"), true);
	assert.equal(
		calls
			.filter((call) => call.collection === "products")
			.every((call) => call.filter.where.public_claim_status === "public_approved"),
		true,
	);

	// A collection with only pending/prohibited rows produces no Sitemap document.
	const casesResponse = await endpoint({
		params: { collection: "cases" },
		url: new URL("https://internal.example.test/sitemap-cases.xml"),
	});
	assert.equal(casesResponse.status, 404);
	const casesXml = await casesResponse.text();
	assert.equal(casesXml.includes("<url>"), false);

	// Project requests are rejected before any query runs.
	let projectLoaderCalls = 0;
	const projectEndpoint = createSitemapCollectionEndpoint({
		getSiteSettings: async () => ({ url: "https://www.example.test" }),
		loader: async () => {
			projectLoaderCalls += 1;
			return { entries: [], cacheHint: { tags: [] } };
		},
	});
	const projectResponse = await projectEndpoint({
		params: { collection: "projects" },
		url: new URL("https://internal.example.test/sitemap-projects.xml"),
	});
	assert.equal(projectResponse.status, 404);
	assert.equal(projectLoaderCalls, 0);
});

test("Sitemap index only lists collections with eligible public entries and never Projects", async () => {
	const calls = [];
	const endpoint = createSitemapIndexEndpoint({
		getSiteSettings: async () => ({ url: "https://www.example.test" }),
		loader: createLoader({ calls }),
		runtime: resolveModuleRuntime(),
	});
	const response = await endpoint({
		params: {},
		url: new URL("https://internal.example.test/sitemap.xml"),
	});
	assert.equal(response.status, 200);
	const xml = await response.text();
	assert.ok(xml.includes("<loc>https://www.example.test/sitemap-products.xml</loc>"));
	assert.ok(xml.includes("<loc>https://www.example.test/sitemap-posts.xml</loc>"));
	assert.equal(xml.includes("sitemap-cases.xml"), false, "pending/prohibited-only collection must be omitted");
	assert.equal(xml.includes("projects"), false);
	assert.ok(xml.includes("<lastmod>2026-12-18T11:00:00.000Z</lastmod>"));
	assert.equal(calls.some((call) => call.collection === "projects"), false);
});

test("Sitemap runtime defense independently rejects raw pending/prohibited/draft rows and Project collection", async () => {
	const rawEntries = [approvedZh, pendingZh, prohibitedZh, draftZh, approvedEn];
	const entries = await collectPublicSitemapEntries({
		collection: "products",
		locales: ["zh-cn", "en"],
		queryExecutor: async () => ({ entries: rawEntries, cacheHint: { tags: [] } }),
	});
	assert.deepEqual(
		entries.map((entry) => entry.path),
		["/en/products/en-product/", "/products/product-ok/"],
	);
	assert.equal(entries.some((entry) => entry.path.includes("pending")), false);
	assert.equal(entries.some((entry) => entry.path.includes("prohibited")), false);
	assert.equal(entries.some((entry) => entry.path.includes("draft")), false);

	let loaderCalls = 0;
	const projectEntries = await collectPublicSitemapEntries({
		collection: "projects",
		locales: ["zh-cn"],
		loader: async () => {
			loaderCalls += 1;
			return { entries: [approvedZh], cacheHint: { tags: [] } };
		},
	});
	assert.deepEqual(projectEntries, []);
	assert.equal(loaderCalls, 0);
});
