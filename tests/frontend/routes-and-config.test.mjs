import assert from "node:assert/strict";
import { posix as pathPosix } from "node:path";
import test from "node:test";
import {
	fileExists,
	listFiles,
	projectPath,
	readJson,
	readText,
} from "./helpers.mjs";
import {
	PUBLIC_CACHE_TTL,
	PUBLIC_ROUTE_PATHS,
	buildPublicRouteRules,
	isPrivateRoutePath,
} from "../../src/theme/route-rules.mjs";

const routesMapping = readJson("industry-packs/advertising/mappings/routes.json");
const componentsMapping = readJson("industry-packs/advertising/mappings/components.json");

function relativePagePath(urlPattern) {
	const clean = urlPattern.replace(/^\/+|\/+$/g, "");
	const segments = clean.split("/");
	const last = segments.at(-1);
	if (last === "[slug]" || last?.startsWith("[")) {
		segments[segments.length - 1] = `${last}.astro`;
		return `src/pages/${segments.join("/")}`;
	}
	return `src/pages/${segments.join("/")}/index.astro`;
}

function routeSourceFor(relativeFile) {
	return readText(relativeFile);
}

const BACKEND_OWNED_PAGE_FILES = Object.freeze(["src/pages/api/inquiry.ts"]);

const FIXED_FRONTEND_PAGE_FILES = Object.freeze([
	"src/pages/index.astro",
	"src/pages/about.astro",
	"src/pages/contact.astro",
	"src/pages/privacy.astro",
	"src/pages/search.astro",
	"src/pages/404.astro",
]);

const STARTER_PRESERVED_PAGE_FILES = Object.freeze([
	"src/pages/[slug].astro",
	"src/pages/posts/index.astro",
	"src/pages/posts/[slug].astro",
	"src/pages/category/[slug].astro",
	"src/pages/tag/[slug].astro",
]);

// Authorized by COORD-03 for B-02: real public Sitemap endpoints owned by FE.
const FRONTEND_SEO_ENDPOINT_FILES = Object.freeze([
	"src/pages/sitemap.xml.ts",
	"src/pages/sitemap-[collection].xml.ts",
]);

const allowedContentCenterPageFiles = new Set();
for (const center of routesMapping.contentCenterRoutes) {
	allowedContentCenterPageFiles.add(relativePagePath(center.list));
	allowedContentCenterPageFiles.add(relativePagePath(center.detail));
	for (const taxonomyRoute of center.taxonomyRoutes) {
		allowedContentCenterPageFiles.add(relativePagePath(taxonomyRoute.list));
	}
}

const ALLOWED_FRONTEND_PAGE_FILES = new Set([
	...FIXED_FRONTEND_PAGE_FILES,
	...STARTER_PRESERVED_PAGE_FILES,
	...allowedContentCenterPageFiles,
]);

// Astro's fallback map is one-hop. To support the frozen two-hop contract
// es/ru/ar -> en -> zh-cn, /en/** top-level mirrors point to the same existing
// FE pages; /es, /ru, and /ar are then generated as fallback routes by Astro.
const LOCALE_MIRROR_SOURCE_FILES = [
	...FIXED_FRONTEND_PAGE_FILES.filter((file) => !file.endsWith("/404.astro")),
	...STARTER_PRESERVED_PAGE_FILES,
	...allowedContentCenterPageFiles,
].sort();
const LOCALE_MIRROR_FILES = new Map(
	LOCALE_MIRROR_SOURCE_FILES.map((source) => [
		source.replace("src/pages/", "src/pages/en/"),
		source,
	]),
);

function normalizeProjectFile(absoluteFile) {
	const root = projectPath("").replaceAll("\\", "/");
	const normalized = absoluteFile.replaceAll("\\", "/");
	return normalized.startsWith(`${root}/`) ? normalized.slice(root.length + 1) : normalized;
}

function collectPageFiles(extension) {
	return listFiles("src/pages", extension).map(normalizeProjectFile);
}

