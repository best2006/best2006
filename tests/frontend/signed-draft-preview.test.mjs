import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { relative } from "node:path";
import test from "node:test";
import {
	generatePreviewToken,
	runWithContext,
	verifyPreviewToken,
} from "emdash";
import {
	applySignedDraftCachePolicy,
	decorateSignedDraftData,
	ensureSignedDraftMediaLabel,
	loadSignedDraftEntry,
	readPreparedSignedDraftPreview,
	resolveSignedDraftPreviewMeta,
} from "../../src/components/content/signed-draft-preview.ts";
import {
	executePublicListQuery,
	loadPublicCenterEntry,
	runPublicSearch,
} from "../../src/components/content/public-query.ts";
import { collectPublicSitemapEntries } from "../../src/components/seo/sitemap.ts";
import { resolveModuleRuntime } from "../../src/theme/module-visibility.ts";
import {
	elementsNamed,
	parseAstro,
	renderAstroComponent,
} from "./astro-semantics.mjs";
import { listFiles, makeEntry, PROJECT_ROOT, readText } from "./helpers.mjs";

const FIXED_NOTICE = "演示草稿 / AI 示意内容，未经企业核验，禁止公开";
const DRAFT_PRODUCT = makeEntry("draft-product", {
	id: "01DRAFTPRODUCT000000000000",
	slug: "draft-product",
	status: "draft",
	public_claim_status: "pending_verification",
	content_origin: "demo_draft",
	primary_module: "general",
	locale: "zh-cn",
	title: "演示草稿产品",
	main_images: [
		{
			image: {
				id: "media-1",
				src: "/media/draft-product.jpg",
				alt: "展台主视觉",
				width: 1200,
				height: 800,
			},
			alt: "展台主视觉",
			caption: "表面工艺示意",
		},
	],
	detail_images: [],
	body: [
		{
			_type: "image",
			asset: { id: "media-2", src: "/media/draft-body.jpg" },
			alt: "正文图片",
		},
	],
});
const PUBLIC_PRODUCT = makeEntry("public-product", {
	id: "01PUBLICPRODUCT00000000000",
	slug: "public-product",
	status: "published",
	public_claim_status: "public_approved",
	content_origin: "enterprise_authored",
	primary_module: "general",
	locale: "zh-cn",
	title: "公开产品",
});

test("signed draft loader requires EmDash request context and matching preview entry", async () => {
	let readerCalls = 0;
	const reader = async () => {
		readerCalls += 1;
		return { entry: DRAFT_PRODUCT, isPreview: true, cacheHint: { tags: [] } };
	};

	const anonymous = await loadSignedDraftEntry(
		{ collection: "products", slug: "draft-product", locale: "zh-cn" },
		{ readContext: () => undefined, readEntry: reader },
	);
	assert.equal(anonymous, null, "anonymous requests must not render a draft");
	assert.equal(readerCalls, 0, "anonymous requests must not reach preview draft reads");

	const wrongCollection = await loadSignedDraftEntry(
		{ collection: "products", slug: "draft-product", locale: "zh-cn" },
		{
			readContext: () => ({ preview: { collection: "cases", id: "01CASE" } }),
			readEntry: reader,
		},
	);
	assert.equal(wrongCollection, null);
	assert.equal(readerCalls, 0);

	const active = await runWithContext(
		{
			editMode: false,
			preview: {
				collection: "products",
				id: "01DRAFTPRODUCT000000000000",
			},
		},
		() =>
			loadSignedDraftEntry(
				{ collection: "products", slug: "draft-product", locale: "zh-cn" },
				{
					readEntry: async (collection, slug, options) => {
						assert.equal(collection, "products");
						assert.equal(slug, "draft-product");
						assert.equal(options.locale, "zh-cn");
						return {
							entry: DRAFT_PRODUCT,
							isPreview: true,
							cacheHint: { tags: ["products", "products:draft-product"] },
						};
					},
				},
			),
	);
	assert.equal(active?.entry.id, "draft-product");
	assert.equal(active?.entry.data.id, "01DRAFTPRODUCT000000000000");
	assert.equal(active?.meta.contentOrigin, "demo_draft");
	assert.equal(active?.meta.mediaLabel, "AI 示意");
	assert.deepEqual(active?.cacheHint?.tags, ["products", "products:draft-product"]);

	const mismatchedEntry = await loadSignedDraftEntry(
		{ collection: "products", slug: "draft-product", locale: "zh-cn" },
		{
			readContext: () => ({
				preview: { collection: "products", id: "01ANOTHERPRODUCT0000000000" },
			}),
			readEntry: async () => ({
				entry: null,
				isPreview: true,
				cacheHint: { tags: [] },
			}),
		},
	);
	assert.equal(mismatchedEntry, null, "a mismatched signed entry must remain unavailable");

	const publicFallback = await loadSignedDraftEntry(
		{ collection: "products", slug: "public-product", locale: "zh-cn" },
		{
			readContext: () => ({
				preview: { collection: "products", id: "01DRAFTPRODUCT000000000000" },
			}),
			readEntry: async () => ({
				entry: PUBLIC_PRODUCT,
				isPreview: false,
				cacheHint: { tags: [] },
			}),
		},
	);
	assert.equal(publicFallback, null, "non-preview results must use the normal public page path");
});

