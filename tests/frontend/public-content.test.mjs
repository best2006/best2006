import assert from "node:assert/strict";
import test from "node:test";
import { makeEntry, readJson, readText } from "./helpers.mjs";
import {
	PUBLIC_COLLECTIONS,
	LOCALES,
} from "../../src/lib/emdash/types.ts";
import { localizedPath } from "../../src/lib/emdash/locales.ts";
import {
	buildAttributeRows,
} from "../../src/components/content/attributes.ts";
import {
	NEVER_RENDER_FIELDS,
	toPublicCard,
	toPublicSearchSummary,
} from "../../src/components/content/card.ts";
import {
	buildListQueryString,
	executePublicListQuery,
	loadPublicCenterEntry,
	loadPublicRelations,
	parseContentCenterQuery,
	runPublicSearch,
} from "../../src/components/content/public-query.ts";
import {
	normalizeRepeaterImages,
	normalizeTextRepeater,
	selectProductCover,
} from "../../src/components/content/repeater.ts";
import {
	isSafePublicSlug,
	normalizePublicSlug,
	publicEntryPath,
	publicEntrySlug,
	publicInquirySubjectRef,
	starterTaxonomyPath,
} from "../../src/components/content/routing.ts";
import { buildStructuredData } from "../../src/components/seo/structured-data.ts";
import {
	FORMAL_MODULE_IDS,
} from "../../src/lib/content/module-state.ts";
import {
	assertFormalModuleConfig,
	filterEntriesForCenter,
	isCenterVisible,
	isEntryVisibleForCenter,
	resolveModuleRuntime,
	visibleModuleIds,
} from "../../src/theme/module-visibility.ts";

function media(id = "media-1") {
	return {
		id,
		src: `/media/${id}.webp`,
		provider: "r2",
		filename: `${id}.webp`,
		mimeType: "image/webp",
		width: 1200,
		height: 800,
		alt: `alt-${id}`,
		caption: `caption-${id}`,
		focalX: 0.5,
		focalY: 0.5,
		meta: { source: "media-library" },
	};
}

function disabledSiteModules() {
	return {
		defaults: Object.fromEntries(
			FORMAL_MODULE_IDS.map((id) => [
				id,
				{ enabled: false, capabilityVerified: false, publicClaimAllowed: false },
			]),
		),
	};
}