function classifyPageFile(file) {
	const normalized = file.replaceAll("\\", "/").replace(/^\/+/, "");
	if (BACKEND_OWNED_PAGE_FILES.includes(normalized)) return "backend-owned";
	if (normalized.startsWith("src/pages/api/")) return "backend-api";
	if (STARTER_PRESERVED_PAGE_FILES.includes(normalized)) return "frontend-starter-preserved";
	if (FRONTEND_SEO_ENDPOINT_FILES.includes(normalized)) return "frontend-seo-endpoint";
	if (LOCALE_MIRROR_FILES.has(normalized)) return "frontend-locale-mirror";
	if (ALLOWED_FRONTEND_PAGE_FILES.has(normalized)) return "frontend";
	if (/^src\/pages\/(?:\.\.\.|\[\.\.\.)/.test(normalized)) return "forbidden-catchall";
	if (/(?:^|\/)projects(?:\/|$)/.test(normalized)) return "forbidden-project";
	return "unexpected";
}

function validateFrontendRouteOwnership(files) {
	const normalized = [...new Set(files.map((file) => file.replaceAll("\\", "/")))];
	const frontendFiles = normalized.filter((file) => !file.startsWith("src/pages/api/"));
	const unexpected = frontendFiles.filter((file) => {
		const kind = classifyPageFile(file);
		return (
			kind !== "frontend" &&
			kind !== "frontend-starter-preserved" &&
			kind !== "frontend-seo-endpoint" &&
			kind !== "frontend-locale-mirror"
		);
	});
	const forbidden = frontendFiles.filter((file) => {
		const kind = classifyPageFile(file);
		return kind === "forbidden-catchall" || kind === "forbidden-project";
	});
	const backendOwnedPresent = normalized.filter((file) => BACKEND_OWNED_PAGE_FILES.includes(file));
	const ignoredBackendFiles = normalized.filter((file) => file.startsWith("src/pages/api/"));
	return {
		ok: unexpected.length === 0 && forbidden.length === 0,
		frontendFiles,
		unexpected,
		forbidden,
		backendOwnedPresent,
		ignoredBackendFiles,
	};
}

test("five explicit content-center route families exist and match backend route mappings", () => {
	assert.equal(routesMapping.contentCenterRoutes.length, 5);
	assert.deepEqual(routesMapping.projectRoutes, []);

	for (const center of routesMapping.contentCenterRoutes) {
		const listFile = relativePagePath(center.list);
		const detailFile = relativePagePath(center.detail);
		assert.ok(fileExists(listFile), `missing list route ${listFile}`);
		assert.ok(fileExists(detailFile), `missing detail route ${detailFile}`);

		const listSource = routeSourceFor(listFile);
		assert.match(listSource, /ContentCenterListPage/);
		assert.match(listSource, new RegExp(`centerId="${center.center}"`));
		const detailSource = routeSourceFor(detailFile);
		assert.match(detailSource, /ContentCenterDetailPage/);
		assert.match(detailSource, new RegExp(`centerId="${center.collection}"`));

		for (const taxonomyRoute of center.taxonomyRoutes) {
			const taxonomyFile = relativePagePath(taxonomyRoute.list);
			assert.ok(fileExists(taxonomyFile), `missing taxonomy route ${taxonomyFile}`);
			const source = routeSourceFor(taxonomyFile);
			assert.match(source, /ContentCenterListPage/);
			assert.match(source, new RegExp(`centerId="${center.center}"`));
			assert.match(source, new RegExp(`taxonomyName="${taxonomyRoute.taxonomy}"`));
			assert.match(
				source,
				taxonomyRoute.taxonomy === "tag"
					? /archiveType="tag"/
					: /archiveType="category"/,
			);
		}
	}

	const forbidden = routesMapping.forbiddenRoutePatterns.map((entry) => entry.pattern);
	assert.ok(forbidden.includes("/projects"));
	assert.ok(forbidden.includes("/[[...slug]]"));
});

test("FE runtime routes match the VER-01 routes.manifest.json plan without claiming backend ownership", () => {
	assert.ok(fileExists("src/industry/routes.manifest.json"));
	const manifest = readJson("src/industry/routes.manifest.json");
	assert.equal(manifest.schemaVersion, 1);
	assert.equal(manifest.packId, "advertising");
	assert.equal(manifest.packVersion, "1.0.0");
	assert.match(manifest.ownership.runtimePages, /FE-01/);
	assert.equal(manifest.ownership.verOwnerOutputs.includes("src/industry/routes.manifest.json"), true);
	assert.equal(manifest.explicitRoutes.length, 20);
	assert.deepEqual(manifest.checks.catchAllRoutes, []);
	assert.deepEqual(manifest.checks.projectRoutes, []);
	assert.deepEqual(manifest.checks.routeConflicts, []);
	assert.equal(manifest.checks.valid, true);

	const manifestValidPaths = new Set(manifest.validPaths);
	const backendPaths = new Set(
		routesMapping.contentCenterRoutes.flatMap((center) => [
			center.list,
			center.detail,
			...center.taxonomyRoutes.map((route) => route.list),
		]),
	);
	assert.deepEqual(manifestValidPaths, backendPaths);

	for (const route of manifest.explicitRoutes) {
		assert.equal(route.targetOwner, "FE-01");
		assert.match(route.targetFile, /^src\/pages\//);
		assert.equal(route.targetFile.startsWith("src/pages/api/"), false);
		assert.equal(route.targetFile.includes("/projects"), false);
		assert.ok(fileExists(route.targetFile), `manifest target missing: ${route.targetFile}`);
	}
});

test("public pages contain no /projects route, no root catch-all, and do not overwrite Starter routes", () => {
	const pageFiles = [
		...collectPageFiles(".astro"),
		...collectPageFiles(".ts"),
	];
	const ownership = validateFrontendRouteOwnership(pageFiles);
	assert.equal(ownership.ok, true, `unexpected frontend route files: ${ownership.unexpected.join(", ")}`);
	assert.equal(ownership.forbidden.length, 0);
	assert.equal(ownership.frontendFiles.includes("src/pages/api/inquiry.ts"), false);
	assert.ok(BACKEND_OWNED_PAGE_FILES.includes("src/pages/api/inquiry.ts"));

	assert.equal(
		pageFiles.some((file) => /src\/pages\/(?:\.\.\.|\[\.\.\.)/.test(file)),
		false,
		"root-level rest/catch-all page must not exist",
	);
	assert.equal(
		pageFiles.some((file) => /(?:^|\/)projects(?:\/|$)/.test(file)),
		false,
		"/projects route must not exist",
	);

	// Existing Starter dynamic [slug] route remains the only root dynamic page.
	const rootAstro = listFiles("src/pages", ".astro")
		.filter((absolute) => absolute.replaceAll("\\", "/").split("/src/pages/")[1]?.split("/").length === 1)
		.map((absolute) => absolute.replaceAll("\\", "/").split("/src/pages/")[1]);
	const rootDynamic = rootAstro.filter((name) => name.includes("["));
	assert.deepEqual(rootDynamic, ["[slug].astro"]);
	assert.match(readText("src/pages/[slug].astro"), /getEmDashEntry\("pages"/);
	assert.equal(readText("src/pages/[slug].astro").includes("projects"), false);

	// Reserved Starter files are present and keep their expected Starter behavior.
	for (const [file, marker] of [
		["src/pages/posts/index.astro", 'getEmDashCollection("posts"'],
		["src/pages/posts/[slug].astro", 'getEmDashEntry("posts"'],
		["src/pages/category/[slug].astro", 'getTaxonomyTermsWithCacheHint("category"'],
		["src/pages/tag/[slug].astro", 'getTaxonomyTermsWithCacheHint("tag"'],
	]) {
		assert.ok(fileExists(file), `${file} must remain`);
		assert.ok(readText(file).includes(marker), `${file} should retain its Starter implementation`);
	}

	// No public page source references the internal Project collection.
	for (const file of listFiles("src/pages", ".astro")) {
		assert.equal(readText(file).includes('"projects"'), false, `unexpected projects reference in ${file}`);
	}
});

test("site-config contains the eight non-secret default/allow-list files only", () => {
	const requiredFiles = [
		"site-config/theme.json",
		"site-config/locales.json",
		"site-config/modules.json",
		"site-config/navigation.json",
		"site-config/media-delivery.json",
		"site-config/brand.json",
		"site-config/seo.json",
		"site-config/social-accounts.json",
	];
	const forbiddenKey = /secret|password|api[_-]?key|access[_-]?token|client[_-]?secret/i;
	const seenKeys = [];
	const visitKeys = (value) => {
		if (Array.isArray(value)) {
			for (const item of value) visitKeys(item);
			return;
		}
		if (!value || typeof value !== "object") return;
		for (const [key, child] of Object.entries(value)) {
			seenKeys.push(key);
			visitKeys(child);
		}
	};
	for (const file of requiredFiles) {
		assert.ok(fileExists(file), `missing ${file}`);
		const config = readJson(file);
		assert.equal(typeof config, "object");
		visitKeys(config);
	}
	assert.deepEqual(seenKeys.filter((key) => forbiddenKey.test(key)), []);

	const brand = readJson("site-config/brand.json");
	assert.match(brand.status, /placeholder/);
	assert.deepEqual(brand.contact, {
		email: "",
		phone: "028-85809729",
		address: "成都市双流区东升街道三强南路二段138、140、142号一层",
		serviceHours: "周一至周日 09:00–18:00",
	});
	const social = readJson("site-config/social-accounts.json");
	assert.match(social.status, /placeholder/);
	assert.deepEqual(social.accounts, []);
	const media = readJson("site-config/media-delivery.json");
	assert.equal(media.globalBaseUrl, null);
	assert.equal(media.chinaBaseUrl, null);
	assert.equal(media.privateEvidence.publicCdnAllowed, false);
	const navigation = readJson("site-config/navigation.json");
	assert.equal(navigation.primary.some((item) => item.center === "projects"), false);
	assert.ok(navigation.primary.some((item) => item.labelKey === "nav.products"));
	assert.ok(navigation.footerGroups.every((group) => group.items.every((item) => item.labelKey.startsWith("nav."))));
});

test("backend-owned /api/inquiry presence does not change FE route ownership or create a public Project route", () => {
	const existingFiles = [
		...collectPageFiles(".astro"),
		...collectPageFiles(".ts"),
	];
	// Regression: simulate a completed BE-02 endpoint even if it is not on disk yet.
	const simulatedFiles = [...new Set([...existingFiles, "src/pages/api/inquiry.ts"])];
	const ownership = validateFrontendRouteOwnership(simulatedFiles);

	assert.equal(ownership.ok, true);
	assert.deepEqual(ownership.unexpected, []);
	assert.deepEqual(ownership.forbidden, []);
	assert.deepEqual(ownership.backendOwnedPresent, ["src/pages/api/inquiry.ts"]);
	assert.ok(ownership.ignoredBackendFiles.includes("src/pages/api/inquiry.ts"));
	assert.equal(ownership.frontendFiles.includes("src/pages/api/inquiry.ts"), false);
	assert.equal(classifyPageFile("src/pages/api/inquiry.ts"), "backend-owned");
	assert.equal(classifyPageFile("src/pages/projects/index.astro"), "forbidden-project");
	assert.equal(classifyPageFile("src/pages/[...path].astro"), "forbidden-catchall");

	// All FE-owned route files must be explicitly allowed content centers,
	// fixed pages, the five preserved Starter route files, or the two
	// COORD-03-authorized Sitemap endpoints.
	assert.ok(
		ownership.frontendFiles.every((file) => {
			const kind = classifyPageFile(file);
			return (
				kind === "frontend" ||
				kind === "frontend-starter-preserved" ||
				kind === "frontend-seo-endpoint" ||
				kind === "frontend-locale-mirror"
			);
		}),
	);
});

test("FE-owned Sitemap endpoints are the only non-page system route files and override native injection", () => {
	for (const file of FRONTEND_SEO_ENDPOINT_FILES) {
		assert.ok(fileExists(file), `missing Sitemap endpoint ${file}`);
		const source = readText(file);
		assert.match(source, /createSitemap(?:Index|Collection)Endpoint/);
		assert.match(source, /export const prerender = false/);
	}
	// EmDash 1.8.0 skips injecting native Sitemap routes when these exact
	// host routes exist (node_modules/emdash/src/astro/integration/routes.ts).
	const integrationSource = readText("node_modules/emdash/src/astro/integration/routes.ts");
	assert.match(integrationSource, /hasUserDefinedPublicRoute\(options\.srcDir, "sitemap\.xml"\)/);
	assert.match(
		integrationSource,
		/hasUserDefinedPublicRoute\(options\.srcDir, "sitemap-\[collection\]\.xml"\)/,
	);
});

test("B-04 /en top-level mirrors are one-to-one with existing FE routes and add no logical route", () => {
	assert.equal(LOCALE_MIRROR_FILES.size, 30);
	for (const [mirror, source] of LOCALE_MIRROR_FILES) {
		assert.ok(fileExists(source), `missing mirror source ${source}`);
		assert.ok(fileExists(mirror), `missing /en mirror ${mirror}`);
		const relativeImport = pathPosix.relative(pathPosix.dirname(mirror), source);
		const mirrorSource = readText(mirror);
		assert.match(
			mirrorSource,
			new RegExp(`import Page from "${relativeImport.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}";`),
			`${mirror} must render its existing FE source ${source}`,
		);
		assert.match(mirrorSource, /<Page(?:\s+preflight=\{preflight\})?\s*\/>/);
		if (/^src\/pages\/en\/(?:products|services|solutions|cases|knowledge)\//.test(mirror)) {
			assert.match(mirrorSource, /applyContentCenterResponseStatus\(Astro, preflight\.status\)/);
			assert.match(mirrorSource, /<Page\s+preflight=\{preflight\}\s*\/>/);
		}
	}
	assert.equal([...LOCALE_MIRROR_FILES.keys()].some((file) => file.includes("projects")), false);
	assert.equal([...LOCALE_MIRROR_FILES.keys()].some((file) => file.includes("404")), false);
	// No /es, /ru, /ar route directories: those remain Astro fallback routes.
	for (const locale of ["es", "ru", "ar"]) {
		assert.equal(
			collectPageFiles(".astro").some((file) => file.startsWith(`src/pages/${locale}/`)),
			false,
			`${locale} must be served by Astro fallback routes`,
		);
	}
});

test("industry component mapping has real Astro component files and complete MediaValue rendering", () => {
	const mappedComponentNames = new Set();
	for (const mapping of componentsMapping.entityMappings) {
		for (const value of Object.values(mapping.components)) {
			const name = String(value).replace(/\(.*$/, "");
			if (/^[A-Z][A-Za-z0-9]+$/.test(name)) mappedComponentNames.add(name);
		}
	}
	const required = [
		"ContentCard",
		"RepeaterGallery",
		"AttributeTable",
		"PortableTextBody",
		"RelatedContent",
		"VerificationBadge",
		"MediaFigure",
		"ConditionList",
		"CtaBlock",
		"RepeaterSteps",
		"TextSection",
		"SourceList",
	];
	for (const name of required) {
		assert.ok(mappedComponentNames.has(name), `${name} must be represented in components.json`);
		assert.ok(fileExists(`src/components/content/${name}.astro`), `missing ${name}.astro`);
	}
	assert.match(readText("src/components/content/RepeaterGallery.astro"), /<Image[\s\S]*image=\{item\.image\}/);
	assert.match(readText("src/components/content/MediaFigure.astro"), /<Image[\s\S]*image=\{media\}/);
	assert.match(readText("src/components/content/PortableTextBody.astro"), /import \{[^}]*PortableText/);
	assert.match(readText("src/components/content/ContentBlocks.astro"), /import \{[^}]*Blocks/);

	for (const file of [
		"src/components/content/RepeaterGallery.astro",
		"src/components/content/MediaFigure.astro",
		"src/components/content/ContentCard.astro",
	]) {
		const source = readText(file);
		assert.equal(/<(?:img|Image)[^>]*(?:src|image)=\{\{\s*src/.test(source), false, `${file} must not construct {src, alt}`);
	}

	// Generic shell components must not hard-code the Advertising industry identity.
	for (const file of [
		"src/layouts/Base.astro",
		"src/components/navigation/Header.astro",
		"src/components/navigation/Footer.astro",
	]) {
		const source = readText(file);
		assert.equal(source.includes("广告与广告工程"), false, `${file} hard-codes an industry name`);
		assert.equal(/advertising/i.test(source), false, `${file} hard-codes advertising`);
	}
});

test("astro.config.mjs preserves official integrations and adds only i18n plus official Route Cache", () => {
	const source = readText("astro.config.mjs");
	assert.match(source, /import \{ cacheCloudflare \} from "@astrojs\/cloudflare\/cache";/);
	assert.equal(source.includes('from "@astrojs/cloudflare"') && /cacheCloudflare[^;]*from "@astrojs\/cloudflare";/.test(source), false);
	assert.match(source, /output:\s*"server"/);
	assert.match(source, /adapter:\s*cloudflare\(\)/);
	assert.match(source, /react\(\)/);
	assert.match(source, /d1\(\{\s*binding:\s*"DB",\s*session:\s*"disabled",\s*coalesce:\s*false\s*\}\)/);
	assert.match(source, /r2\(\{\s*binding:\s*"MEDIA"\s*\}\)/);
	assert.match(source, /image:\s*\{/);
	assert.match(source, /devToolbar:\s*\{\s*enabled:\s*false\s*\}/);
	assert.match(source, /cache:\s*\{\s*provider:\s*cacheCloudflare\(\),\s*\}/);
	assert.match(source, /routeRules:\s*buildPublicRouteRules\(\)/);
	assert.match(source, /locales:\s*\["zh-cn",\s*"en",\s*"es",\s*"ru",\s*"ar"\]/);
	assert.match(source, /defaultLocale:\s*"zh-cn"/);
	assert.match(source, /prefixDefaultLocale:\s*false/);
	assert.equal(/prefixDefaultLocale:\s*true/.test(source), false);
	assert.match(source, /fallbackType:\s*"rewrite"/);

	const rules = buildPublicRouteRules();
	const keys = Object.keys(rules);
	assert.ok(keys.includes("/products"));
	assert.ok(keys.includes("/products/[slug]"));
	assert.ok(keys.includes("/en/products"));
	assert.ok(keys.includes("/ar/knowledge/tag/[slug]"));
	for (const [pattern, rule] of Object.entries(rules)) {
		assert.deepEqual(rule, PUBLIC_CACHE_TTL);
		assert.equal(rule.maxAge, 300);
		assert.equal(rule.swr, 3600);
		for (const privatePath of ["/_emdash", "/api", "/preview", "/login", "/search", "/404"]) {
			assert.equal(pattern === privatePath || pattern.startsWith(`${privatePath}/`), false, `${pattern} must not be cached`);
		}
		assert.equal(pattern.includes("projects"), false);
		assert.equal(pattern.startsWith("/["), false);
	}
	assert.equal(keys.some((key) => /_emdash|\/api\/|\/search|\/preview|\/login|\/404/.test(key)), false);
	for (const privatePath of ["/_emdash/admin", "/_emdash/api/content", "/api/inquiry", "/preview/x", "/login", "/auth/callback"]) {
		assert.equal(isPrivateRoutePath(privatePath), true, `${privatePath} must be classified private`);
	}
	assert.ok(PUBLIC_ROUTE_PATHS.includes("/contact"));
	assert.equal(PUBLIC_ROUTE_PATHS.some((path) => path.includes("projects")), false);
});