test("signed draft loader independently requires the requested slug and preview entry identity", async () => {
	const previewContext = {
		preview: {
			collection: "products",
			id: "01DRAFTPRODUCT000000000000",
		},
	};
	const prefixedIdEntry = makeEntry("en/draft-product", {
		...DRAFT_PRODUCT.data,
		locale: "en",
	});

	const wrongSlug = await loadSignedDraftEntry(
		{ collection: "products", slug: "other-product", locale: "zh-cn" },
		{
			readContext: () => previewContext,
			readEntry: async () => ({
				entry: DRAFT_PRODUCT,
				isPreview: true,
				cacheHint: { tags: [] },
			}),
		},
	);
	assert.equal(wrongSlug, null, "an entry for a different requested slug must stay 404");

	const wrongEntryId = await loadSignedDraftEntry(
		{ collection: "products", slug: "draft-product", locale: "zh-cn" },
		{
			readContext: () => ({
				preview: {
					collection: "products",
					id: "01ANOTHERPRODUCT0000000000",
				},
			}),
			readEntry: async () => ({
				entry: DRAFT_PRODUCT,
				isPreview: true,
				cacheHint: { tags: [] },
			}),
		},
	);
	assert.equal(wrongEntryId, null, "a signed token for another entry must stay 404");

	const entryIdFallback = await loadSignedDraftEntry(
		{ collection: "products", slug: "draft-product", locale: "en" },
		{
			readContext: () => ({
				preview: { collection: "products", id: "en/draft-product" },
			}),
			readEntry: async () => ({
				entry: prefixedIdEntry,
				isPreview: true,
				cacheHint: { tags: [] },
			}),
		},
	);
	assert.equal(entryIdFallback, null, "ContentEntry.id is a slug and must not authorize");

	const routeSlugFallback = await loadSignedDraftEntry(
		{ collection: "products", slug: "draft-product", locale: "en" },
		{
			readContext: () => ({
				preview: { collection: "products", id: "draft-product" },
			}),
			readEntry: async () => ({
				entry: prefixedIdEntry,
				isPreview: true,
				cacheHint: { tags: [] },
			}),
		},
	);
	assert.equal(routeSlugFallback, null, "the route slug must not authorize a preview");

	const missingDatabaseId = await loadSignedDraftEntry(
		{ collection: "products", slug: "draft-product", locale: "zh-cn" },
		{
			readContext: () => previewContext,
			readEntry: async () => ({
				entry: makeEntry("draft-product", { ...DRAFT_PRODUCT.data, id: undefined }),
				isPreview: true,
				cacheHint: { tags: [] },
			}),
		},
	);
	assert.equal(missingDatabaseId, null, "a missing entry.data.id cannot authorize a preview");

	const nullEntry = await loadSignedDraftEntry(
		{ collection: "products", slug: "draft-product", locale: "zh-cn" },
		{
			readContext: () => previewContext,
			readEntry: async () => ({
				entry: null,
				isPreview: true,
				cacheHint: { tags: [] },
			}),
		},
	);
	assert.equal(nullEntry, null, "preview context plus a null entry must stay 404");
});