test("public list query consumes only published public-approved entries and strips private fields", async () => {
	const publicOk = makeEntry("product-ok", {
		id: "01PUBLIC",
		status: "published",
		public_claim_status: "public_approved",
		title: "Public Product",
		excerpt: "Public excerpt",
		primary_module: "storefront",
		material: "aluminum",
		model_no: "M-1",
		project: "project-secret-id",
		evidence_refs: ["evidence-secret"],
		source_owner: "owner-secret",
		reviewer: "reviewer-secret",
		authorization_scope: "scope-secret",
		certifications: ["ce"],
		main_images: [{ image: media("main-1"), alt: "Main", caption: "Main cap" }],
		detail_images: [{ image: media("detail-1"), alt: "", caption: "" }],
	});
	const generalOk = makeEntry("product-general", {
		status: "published",
		public_claim_status: "public_approved",
		title: "General",
		primary_module: "general",
	});
	const draft = makeEntry("product-draft", {
		status: "draft",
		public_claim_status: "public_approved",
		title: "Draft secret",
		primary_module: "storefront",
	});
	const pending = makeEntry("product-pending", {
		status: "published",
		public_claim_status: "pending_verification",
		title: "Pending secret",
		primary_module: "storefront",
	});
	const prohibited = makeEntry("product-prohibited", {
		status: "published",
		public_claim_status: "prohibited",
		title: "Prohibited secret",
		primary_module: "storefront",
	});
	const disabledModule = makeEntry("product-disabled-module", {
		status: "published",
		public_claim_status: "public_approved",
		title: "Facility",
		primary_module: "facility",
	});

	let receivedFilter = null;
	const loader = async (_collection, filter) => {
		receivedFilter = filter;
		return {
			entries: [publicOk, generalOk, draft, pending, prohibited, disabledModule],
			cacheHint: { tags: ["content:products"] },
			nextCursor: "cursor-2",
			hasMore: true,
		};
	};
	const runtime = resolveModuleRuntime();
	const result = await executePublicListQuery({
		centerId: "products",
		locale: "zh-cn",
		searchParams: new URLSearchParams(),
		runtime,
		loader,
	});

	assert.equal(result.status, "ready");
	assert.deepEqual(
		result.entries.map((entry) => entry.id),
		["product-ok", "product-general"],
	);
	assert.equal(receivedFilter.status, "published");
	assert.equal(receivedFilter.where.public_claim_status, "public_approved");
	assert.ok(receivedFilter.where.primary_module.includes("general"));
	assert.ok(receivedFilter.where.primary_module.includes("storefront"));
	assert.equal(receivedFilter.where.primary_module.includes("facility"), false);
	assert.equal(result.nextCursor, "cursor-2");
	assert.equal(result.hasMore, true);

	const card = toPublicCard(publicOk, "products");
	const serializedCard = JSON.stringify(card);
	assert.equal(serializedCard.includes("project-secret-id"), false);
	assert.equal(serializedCard.includes("evidence-secret"), false);
	assert.equal(serializedCard.includes("owner-secret"), false);
	assert.equal(serializedCard.includes("reviewer-secret"), false);
	assert.equal(card.media?.id, "main-1");
	assert.equal(card.media?.provider, "r2");
	assert.equal(card.media?.width, 1200);
	assert.equal(Object.keys(card).includes("evidence_refs"), false);

	const attributes = buildAttributeRows(publicOk.data, "products");
	const attributeJson = JSON.stringify(attributes);
	assert.equal(attributeJson.includes("project-secret-id"), false);
	assert.equal(attributeJson.includes("evidence-secret"), false);
	assert.equal(attributeJson.includes("owner-secret"), false);
	assert.equal(attributeJson.includes("scope-secret"), false);
	assert.equal(attributeJson.includes('"key":"certifications"'), false);
	for (const row of attributes) {
		assert.equal(NEVER_RENDER_FIELDS.has(row.key), false);
	}
	assert.ok(attributes.some((row) => row.key === "material"));

	// Module filtering hides disabled-module content without mutating the source array.
	const original = [publicOk, disabledModule];
	const filtered = filterEntriesForCenter(original, (entry) => entry.data, "products", runtime);
	assert.deepEqual(filtered.map((entry) => entry.id), ["product-ok"]);
	assert.equal(original.length, 2);
	assert.equal(isEntryVisibleForCenter({ primary_module: "facility" }, "products", runtime), false);
	assert.equal(isEntryVisibleForCenter({ primary_module: "general" }, "products", runtime), true);
});

test("public slugs accept safe snake_case taxonomy terms and still reject paths, ULIDs, encoded separators, and illegal characters", () => {
	for (const valid of [
		"preview-product-a",
		"survey_design",
		"installation_delivery",
		"storefront_signage_letters",
		"engineering_delivery",
		"a_b-c",
		"123_abc",
	]) {
		assert.equal(normalizePublicSlug(valid), valid, `${valid} must remain a valid public slug`);
		assert.equal(isSafePublicSlug(valid), true);
	}

	for (const invalid of [
		"",
		"../survey_design",
		"survey/design",
		"survey\\design",
		"survey%2Fdesign",
		"survey%5Cdesign",
		"survey%00design",
		"survey design",
		"-survey_design",
		"survey_design-",
		"_survey_design",
		"survey_design_",
		"survey__design",
		"survey--design",
		"survey_-design",
		"Survey_Design",
		"01ARZ3NDEKTSV4RRFFQ69G5FAV",
		"01arz3ndektsv4rrffq69g5fav",
		"not.a.slug",
	]) {
		assert.equal(normalizePublicSlug(invalid), null, `${invalid} must be rejected`);
		assert.equal(isSafePublicSlug(invalid), false);
	}

	assert.equal(starterTaxonomyPath("category", "survey_design", "zh-cn"), "/category/survey_design/");
	assert.equal(
		publicEntryPath("products", { data: { slug: "snake_case_product" } }, "en"),
		"/en/products/snake_case_product/",
	);
});

test("public entry, references, and search paths reject Project/draft/preview data and private fields", async () => {
	const runtime = resolveModuleRuntime();

	const publicEntry = makeEntry("case-ok", {
		id: "01CASE",
		status: "published",
		public_claim_status: "public_approved",
		title: "Public case",
		primary_module: "storefront",
		project: "project-secret",
		evidence_refs: ["secret-evidence"],
	});
	let readerCalls = 0;
	const approved = await loadPublicCenterEntry({
		centerId: "cases",
		slug: "case-ok",
		locale: "zh-cn",
		runtime,
		entryReader: async () => {
			readerCalls += 1;
			return { entry: publicEntry, isPreview: false, cacheHint: { tags: ["content:cases"] } };
		},
	});
	assert.equal(approved.status, "ready");
	assert.equal(readerCalls, 1);

	for (const candidate of [
		makeEntry("case-draft", {
			status: "draft",
			public_claim_status: "public_approved",
			title: "Draft",
		}),
		makeEntry("case-pending", {
			status: "published",
			public_claim_status: "pending_verification",
			title: "Pending",
		}),
	]) {
		const result = await loadPublicCenterEntry({
			centerId: "cases",
			slug: "case-draft",
			locale: "zh-cn",
			runtime,
			entryReader: async () => ({ entry: candidate, isPreview: false, cacheHint: { tags: [] } }),
		});
		assert.equal(result.status, "not-found");
	}
	const preview = await loadPublicCenterEntry({
		centerId: "cases",
		slug: "case-preview",
		locale: "zh-cn",
		runtime,
		entryReader: async () => ({ entry: publicEntry, isPreview: true, cacheHint: { tags: [] } }),
	});
	assert.equal(preview.status, "not-found");

	let unsafeReaderCalls = 0;
	const unsafeSlug = await loadPublicCenterEntry({
		centerId: "cases",
		slug: "01UPPERDATABASEULID",
		locale: "zh-cn",
		runtime,
		entryReader: async () => {
			unsafeReaderCalls += 1;
			return { entry: publicEntry, isPreview: false, cacheHint: { tags: [] } };
		},
	});
	assert.equal(unsafeSlug.status, "not-found");
	assert.equal(unsafeReaderCalls, 0);
	await assert.rejects(
		() => loadPublicCenterEntry({ centerId: "projects", slug: "p", locale: "zh-cn" }),
		RangeError,
	);

	const relationFields = [];
	const relations = await loadPublicRelations({
		centerId: "cases",
		entryId: "case-ok",
		locale: "zh-cn",
		runtime,
		referencesReader: async (_collection, _id, field) => {
			relationFields.push(field);
			return {
				entries: [
					makeEntry("related-ok", {
						status: "published",
						public_claim_status: "public_approved",
						title: "Related ok",
						primary_module: "storefront",
					}),
					makeEntry("related-draft", {
						status: "draft",
						public_claim_status: "public_approved",
						title: "Related draft",
					}),
				],
				cacheHint: { tags: ["content:related"] },
			};
		},
	});
	assert.deepEqual(relationFields, ["related_cases"]);
	assert.equal(relationFields.includes("project"), false);
	assert.equal(relations.groups.length, 1);
	assert.deepEqual(relations.groups[0].entries.map((entry) => entry.id), ["related-ok"]);
	assert.deepEqual(relations.cacheTags, ["content:related"]);

	let searchOptions = null;
	const verifiedCalls = [];
	const searchResult = await runPublicSearch({
		query: "facade",
		locale: "en",
		runtime,
		search: async (_query, options) => {
			searchOptions = options;
			return {
				items: [
					{ collection: "projects", id: "project-secret", slug: "project-secret" },
					{ collection: "products", id: "01PRODUCT", slug: "product-ok" },
					{ collection: "products", id: "01DRAFT", slug: "product-draft" },
					{ collection: "cases", id: "01PENDING", slug: "case-pending" },
					{ collection: "posts", id: "01POST", slug: "hello-world" },
				],
				nextCursor: "search-next",
			};
		},
		entryReader: async (collection, slug) => {
			verifiedCalls.push(`${collection}:${slug}`);
			if (collection === "projects") {
				throw new Error("project reader must never be called");
			}
			if (collection === "products" && slug === "product-ok") {
				return {
					entry: makeEntry("product-ok", {
						status: "published",
						public_claim_status: "public_approved",
						title: "Public product",
						excerpt: "Safe excerpt",
						project: "hidden-project-id",
						evidence_refs: ["hidden-evidence"],
					}),
					isPreview: false,
					cacheHint: { tags: ["content:products"] },
				};
			}
			if (collection === "products") {
				return {
					entry: makeEntry("product-draft", {
						status: "draft",
						public_claim_status: "public_approved",
						title: "Draft",
					}),
					isPreview: false,
					cacheHint: { tags: [] },
				};
			}
			if (collection === "cases") {
				return {
					entry: makeEntry("case-pending", {
						status: "published",
						public_claim_status: "pending_verification",
						title: "Pending",
					}),
					isPreview: false,
					cacheHint: { tags: [] },
				};
			}
			return {
				entry: makeEntry("hello-world", {
					status: "published",
					title: "Hello",
					excerpt: "Post excerpt",
					featured_image: media("post-image"),
				}),
				isPreview: false,
				fallbackLocale: "zh-cn",
				cacheHint: { tags: [] },
			};
		},
	});
	assert.deepEqual(searchOptions.collections, PUBLIC_COLLECTIONS);
	assert.equal(searchOptions.collections.includes("projects"), false);
	assert.equal(searchOptions.status, "published");
	assert.equal(searchOptions.locale, "en");
	assert.equal(verifiedCalls.some((call) => call.startsWith("projects:")), false);
	assert.equal(searchResult.status, "ready");
	assert.deepEqual(searchResult.items.map((item) => item.href), ["/en/products/product-ok/", "/en/posts/hello-world/"]);
	assert.equal(
		searchResult.items.find((item) => item.collection === "posts").fallbackLocale,
		"zh-cn",
	);
	assert.equal(searchResult.nextCursor, "search-next");
	const serializedSearch = JSON.stringify(searchResult);
	assert.equal(serializedSearch.includes("hidden-project-id"), false);
	assert.equal(serializedSearch.includes("hidden-evidence"), false);

	const failedSearch = await runPublicSearch({
		query: "test",
		locale: "en",
		search: async () => {
			throw new Error("search backend down");
		},
	});
	assert.equal(failedSearch.status, "error");
});