test("tampered or expired preview tokens cannot produce a verified frontend preview context", async () => {
	const secret = randomBytes(32).toString("hex");
	const contentId = `products:${DRAFT_PRODUCT.data.id}`;
	const validToken = await generatePreviewToken({
		contentId,
		expiresIn: "1h",
		secret,
	});
	const valid = await verifyPreviewToken({ token: validToken, secret });
	assert.equal(valid.valid, true);

	const [payload, signature] = validToken.split(".");
	const tamperedSignature = `${signature[0] === "A" ? "B" : "A"}${signature.slice(1)}`;
	const tampered = await verifyPreviewToken({
		token: `${payload}.${tamperedSignature}`,
		secret,
	});
	assert.equal(tampered.valid, false);

	const expiredToken = await generatePreviewToken({
		contentId,
		expiresIn: -1,
		secret,
	});
	const expired = await verifyPreviewToken({ token: expiredToken, secret });
	assert.equal(expired.valid, false);
	assert.equal(expired.error, "expired");

	let readerCalls = 0;
	for (const verification of [tampered, expired]) {
		assert.equal(verification.valid, false);
		const result = await runWithContext({ editMode: false }, () =>
			loadSignedDraftEntry(
				{ collection: "products", slug: "draft-product", locale: "zh-cn" },
				{
					readEntry: async () => {
						readerCalls += 1;
						return {
							entry: DRAFT_PRODUCT,
							isPreview: true,
							cacheHint: { tags: [] },
						};
					},
				},
			),
		);
		assert.equal(
			result,
			null,
			"middleware leaves invalid or expired tokens without a preview context",
		);
	}
	assert.equal(readerCalls, 0, "unverified contexts must not reach draft entry reads");

	const middlewareSource = readText(
		"node_modules/emdash/src/astro/middleware/request-context.ts",
	);
	assert.match(
		middlewareSource,
		/verifyPreviewToken\(\{ url, secret: previewSecret \}\)/,
	);
	assert.match(
		middlewareSource,
		/result\.valid \? parseContentId\(result\.payload\.cid\) : undefined/,
	);
});

test("anonymous detail lookup keeps draft-only content as a real 404 not-found state", async () => {
	const lookup = await loadPublicCenterEntry({
		centerId: "products",
		slug: "draft-product",
		locale: "zh-cn",
		runtime: resolveModuleRuntime(),
		entryReader: async () => ({
			entry: DRAFT_PRODUCT,
			isPreview: false,
			cacheHint: { tags: [] },
		}),
	});
	assert.equal(lookup.status, "not-found");
	assert.equal(lookup.entry, undefined);

	const previewResultFromPublicReader = await loadPublicCenterEntry({
		centerId: "products",
		slug: "draft-product",
		locale: "zh-cn",
		runtime: resolveModuleRuntime(),
		entryReader: async () => ({
			entry: DRAFT_PRODUCT,
			isPreview: true,
			cacheHint: { tags: [] },
		}),
	});
	assert.equal(previewResultFromPublicReader.status, "not-found");
	assert.equal(previewResultFromPublicReader.entry, undefined);
});

test("signed draft render decorates content_origin media labels without mutating fixture data", async () => {
	const meta = resolveSignedDraftPreviewMeta(DRAFT_PRODUCT.data);
	const decorated = decorateSignedDraftData(DRAFT_PRODUCT.data, meta.mediaLabel);

	assert.equal(DRAFT_PRODUCT.data.main_images[0].alt, "展台主视觉");
	assert.equal(DRAFT_PRODUCT.data.main_images[0].caption, "表面工艺示意");
	assert.equal(DRAFT_PRODUCT.data.body[0].alt, "正文图片");

	assert.match(decorated.main_images[0].alt, /AI 示意/);
	assert.match(decorated.main_images[0].caption, /AI 示意/);
	assert.match(decorated.main_images[0].image.alt, /AI 示意/);
	assert.match(decorated.body[0].alt, /AI 示意/);
	assert.match(decorated.body[0].caption, /AI 示意/);
	assert.equal(
		ensureSignedDraftMediaLabel("AI 示意：展台主视觉", "AI 示意"),
		"AI 示意：展台主视觉",
		"an existing AI illustration label must not be duplicated",
	);

	const noticeHtml = await renderAstroComponent(
		"src/components/content/SignedDraftNotice.astro",
		{
			contentOrigin: meta.contentOrigin,
			contentOriginLabel: meta.contentOriginLabel,
			mediaLabel: meta.mediaLabel,
			mediaDisclaimer: meta.mediaDisclaimer,
		},
	);
	assert.ok(noticeHtml.includes(FIXED_NOTICE));
	assert.match(noticeHtml, /data-signed-draft-notice/);
	assert.match(noticeHtml, /data-signed-draft-origin="demo_draft"/);
	assert.match(noticeHtml, /data-signed-draft-media-label="AI 示意"/);
	assert.match(noticeHtml, /DEMO 示例草稿（demo_draft）/);
	assert.match(noticeHtml, /图片 alt\/caption 已按内容来源标注/);
	assert.match(noticeHtml, /不得作为加工、施工或安全依据/);
	assert.match(noticeHtml, /lang="zh-CN"/);
	assert.match(noticeHtml, /dir="ltr"/);
	assert.equal(noticeHtml.includes("preview-banner"), false);
	assert.equal(noticeHtml.includes("PreviewBanner"), false);
});