test("Repeater galleries enforce 1-4 / 1-10 limits, preserve MediaValue semantics, and handle empty/error states", () => {
	const shared = media("shared");
	const mainFour = Array.from({ length: 4 }, (_, index) => ({
		image: { ...shared, id: `main-${index + 1}`, src: `/media/main-${index + 1}.jpg` },
		alt: `Alt ${index + 1}`,
		caption: `Caption ${index + 1}`,
	}));
	const main = normalizeRepeaterImages(mainFour, "main_images");
	assert.equal(main.state, "ready");
	assert.equal(main.items.length, 4);
	assert.equal(main.items[0].image.provider, "r2");
	assert.equal(main.items[0].image.width, 1200);
	assert.equal(main.items[0].image.focalX, 0.5);
	assert.equal(main.items[0].image.meta.source, "media-library");
	assert.equal(main.items[0].alt, "Alt 1");
	assert.equal("alt" in main.items[0].image, true); // It came from the original MediaValue, not synthesized.

	const mainFive = normalizeRepeaterImages([...mainFour, { image: media("main-5") }], "main_images");
	assert.equal(mainFive.state, "limited");
	assert.equal(mainFive.items.length, 4);
	assert.equal(mainFive.overflow, 1);

	const detailTen = normalizeRepeaterImages(
		Array.from({ length: 10 }, (_, index) => ({ image: media(`detail-${index + 1}`) })),
		"detail_images",
	);
	assert.equal(detailTen.state, "ready");
	assert.equal(detailTen.items.length, 10);
	assert.equal(detailTen.belowMinimum, false);
	const emptyDetail = normalizeRepeaterImages([], "detail_images");
	assert.equal(emptyDetail.state, "empty");
	assert.equal(emptyDetail.belowMinimum, true);

	const detailEleven = normalizeRepeaterImages(
		Array.from({ length: 11 }, (_, index) => ({ image: media(`detail-${index + 1}`) })),
		"detail_images",
	);
	assert.equal(detailEleven.state, "limited");
	assert.equal(detailEleven.items.length, 10);
	assert.equal(detailEleven.overflow, 1);

	const emptyMain = normalizeRepeaterImages([], "main_images");
	assert.equal(emptyMain.state, "empty");
	assert.equal(emptyMain.belowMinimum, true);
	assert.equal(normalizeRepeaterImages(null, "detail_images").state, "empty");

	const invalid = normalizeRepeaterImages(
		[
			{ image: { src: "/only-src.jpg", alt: "not allowed" } },
			{ image: { id: "" } },
			{ image: { id: "provider-only", provider: "cloudflare-images" } },
			"not-a-row",
		],
		"main_images",
	);
	assert.equal(invalid.state, "ready");
	assert.equal(invalid.rejected, 3);
	assert.equal(invalid.items.length, 1);
	assert.equal(invalid.items[0].image.id, "provider-only");
	assert.equal(invalid.items[0].image.src, undefined);
	const allInvalid = normalizeRepeaterImages([{ image: { src: "/x" } }], "main_images");
	assert.equal(allInvalid.state, "error");
	assert.equal(allInvalid.items.length, 0);
	assert.equal(normalizeRepeaterImages("bad", "main_images").state, "error");

	const legacyCover = media("cover");
	assert.equal(selectProductCover({ main_images: mainFour, cover: legacyCover })?.id, "main-1");
	assert.equal(
		selectProductCover({ main_images: [], cover: legacyCover }),
		null,
		"products no longer use the removed separate cover field",
	);
	const textRows = normalizeTextRepeater(
		[{ component_label: " A ", component_note: " note ", secret: "hidden" }],
		["component_label", "component_note"],
		20,
	);
	assert.deepEqual(textRows, [{ keys: { component_label: "A", component_note: "note" } }]);
});

test("locale-prefixed entry.id never double-prefixes list, search, canonical, JSON-LD, subjectRef, or Starter URLs", async () => {
	const prefixed = makeEntry("en/product-ok", {
		id: "01PRODUCTULID",
		slug: "product-ok",
		status: "published",
		public_claim_status: "public_approved",
		title: "Prefixed product",
		excerpt: "Public summary",
		primary_module: "storefront",
		locale: "en",
		cover: media("prefixed-product"),
	});
	assert.equal(publicEntrySlug(prefixed), "product-ok");
	assert.equal(
		publicEntrySlug({ id: "es/different-id", data: { slug: "product-ok" } }),
		"product-ok",
		"validated data.slug must win over a locale-prefixed entry.id",
	);
	const card = toPublicCard(prefixed, "products");
	assert.equal(card.slug, "product-ok");
	assert.equal(card.title, "Prefixed product");

	for (const locale of LOCALES) {
		const expected = localizedPath(locale, "/products/product-ok/");
		const localePrefixed = {
			...prefixed,
			id: locale === "zh-cn" ? "product-ok" : `${locale}/product-ok`,
		};
		assert.equal(publicEntryPath("products", localePrefixed, locale), expected);
		assert.equal(expected.includes(`/${locale}/${locale}/`), false);

		// The same bare slug is used when data.slug is absent and entry.id is prefixed.
		assert.equal(
			publicEntryPath(
				"products",
				{ id: locale === "zh-cn" ? "product-ok" : `${locale}/product-ok`, data: {} },
				locale,
			),
			expected,
		);

		const jsonLd = buildStructuredData({
			type: "product",
			url: publicEntryPath("products", localePrefixed, locale),
			name: "Prefixed product",
		});
		assert.equal(jsonLd.url, expected);
		assert.equal(jsonLd["@id"], `${expected}#product`);

		assert.deepEqual(publicInquirySubjectRef("products", localePrefixed), {
			collection: "products",
			id: "product-ok",
		});
	}

	let searchReaderSlug = null;
	const search = await runPublicSearch({
		query: "prefixed",
		locale: "en",
		runtime: resolveModuleRuntime(),
		search: async () => ({
			items: [{ collection: "products", id: "en/product-ok", slug: null }],
		}),
		entryReader: async (_collection, slug) => {
			searchReaderSlug = slug;
			return { entry: prefixed, isPreview: false, cacheHint: { tags: [] } };
		},
	});
	assert.equal(searchReaderSlug, "product-ok");
	assert.equal(search.status, "ready");
	assert.equal(search.items[0].slug, "product-ok");
	assert.equal(search.items[0].href, "/en/products/product-ok/");

	let relatedEntryId = null;
	await loadPublicRelations({
		centerId: "products",
		entryId: publicEntrySlug(prefixed),
		locale: "en",
		runtime: resolveModuleRuntime(),
		referencesReader: async (_collection, id) => {
			relatedEntryId = id;
			return { entries: [], cacheHint: { tags: [] } };
		},
	});
	assert.equal(relatedEntryId, "product-ok");

	const starterPost = makeEntry("es/hello-world", {
		id: "01POSTULID",
		slug: "hello-world",
		status: "published",
		title: "Hello",
		locale: "es",
	});
	for (const locale of LOCALES) {
		assert.equal(
			publicEntryPath("posts", starterPost, locale),
			localizedPath(locale, "/posts/hello-world/"),
		);
		assert.equal(
			starterTaxonomyPath("tag", "launch", locale),
			localizedPath(locale, "/tag/launch/"),
		);
		assert.equal(
			starterTaxonomyPath("category", "news", locale),
			localizedPath(locale, "/category/news/"),
		);
	}
	assert.equal(publicEntryPath("projects", prefixed, "en"), null);
	assert.equal(publicEntryPath("products", prefixed, "zh-cn"), "/products/product-ok/");

	// Final page wiring: the actual layouts/pages consume the tested helpers.
	assert.match(
		readText("src/components/content/ContentCard.astro"),
		/publicEntryPath\(centerId, entry, locale\)/,
	);
	assert.match(
		readText("src/layouts/ContentCenterListPage.astro"),
		/publicEntryPath\(centerId, entry, locale\)/,
	);
	assert.match(
		readText("src/components/content/public-query.ts"),
		/publicEntryPath\(candidate\.collection, verified\.entry, options\.locale\)/,
	);
	const detailSource = readText("src/layouts/ContentCenterDetailPage.astro");
	assert.match(detailSource, /publicEntryPath\(centerId, entry, renderedLocale\)/);
	assert.match(detailSource, /entryId: publicSlug/);
	assert.match(detailSource, /publicInquirySubjectRef\(centerId, entry\)/);
	for (const file of [
		"src/pages/posts/index.astro",
		"src/pages/posts/[slug].astro",
		"src/pages/tag/[slug].astro",
		"src/pages/category/[slug].astro",
	]) {
		const source = readText(file);
		assert.match(source, /publicEntryPath|starterTaxonomyPath/, `${file} must use bare-slug URL helpers`);
	}
	for (const file of ["src/pages/about.astro", "src/pages/privacy.astro"]) {
		assert.match(readText(file), /publicEntrySlug\(entry\)/, `${file} contentRef must use bare slug`);
	}
});