test("anonymous list, search, and Sitemap exclude draft records", async () => {
	const runtime = resolveModuleRuntime();
	const list = await executePublicListQuery({
		centerId: "products",
		locale: "zh-cn",
		searchParams: new URLSearchParams(),
		runtime,
		loader: async () => ({
			entries: [DRAFT_PRODUCT, PUBLIC_PRODUCT],
			cacheHint: { tags: ["products"] },
		}),
	});
	assert.equal(list.status, "ready");
	assert.deepEqual(
		list.entries.map((entry) => entry.data.slug),
		["public-product"],
		"list queries must drop draft rows even if a lower layer returns them",
	);

	const search = await runPublicSearch({
		query: "产品",
		locale: "zh-cn",
		runtime,
		search: async () => ({
			items: [
				{ collection: "products", id: DRAFT_PRODUCT.data.id, slug: "draft-product" },
				{ collection: "products", id: PUBLIC_PRODUCT.data.id, slug: "public-product" },
			],
		}),
		entryReader: async (_collection, slug) => ({
			entry: slug === "draft-product" ? DRAFT_PRODUCT : PUBLIC_PRODUCT,
			isPreview: false,
			cacheHint: { tags: [] },
		}),
	});
	assert.equal(search.status, "ready");
	assert.deepEqual(
		search.items.map((item) => item.slug),
		["public-product"],
		"search must verify every candidate and reject draft rows",
	);

	const sitemap = await collectPublicSitemapEntries({
		collection: "products",
		locales: ["zh-cn"],
		runtime,
		queryExecutor: async () => ({
			entries: [DRAFT_PRODUCT, PUBLIC_PRODUCT],
			cacheHint: { tags: ["products"] },
		}),
	});
	assert.deepEqual(
		sitemap.map((entry) => entry.path),
		["/products/public-product/"],
		"Sitemap output must never contain a draft-only route",
	);
});

test("signed draft cache policy disables route caching only for an active signed preview", () => {
	const calls = [];
	const cache = { set: (value) => calls.push(value) };
	applySignedDraftCachePolicy(cache, null);
	assert.deepEqual(calls, []);

	const state = {
		collection: "products",
		entry: DRAFT_PRODUCT,
		meta: resolveSignedDraftPreviewMeta(DRAFT_PRODUCT.data),
	};
	applySignedDraftCachePolicy(cache, state);
	assert.deepEqual(calls, [false]);
	assert.equal(readPreparedSignedDraftPreview({}), null);
	assert.equal(
		readPreparedSignedDraftPreview({ signedDraftPreview: state }),
		state,
	);
});