test("invalid filters are ignored safely, pagination is normalized, and empty/error/disabled states remain explicit", async () => {
	const params = new URLSearchParams([
		["filter.material", "aluminum"],
		["filter.warranty_months", "12"],
		["filter.power_watt.gte", "10"],
		["filter.power_watt.lte", "100"],
		["filter.evidence_refs", "secret"],
		["filter.project", "project-secret"],
		["filter.primary_module", "facility"],
		["filter.material.extra", "bad"],
		["filter.material.toLowerCase", "aluminum"],
		["filter.material", "aluminum"],
		["filter.material.other", "bad"],
		["filter.material", "notreal"],
		["filter.warranty_months.gte", "12.5"],
		["skin", "china"],
		["material", "glass-clean"],
		["mode", "dark"],
		["sort", "invalid"],
		["cursor", "bad cursor"],
	]);
	// URLSearchParams keeps repeated keys; the parser must validate each value and
	// retain only the valid material value.
	params.append("filter.material", "wood");
	const parsed = parseContentCenterQuery("products", params, resolveModuleRuntime());
	assert.equal(parsed.where.material, "wood");
	assert.deepEqual(parsed.where.power_watt, { gte: "10", lte: "100" });
	assert.equal("evidence_refs" in parsed.where, false);
	assert.equal("project" in parsed.where, false);
	assert.equal(parsed.where.primary_module.includes("facility"), false);
	assert.equal(parsed.invalidFilters.some((item) => item.key === "filter.evidence_refs"), true);
	assert.equal(parsed.invalidFilters.some((item) => item.reason === "module_not_enabled"), true);
	assert.equal(parsed.invalidFilters.some((item) => item.reason === "invalid_sort"), true);
	assert.equal(parsed.invalidFilters.some((item) => item.reason === "invalid_cursor"), true);
	assert.equal(parsed.invalidFilters.some((item) => item.reason === "invalid_range"), true);
	assert.deepEqual(parsed.ignoredVisualParams, ["skin", "material", "mode"]);
	assert.equal(parsed.hasActiveFilters, true);

	const normalized = buildListQueryString(parsed, "next-cursor");
	assert.ok(normalized.startsWith("?"));
	assert.match(normalized, /filter\.material=wood/);
	assert.equal((normalized.match(/filter\.material=/g) ?? []).length, 1);
	assert.match(normalized, /filter\.power_watt\.gte=10/);
	assert.match(normalized, /cursor=next-cursor/);
	assert.equal(normalized.includes("skin="), false);
	assert.equal(normalized.includes("evidence_refs"), false);
	assert.equal(normalized.includes("project"), false);

	const inverseRange = parseContentCenterQuery(
		"products",
		new URLSearchParams([
			["filter.power_watt.gte", "200"],
			["filter.power_watt.lte", "10"],
		]),
		resolveModuleRuntime(),
	);
	assert.equal("power_watt" in inverseRange.where, false);
	assert.equal(inverseRange.invalidFilters.some((item) => item.reason === "invalid_range"), true);

	let forwardedCursor = null;
	const page = await executePublicListQuery({
		centerId: "products",
		locale: "zh-cn",
		searchParams: new URLSearchParams("cursor=next-page"),
		runtime: resolveModuleRuntime(),
		loader: async (_collection, filter) => {
			forwardedCursor = filter.cursor;
			return {
				entries: [
					makeEntry("approved", {
						status: "published",
						public_claim_status: "public_approved",
						title: "Approved",
						primary_module: "general",
					}),
				],
				cacheHint: { tags: [] },
				nextCursor: "cursor-3",
			};
		},
	});
	assert.equal(forwardedCursor, "next-page");
	assert.equal(page.nextCursor, "cursor-3");

	const empty = await executePublicListQuery({
		centerId: "products",
		locale: "zh-cn",
		searchParams: new URLSearchParams(),
		runtime: resolveModuleRuntime(),
		loader: async () => ({ entries: [], cacheHint: { tags: [] } }),
	});
	assert.equal(empty.status, "empty");

	const loaderError = await executePublicListQuery({
		centerId: "products",
		locale: "zh-cn",
		searchParams: new URLSearchParams(),
		runtime: resolveModuleRuntime(),
		loader: async () => ({ entries: [], cacheHint: { tags: [] }, error: new Error("D1 unavailable") }),
	});
	assert.equal(loaderError.status, "error");

	const thrown = await executePublicListQuery({
		centerId: "products",
		locale: "zh-cn",
		searchParams: new URLSearchParams(),
		runtime: resolveModuleRuntime(),
		loader: async () => {
			throw new Error("boom");
		},
	});
	assert.equal(thrown.status, "error");

	// All modules off: center is hidden, loader is never called, data/config are preserved.
	const sourceModules = readJson("site-config/modules.json");
	const closedRuntime = resolveModuleRuntime(disabledSiteModules());
	assert.equal(isCenterVisible("products", closedRuntime), false);
	assert.deepEqual(visibleModuleIds(closedRuntime), []);
	let closedLoaderCalls = 0;
	const disabledResult = await executePublicListQuery({
		centerId: "products",
		locale: "zh-cn",
		searchParams: new URLSearchParams(),
		runtime: closedRuntime,
		loader: async () => {
			closedLoaderCalls += 1;
			return { entries: [], cacheHint: { tags: [] } };
		},
	});
	assert.equal(disabledResult.status, "disabled");
	assert.equal(closedLoaderCalls, 0);
	assert.equal(Object.keys(sourceModules.defaults).length, 10);
	assert.equal(Object.keys(sourceModules.defaults).includes("outdoor-facility"), false);
	assert.equal(assertFormalModuleConfig().ok, true);

	// Demo/formal module keys match the industry pack and contain no legacy aliases.
	const pack = readJson("industry-packs/advertising/pack.json");
	assert.deepEqual(
		pack.modules.map((module) => module.id),
		["storefront", "letters", "lightbox", "wayfinding", "facility", "printing", "landscape", "metal", "display", "site-pack"],
	);
	for (const legacy of ["outdoor-facility", "metal-facade", "digital-display"]) {
		assert.equal(Object.keys(sourceModules.defaults).includes(legacy), false);
		assert.equal(pack.modules.some((module) => module.id === legacy), false);
	}
});

test("knowledge article shortcut covers all professional types and search can be scoped to one collection", async () => {
	const parsed = parseContentCenterQuery(
		"knowledge",
		new URLSearchParams([["filter.article_type", "article"]]),
		resolveModuleRuntime(),
	);
	assert.ok(Array.isArray(parsed.where.article_type));
	assert.equal(parsed.where.article_type.includes("faq_explain"), false);
	assert.equal(parsed.where.article_type.includes("selection_guide"), true);
	assert.equal(parsed.invalidFilters.length, 0);
	assert.match(buildListQueryString(parsed), /filter\.article_type=article/);

	const faq = parseContentCenterQuery(
		"knowledge",
		new URLSearchParams([["filter.article_type", "faq_explain"]]),
		resolveModuleRuntime(),
	);
	assert.equal(faq.where.article_type, "faq_explain");
	assert.equal(faq.invalidFilters.length, 0);

	let scopedSearchOptions = null;
	const readerCalls = [];
	const scopedResult = await runPublicSearch({
		query: "facade",
		locale: "en",
		collections: ["products"],
		runtime: resolveModuleRuntime(),
		search: async (_query, options) => {
			scopedSearchOptions = options;
			return {
				items: [
					{ collection: "products", id: "01PRODUCT", slug: "product-ok" },
					{ collection: "posts", id: "01POST", slug: "hello-world" },
				],
			};
		},
		entryReader: async (collection, slug) => {
			readerCalls.push(`${collection}:${slug}`);
			return {
				entry: makeEntry("product-ok", {
					status: "published",
					public_claim_status: "public_approved",
					title: "Scoped product",
				}),
				isPreview: false,
				cacheHint: { tags: [] },
			};
		},
	});
	assert.deepEqual(scopedSearchOptions.collections, ["products"]);
	assert.deepEqual(readerCalls, ["products:product-ok"]);
	assert.equal(scopedResult.status, "ready");
	assert.deepEqual(scopedResult.items.map((item) => item.collection), ["products"]);
});