test("signed preview short-circuits public entry, relation, and taxonomy content loaders", () => {
	const preflight = readText("src/components/content/route-preflight.ts");
	const routeStart = preflight.indexOf("export async function prepareContentCenterDetailRoute");
	const routeEnd = preflight.indexOf("/**\n * Preflight list/archive routes", routeStart);
	assert.ok(routeStart >= 0 && routeEnd > routeStart);
	const route = preflight.slice(routeStart, routeEnd);
	assert.equal([...route.matchAll(/loadSignedDraftEntry\(/g)].length, 1);
	assert.equal([...route.matchAll(/await loadCommercialEntry\(/g)].length, 1);
	const previewCall = route.indexOf("previewModule.loadSignedDraftEntry(");
	const publicFallback = route.indexOf("if (!lookup)");
	const publicEntryCall = route.indexOf("await loadCommercialEntry(");
	assert.ok(
		previewCall >= 0 && previewCall < publicFallback && publicFallback < publicEntryCall,
		"signed preview lookup must run first and public entry lookup must be guarded by !lookup",
	);
	assert.match(
		route,
		/if \(preview\) \{[\s\S]*?lookup = \{[\s\S]*?applySignedDraftCachePolicy\([\s\S]*?\}\s*\}\s*if \(!lookup\) \{/,
	);

	const detailPage = readText("src/layouts/ContentCenterDetailPage.astro");
	assert.match(
		detailPage,
		/const related =\s*signedDraftPreview === null && entry && lookup\.status === "ready" && publicSlug\s*\? await loadCommercialRelations\([\s\S]*?: \{ groups: \[\], cacheTags: \[\], hadReadError: false \};/,
	);
	assert.match(
		detailPage,
		/let taxonomyTerms: TaxonomyTerm\[\] = \[\];\s*if \(entry && signedDraftPreview === null\) \{[\s\S]*?await loadCommercialTermsForEntries\(/,
	);
	assert.equal([...detailPage.matchAll(/await loadCommercialRelations\(/g)].length, 1);
	assert.equal([...detailPage.matchAll(/await loadCommercialTermsForEntries\(/g)].length, 1);
});

test("signed draft preview is compile-time opt-in and wired after route preflight", () => {
	const helper = readText("src/components/content/signed-draft-preview.ts");
	assert.match(helper, /getRequestContext/);
	assert.match(helper, /getEmDashEntry/);
	assert.match(helper, /result\.isPreview/);
	assert.doesNotMatch(helper, /verifyPreviewToken|searchParams\.get\(["']_preview["']\)|crypto\.subtle/i);
	assert.doesNotMatch(helper, /PreviewBanner|preview-fixtures|PREVIEW_FIXTURE_ENABLED/);

	const preflight = readText("src/components/content/route-preflight.ts");
	assert.match(preflight, /import\.meta\.env\.PUBLIC_SIGNED_DRAFT_PREVIEW === "1"/);
	assert.match(preflight, /await import\("\.\/signed-draft-preview\.ts"\)/);
	assert.match(preflight, /loadSignedDraftEntry\(/);
	assert.match(preflight, /applySignedDraftCachePolicy\(/);
	assert.match(preflight, /lookup\.status === "error"[\s\S]*: 404/);

	const detailPage = readText("src/layouts/ContentCenterDetailPage.astro");
	assert.match(detailPage, /import\.meta\.env\.PUBLIC_SIGNED_DRAFT_PREVIEW === "1"/);
	assert.match(detailPage, /decorateSignedDraftData\(/);
	assert.match(detailPage, /<SignedDraftNotice/);
	assert.match(detailPage, /jsonLd=\{signedDraftPreview \? null : jsonLd\}/);
	assert.match(detailPage, /noCache=\{noCache\}/);
	assert.doesNotMatch(detailPage, /PreviewBanner|preview-fixtures/);

	const base = readText("src/layouts/Base.astro");
	assert.match(base, /const indexExposureSuppressed = jsonLd === null;/);
	assert.match(
		base,
		/indexExposureSuppressed \? \([\s\S]*<meta name="robots" content="noindex, nofollow" \/>[\s\S]*\) : \([\s\S]*<EmDashHead page=\{pageCtx\} \/>/,
	);
	const baseAst = parseAstro("src/layouts/Base.astro");
	assert.equal(elementsNamed(baseAst, "EmDashHead").length, 1);
});

test("X-Robots-Tag is emitted only by the signed draft preview suppression path", () => {
	const base = readText("src/layouts/Base.astro");
	assert.match(
		base,
		/if \([\s\S]*?import\.meta\.env\.PUBLIC_SIGNED_DRAFT_PREVIEW === "1"[\s\S]*?indexExposureSuppressed[\s\S]*?\) \{[\s\S]*?Astro\.response\.headers\.set\(\s*"X-Robots-Tag",\s*"noindex, nofollow",?\s*\);[\s\S]*?\}/,
	);
	assert.match(
		readText("src/layouts/ContentCenterDetailPage.astro"),
		/jsonLd=\{signedDraftPreview \? null : jsonLd\}/,
	);

	const frontendFiles = listFiles("src").filter((file) => /\.(astro|ts|mjs|js)$/.test(file));
	const relativeFrontendFiles = frontendFiles.map((file) =>
		relative(PROJECT_ROOT, file).replaceAll("\\", "/"),
	);
	const xRobotsFiles = relativeFrontendFiles.filter((file) =>
		readText(file).includes("X-Robots-Tag"),
	);
	assert.deepEqual(xRobotsFiles, ["src/layouts/Base.astro"]);
	const nullJsonLdFiles = listFiles("src", ".astro")
		.map((file) => relative(PROJECT_ROOT, file).replaceAll("\\", "/"))
		.filter((file) => !file.startsWith("src/pages/api/"))
		.filter((file) => /jsonLd=\{null\}/.test(readText(file)));
	assert.deepEqual(
		nullJsonLdFiles,
		[],
		"only ContentCenterDetailPage's conditional signedDraftPreview branch may pass null",
	);
});
