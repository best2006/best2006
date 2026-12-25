import assert from "node:assert/strict";
import test from "node:test";

import {
	HOME_CTA_BUTTON_VARIANTS,
	HOME_CTA_SECTION_VARIANTS,
	HOME_HERO_VARIANTS,
	HOME_LAYOUTS,
	HOME_SECTION_COMPONENT_IDS,
	HOME_SERVICE_MODES,
	normalizePublicHomeLayout,
} from "../../src/lib/content/public-home.ts";
import {
	buildHomePageData,
	createPreviewHomeLayout,
	homeCtaButtonClass,
	homeCtaSectionClass,
	homeCollectionLayoutClass,
	homeHeroVariantClass,
	homeSectionRenderer,
	mergeHomeCacheTags,
	normalizeHomeHref,
	resolveHomeButton,
	resolveHomeSectionAction,
	resolveLocalizedText,
	resolveVisibleHomeCenters,
	shouldCachePublicHome,
} from "../../src/components/commercial/home/home-data.ts";
import { resolveModuleRuntime } from "../../src/theme/module-visibility.ts";
import { getContentCenter } from "../../src/components/content/catalog.ts";
import { readText } from "./helpers.mjs";
import { renderAstroComponent } from "./astro-semantics.mjs";

function widget(id, componentId, componentProps = {}) {
	return { id, type: "component", componentId, componentProps };
}

function area(widgets) {
	return { id: "area-home", name: "home", label: "Homepage", widgets };
}

function layoutFromWidgets(widgets, locale = "zh-cn", extraTags = []) {
	const normalized = normalizePublicHomeLayout(area(widgets), locale);
	return {
		...normalized,
		cacheHint: {
			tags: [
				"emdash:widget-area:home",
				...normalized.dependencyTags,
				...extraTags,
			],
		},
	};
}

function entry(center, slug) {
	return {
		id: slug,
		data: {
			id: `${center}-${slug}`,
			slug,
			title: `${center}:${slug}`,
			status: "published",
			public_claim_status: "public_approved",
		},
	};
}

function listLoaderFor(calls, options = {}) {
	return async (request) => {
		calls.push({ ...request, searchParams: request.searchParams.toString() });
		if (options.emptyCenters?.includes(request.centerId)) {
			return {
				status: "empty",
				center: getContentCenter(request.centerId),
				entries: [],
				parsed: null,
				cacheHint: { tags: [`${request.centerId}:list-read`] },
			};
		}
		if (options.errorCenters?.includes(request.centerId)) {
			return {
				status: "error",
				center: getContentCenter(request.centerId),
				entries: [],
				parsed: null,
				error: new Error("private database detail"),
				cacheHint: { tags: [`${request.centerId}:list-error`] },
			};
		}
		const entries = [1, 2, 3, 4].map((index) => entry(request.centerId, `${request.centerId}-${index}`));
		return {
			status: "ready",
			center: getContentCenter(request.centerId),
			entries,
			parsed: null,
			cacheHint: { tags: [`${request.centerId}:list-read`] },
		};
	};
}

test("the nine frozen backend components map one-to-one to existing renderers and unknown ids are rejected", () => {
	assert.deepEqual(
		[...HOME_SECTION_COMPONENT_IDS].sort(),
		[
			"home.capabilities",
			"home.cases",
			"home.cta",
			"home.hero",
			"home.knowledge",
			"home.modules",
			"home.products",
			"home.services",
			"home.solutions",
		],
	);
	assert.deepEqual(
		HOME_SECTION_COMPONENT_IDS.map((component) => [component, homeSectionRenderer(component)]),
		[
			["home.hero", "hero"],
			["home.modules", "modules"],
			["home.products", "products"],
			["home.services", "services"],
			["home.solutions", "solutions"],
			["home.cases", "cases"],
			["home.knowledge", "knowledge"],
			["home.capabilities", "capabilities"],
			["home.cta", "cta"],
		],
	);
	for (const unknown of ["home.custom-html", "core:recent-posts", "", null, undefined]) {
		assert.equal(homeSectionRenderer(unknown), null);
	}
	for (const variant of HOME_HERO_VARIANTS) {
		assert.match(homeHeroVariantClass(variant), new RegExp(`commercial-hero--${variant}`));
	}
	for (const variant of HOME_CTA_SECTION_VARIANTS) {
		assert.match(homeCtaSectionClass(variant), new RegExp(`home-cta-band--${variant}`));
	}
	for (const variant of HOME_CTA_BUTTON_VARIANTS) {
		assert.match(homeCtaButtonClass(variant, "band"), new RegExp(`home-cta-button--${variant}`));
		assert.match(homeCtaButtonClass(variant, "hero"), new RegExp(`home-cta-button--${variant}`));
	}
	for (const layout of HOME_LAYOUTS) {
		assert.match(homeCollectionLayoutClass(layout), new RegExp(`home-collection-grid--${layout}`));
	}
	for (const mode of HOME_SERVICE_MODES) assert.ok(["process", "featured"].includes(mode));
});

test("ready layout keeps backend order, queries only enabled collection blocks, and merges every cache hint", async () => {
	const layout = layoutFromWidgets([
		widget("w-cta", "home.cta"),
		widget("w-cases", "home.cases", { limit: 2, layout: "showcase" }),
		widget("w-hero", "home.hero"),
		widget("w-modules", "home.modules", { centers: ["knowledge", "cases"] }),
		widget("w-knowledge", "home.knowledge", { limit: 1, layout: "list" }),
		widget("w-capabilities", "home.capabilities"),
	]);
	const calls = [];
	const data = await buildHomePageData({
		layout,
		locale: "en",
		runtime: resolveModuleRuntime(),
		listLoader: listLoaderFor(calls),
	});

	assert.equal(data.status, "ready");
	assert.deepEqual(data.sections.map(({ section }) => section.component), [
		"home.cta",
		"home.cases",
		"home.hero",
		"home.modules",
		"home.knowledge",
		"home.capabilities",
	]);
	assert.deepEqual(calls.map((call) => [call.centerId, call.limit]), [
		["cases", 2],
		["knowledge", 1],
	]);
	assert.deepEqual(calls.map((call) => call.searchParams), ["", ""]);
	assert.equal(data.sections[1].entries.length, 2);
	assert.equal(data.sections[4].entries.length, 1);
	assert.deepEqual(data.sections[3].centers.map((center) => center.centerId), [
		"knowledge",
		"cases",
	]);
	assert.equal(data.hasPublicEntries, true);
	assert.equal(data.hadError, false);
	assert.deepEqual(
		new Set(data.cacheTags),
		new Set([
			"emdash:widget-area:home",
			"cases",
			"knowledge",
			"cases:list-read",
			"knowledge:list-read",
		]),
	);
	assert.deepEqual(
		mergeHomeCacheTags(["emdash:settings", "cases"], data.cacheTags),
		[
			"emdash:settings",
			"cases",
			"emdash:widget-area:home",
			"knowledge",
			"cases:list-read",
			"knowledge:list-read",
		],
	);
	assert.equal(shouldCachePublicHome(layout, data), true);
	assert.equal(shouldCachePublicHome(layout, data, true), false);
});

test("featuredSlugs load strictly in configured order and skip draft, hidden, missing or errored entries", async () => {
	const layout = layoutFromWidgets(
		[
			widget("w-products", "home.products", {
				featuredSlugs: ["product-z", "draft-b", "product-a", "hidden-c", "broken-d"],
				limit: 1,
				layout: "grid-4",
			}),
		],
		"en",
	);
	const calls = [];
	const listCalls = [];
	const entryLoader = async (options) => {
		calls.push({ ...options, runtime: Boolean(options.runtime) });
		const slug = options.slug;
		if (slug === "product-z" || slug === "product-a") {
			return {
				status: "ready",
				center: getContentCenter("products"),
				entry: entry("products", slug),
				cacheHint: { tags: ["products", `products:${slug}`] },
			};
		}
		if (slug === "broken-d") {
			return {
				status: "error",
				center: getContentCenter("products"),
				error: new Error("SECRET_ENTRY_FAILURE"),
				cacheHint: { tags: ["products:error-entry"] },
			};
		}
		return {
			status: "not-found",
			center: getContentCenter("products"),
			cacheHint: { tags: ["products", `products:${slug}`] },
		};
	};
	const data = await buildHomePageData({
		layout,
		locale: "en",
		runtime: resolveModuleRuntime(),
		listLoader: listLoaderFor(listCalls),
		entryLoader,
	});

	assert.deepEqual(calls.map((call) => call.slug), [
		"product-z",
		"draft-b",
		"product-a",
		"hidden-c",
		"broken-d",
	]);
	assert.ok(calls.every((call) => call.centerId === "products" && call.locale === "en" && call.runtime));
	assert.equal(listCalls.length, 0, "manual featured mode must not run an automatic list query");
	assert.deepEqual(data.sections.map(({ entries }) => entries.map((item) => item.id)), [
		["product-z", "product-a"],
	]);
	assert.equal(data.sections[0].entries.length, 2, "manual featured order is not truncated by limit");
	assert.equal(data.hadError, true, "entry errors are retained for noCache without throwing the page");
	assert.ok(data.cacheTags.includes("products:product-z"));
	assert.ok(data.cacheTags.includes("products:draft-b"));
	assert.ok(data.cacheTags.includes("products:error-entry"));
	assert.equal(JSON.stringify(data).includes("SECRET_ENTRY_FAILURE"), false);
	assert.equal(shouldCachePublicHome(layout, data), false);
});

test("automatic lists honor per-section limit/layout and services process mode never queries content", async () => {
	const layout = layoutFromWidgets([
		widget("w-products", "home.products", { limit: 2, layout: "grid-4" }),
		widget("w-solutions", "home.solutions", { limit: 3, layout: "grid-3" }),
		widget("w-cases", "home.cases", { limit: 1, layout: "showcase" }),
		widget("w-knowledge", "home.knowledge", { limit: 2, layout: "list" }),
		widget("w-services", "home.services", {
			mode: "process",
			showProcessSteps: true,
			featuredSlugs: ["must-not-query"],
		}),
	]);
	const calls = [];
	const entryCalls = [];
	const data = await buildHomePageData({
		layout,
		locale: "zh-cn",
		runtime: resolveModuleRuntime(),
		listLoader: listLoaderFor(calls),
		entryLoader: async (options) => {
			entryCalls.push(options);
			throw new Error("must not query manual entries in automatic mode");
		},
	});

	assert.deepEqual(calls.map((call) => [call.centerId, call.limit]), [
		["products", 2],
		["solutions", 3],
		["cases", 1],
		["knowledge", 2],
	]);
	assert.equal(entryCalls.length, 0);
	assert.deepEqual(
		data.sections.map(({ section, entries }) => [section.component, entries.length]),
		[
			["home.products", 2],
			["home.solutions", 3],
			["home.cases", 1],
			["home.knowledge", 2],
			["home.services", 0],
		],
	);
	assert.ok(homeCollectionLayoutClass("grid-4").includes("home-collection-grid--grid-4"));
	assert.ok(homeCollectionLayoutClass("showcase").includes("precision-card-grid--editorial"));
	assert.ok(homeCollectionLayoutClass("list").includes("home-collection-grid--list"));

	const hiddenStepsLayout = layoutFromWidgets([
		widget("w-services-heading", "home.services", {
			mode: "process",
			showProcessSteps: false,
			heading: "Service process",
		}),
	]);
	const hiddenCalls = [];
	const hiddenSteps = await buildHomePageData({
		layout: hiddenStepsLayout,
		locale: "en",
		runtime: resolveModuleRuntime(),
		listLoader: listLoaderFor(hiddenCalls),
	});
	assert.equal(hiddenSteps.sections.length, 1);
	assert.equal(hiddenSteps.sections[0].section.component, "home.services");
	assert.equal(hiddenSteps.sections[0].entries.length, 0);
	assert.equal(hiddenCalls.length, 0);
});

test("featured services use the same ordered public entry path", async () => {
	const layout = layoutFromWidgets([
		widget("w-services", "home.services", {
			mode: "featured",
			showProcessSteps: false,
			featuredSlugs: ["survey-design", "draft-service"],
			layout: "grid-3",
		}),
	]);
	const calls = [];
	const data = await buildHomePageData({
		layout,
		locale: "zh-cn",
		runtime: resolveModuleRuntime(),
		entryLoader: async (options) => {
			calls.push(options.slug);
			return options.slug === "survey-design"
				? {
						status: "ready",
						center: getContentCenter("services"),
						entry: entry("services", options.slug),
						cacheHint: { tags: ["services", "services:survey-design"] },
					}
				: {
						status: "not-found",
						center: getContentCenter("services"),
						cacheHint: { tags: ["services", "services:draft-service"] },
					};
		},
	});
	assert.deepEqual(calls, ["survey-design", "draft-service"]);
	assert.deepEqual(data.sections[0].entries.map((item) => item.id), ["survey-design"]);
	assert.ok(data.cacheTags.includes("services:survey-design"));
	assert.ok(data.cacheTags.includes("services:draft-service"));
});

test("module visibility filters modules/capabilities and collection queries without mutating data or URLs", async () => {
	const runtime = resolveModuleRuntime().map((module) =>
		module.contentCenters.includes("products")
			? {
					...module,
					contentCenters: module.contentCenters.filter((center) => center !== "products"),
				}
			: module,
	);
	const layout = layoutFromWidgets([
		widget("w-modules", "home.modules", {
			centers: ["products", "knowledge", "cases", "services"],
		}),
		widget("w-capabilities", "home.capabilities", { showCenterLinks: true }),
		widget("w-products", "home.products"),
		widget("w-cases", "home.cases"),
	]);
	const originalCenters = [...layout.sections[0].centers];
	const calls = [];
	const data = await buildHomePageData({
		layout,
		locale: "zh-cn",
		runtime,
		listLoader: listLoaderFor(calls),
	});

	assert.deepEqual(data.sections[0].centers.map((center) => center.centerId), [
		"knowledge",
		"cases",
		"services",
	]);
	assert.equal(data.sections.some(({ section }) => section.component === "home.products"), false);
	assert.deepEqual(calls.map((call) => call.centerId), ["cases"]);
	assert.deepEqual(data.visibleCenters.map((center) => center.centerId), [
		"services",
		"solutions",
		"cases",
		"knowledge",
	]);
	assert.deepEqual(layout.sections[0].centers, originalCenters);
	assert.equal(getContentCenter("products").listRoute, "/products/");
	assert.ok(getContentCenter("products").taxonomies.includes("product_category"));
	assert.ok(getContentCenter("products").taxonomies.includes("tag"));

	const disabledLinksLayout = layoutFromWidgets([
		widget("w-capabilities-min", "home.capabilities", {
			showCenterLinks: false,
			heading: "Public capabilities",
		}),
	]);
	const disabledLinks = await buildHomePageData({
		layout: disabledLinksLayout,
		locale: "en",
		runtime,
	});
	assert.equal(disabledLinks.sections.length, 1);
	assert.equal(disabledLinks.sections[0].section.component, "home.capabilities");
	assert.equal(disabledLinks.sections[0].section.showCenterLinks, false);
	assert.equal(resolveVisibleHomeCenters("en", runtime, ["products", "products", "bogus"]).length, 0);
});

test("missing, empty, all-empty collection and error states are explicit and never use old static fallbacks", async () => {
	const runtime = resolveModuleRuntime();
	const missing = {
		status: "missing",
		sections: [],
		rejected: [],
		dependencyTags: [],
		cacheHint: { tags: ["emdash:widget-area:home"] },
	};
	const empty = { ...missing, status: "empty" };
	const failed = { ...missing, status: "error", cacheHint: { tags: [] } };
	let calls = 0;
	const neverLoader = async () => {
		calls += 1;
		throw new Error("must not query");
	};
	const missingData = await buildHomePageData({
		layout: missing,
		locale: "zh-cn",
		runtime,
		listLoader: neverLoader,
		entryLoader: neverLoader,
	});
	const emptyData = await buildHomePageData({
		layout: empty,
		locale: "zh-cn",
		runtime,
		listLoader: neverLoader,
		entryLoader: neverLoader,
	});
	const errorData = await buildHomePageData({
		layout: failed,
		locale: "zh-cn",
		runtime,
		listLoader: neverLoader,
		entryLoader: neverLoader,
	});
	assert.equal(calls, 0);
	assert.deepEqual(missingData.sections, []);
	assert.deepEqual(emptyData.sections, []);
	assert.deepEqual(errorData.sections, []);
	assert.equal(missingData.hadError, false);
	assert.equal(emptyData.hadError, false);
	assert.equal(errorData.hadError, true);
	assert.equal(shouldCachePublicHome(missing, missingData), false);
	assert.equal(shouldCachePublicHome(empty, emptyData), false);
	assert.equal(shouldCachePublicHome(failed, errorData), false);

	const partialLayout = layoutFromWidgets([
		widget("w-hero", "home.hero"),
		widget("w-products", "home.products"),
		widget("w-cta", "home.cta"),
	]);
	const partialCalls = [];
	const partial = await buildHomePageData({
		layout: partialLayout,
		locale: "zh-cn",
		runtime,
		listLoader: listLoaderFor(partialCalls, { emptyCenters: ["products"] }),
	});
	assert.deepEqual(partial.sections.map(({ section }) => section.component), [
		"home.hero",
		"home.cta",
	]);
	assert.equal(partial.hasPublicEntries, false);
	assert.equal(partial.hadError, false);
	assert.equal(shouldCachePublicHome(partialLayout, partial), true);

	const queryErrorLayout = layoutFromWidgets([
		widget("w-hero-error", "home.hero"),
		widget("w-cases-error", "home.cases"),
	]);
	const queryError = await buildHomePageData({
		layout: queryErrorLayout,
		locale: "zh-cn",
		runtime,
		listLoader: listLoaderFor([], { errorCenters: ["cases"] }),
	});
	assert.deepEqual(queryError.sections.map(({ section }) => section.component), ["home.hero"]);
	assert.equal(queryError.hasPublicEntries, false);
	assert.equal(queryError.hadError, true);
	assert.equal(shouldCachePublicHome(queryErrorLayout, queryError), false);
	assert.equal(JSON.stringify(queryError).includes("private database detail"), false);
});

test("unknown and rejected backend widgets are ignored while valid rejected-coexistent sections still render", async () => {
	const normalized = normalizePublicHomeLayout(
		area([
			widget("w-unknown", "home.custom-html", {}),
			widget("w-disabled", "home.knowledge", { enabled: false }),
			widget("w-cta-valid", "home.cta", { heading: "Valid CTA" }),
		]),
		"en",
	);
	assert.deepEqual(normalized.sections.map((section) => section.component), ["home.cta"]);
	assert.deepEqual(normalized.rejected, [
		{ widgetId: "w-unknown", code: "UNSUPPORTED_COMPONENT" },
	]);
	const layout = {
		...normalized,
		cacheHint: { tags: ["emdash:widget-area:home"] },
	};
	const data = await buildHomePageData({ layout, locale: "en", runtime: resolveModuleRuntime() });
	assert.deepEqual(data.sections.map(({ section }) => section.component), ["home.cta"]);
	assert.equal(JSON.stringify(data).includes("w-unknown"), false);
	assert.equal(JSON.stringify(data).includes("UNSUPPORTED_COMPONENT"), false);

	// Defensive frontend filter: even if a malformed runtime object bypasses
	// backend normalization, an unknown component never reaches a renderer.
	const guarded = await buildHomePageData({
		layout: {
			...layout,
			sections: [
				...layout.sections,
				{ widgetId: "rogue", order: 2, component: "home.raw-html" },
			],
		},
		locale: "en",
		runtime: resolveModuleRuntime(),
	});
	assert.deepEqual(guarded.sections.map(({ section }) => section.component), ["home.cta"]);
});

test("CTA and hero hrefs are normalized per locale, unsafe runtime values fall back, and missing overrides keep defaults", () => {
	assert.equal(normalizeHomeHref("en", "/contact/"), "/en/contact/");
	assert.equal(normalizeHomeHref("en", "/en/contact/"), "/en/contact/");
	assert.equal(normalizeHomeHref("ar", "/about/"), "/ar/about/");
	assert.equal(normalizeHomeHref("en", "https://example.com/docs"), "https://example.com/docs");
	for (const unsafe of [
		"javascript:alert(1)",
		"data:text/html,bad",
		"http://example.com/",
		"//evil.example/path",
		"https://user:pass@example.com/",
		"/bad\\path",
	]) {
		assert.equal(normalizeHomeHref("en", unsafe), null, `${unsafe} must be rejected`);
	}

	const fallback = { label: "Default", href: "/en/contact/", variant: "primary" };
	assert.deepEqual(resolveHomeButton("en", null, fallback), fallback);
	assert.deepEqual(
		resolveHomeButton(
			"en",
			{
				label: { text: "Talk to us", requestedLocale: "en", renderedLocale: "en", isFallback: false },
				href: "/contact/",
				variant: "outline",
			},
			fallback,
		),
		{ label: "Talk to us", href: "/en/contact/", variant: "outline" },
	);
	const unsafeRuntimeButton = resolveHomeButton(
		"en",
		{
			label: { text: "Configured", requestedLocale: "en", renderedLocale: "en", isFallback: false },
			href: "javascript:alert(1)",
			variant: "primary",
		},
		fallback,
	);
	assert.equal(unsafeRuntimeButton.href, "/en/contact/");
	assert.equal(unsafeRuntimeButton.label, "Configured");

	assert.deepEqual(
		resolveHomeSectionAction(
			"ar",
			{
				label: null,
				href: "/products/",
				variant: "primary",
			},
			{ label: "View all", href: "/ar/products/", variant: "text" },
		),
		{ label: "View all", href: "/ar/products/", variant: "primary" },
	);
	assert.deepEqual(
		resolveHomeSectionAction(
			"en",
			{
				label: { text: "Explore", requestedLocale: "en", renderedLocale: "en", isFallback: false },
				href: null,
				variant: "secondary",
			},
			{ label: "View all", href: "/en/products/", variant: "text" },
		),
		{ label: "Explore", href: "/en/products/", variant: "secondary" },
	);
	assert.equal(resolveLocalizedText(null, "Default heading"), "Default heading");
	assert.equal(
		resolveLocalizedText(
			{ text: "Configured heading", requestedLocale: "ar", renderedLocale: "en", isFallback: true },
			"Default heading",
		),
		"Configured heading",
	);
});

test("controlled Hero, module grid and CTA expose v4.3 variants, localized CTA hrefs and all configured modules", async () => {
	const heroSection = {
		widgetId: "hero-1",
		order: 0,
		component: "home.hero",
		variant: "centered",
		eyebrow: { text: "Configured eyebrow", requestedLocale: "en", renderedLocale: "en", isFallback: false },
		heading: { text: "Configured heading", requestedLocale: "en", renderedLocale: "en", isFallback: false },
		subheading: { text: "Configured lead", requestedLocale: "en", renderedLocale: "en", isFallback: false },
		primary: {
			label: { text: "Start", requestedLocale: "en", renderedLocale: "en", isFallback: false },
			href: "/contact/",
			variant: "primary",
		},
		secondary: {
			label: { text: "Docs", requestedLocale: "en", renderedLocale: "en", isFallback: false },
			href: "https://example.com/docs",
			variant: "outline",
		},
	};
	const hero = await renderAstroComponent("src/components/commercial/HomeHero.astro", {
		locale: "en",
		centers: [{ href: "/en/products/", title: "Products" }],
		section: heroSection,
	});
	assert.match(hero, /commercial-hero--centered/);
	assert.ok(hero.includes("Configured heading"));
	assert.ok(hero.includes("Configured lead"));
	assert.ok(hero.includes('href="/en/contact/"'));
	assert.ok(hero.includes('href="https://example.com/docs"'));
	assert.match(hero, /home-cta-button--primary/);
	assert.match(hero, /home-cta-button--outline/);
	assert.equal(hero.includes("javascript:"), false);

	const modules = Array.from({ length: 5 }, (_, index) => ({
		id: ["products", "services", "solutions", "cases", "knowledge"][index],
		label: `Module ${index + 1}`,
		description: `Description ${index + 1}`,
		href: `/${["products", "services", "solutions", "cases", "knowledge"][index]}/`,
	}));
	const grid = await renderAstroComponent("src/components/commercial/HomeModuleGrid.astro", {
		locale: "en",
		modules,
		section: {
			widgetId: "modules-1",
			order: 1,
			component: "home.modules",
			centers: ["products", "services", "solutions", "cases", "knowledge"],
			heading: null,
			subheading: null,
		},
	});
	assert.equal((grid.match(/data-home-module=/g) ?? []).length, 5);

	const cta = await renderAstroComponent("src/components/commercial/CtaBand.astro", {
		locale: "ar",
		section: {
			widgetId: "cta-1",
			order: 8,
			component: "home.cta",
			variant: "surface",
			heading: { text: "ابدأ الآن", requestedLocale: "ar", renderedLocale: "ar", isFallback: false },
			subheading: { text: "تواصل معنا", requestedLocale: "ar", renderedLocale: "ar", isFallback: false },
			primary: {
				label: { text: "اتصل بنا", requestedLocale: "ar", renderedLocale: "ar", isFallback: false },
				href: "/contact/",
				variant: "primary",
			},
			secondary: {
				label: { text: "المزيد", requestedLocale: "ar", renderedLocale: "ar", isFallback: false },
				href: "https://example.com/more",
				variant: "text",
			},
		},
	});
	assert.match(cta, /home-cta-band--surface/);
	assert.ok(cta.includes("ابدأ الآن"));
	assert.ok(cta.includes('href="/ar/contact/"'));
	assert.ok(cta.includes('href="https://example.com/more"'));
	assert.match(cta, /home-cta-button--text/);
});

test("Preview uses an explicit fixture-only layout, never reads the real Widget helper, and production never falls back to it", () => {
	const preview = createPreviewHomeLayout();
	assert.equal(preview.status, "ready");
	assert.deepEqual(preview.sections.map((section) => section.component), [
		"home.hero",
		"home.modules",
		"home.products",
		"home.services",
		"home.solutions",
		"home.cases",
		"home.capabilities",
		"home.knowledge",
		"home.cta",
	]);
	assert.equal(
		preview.sections.filter((section) => section.component === "home.services").length,
		1,
		"Preview fixture must render exactly one services process block",
	);
	assert.deepEqual(preview.cacheHint.tags, []);
	assert.deepEqual(preview.sections[1].centers, ["products", "services", "solutions", "cases"]);
	assert.equal(preview.sections[2].layout, "grid-3");
	assert.equal(preview.sections[4].layout, "grid-3");

	const index = readText("src/pages/index.astro");
	assert.match(
		index,
		/PREVIEW_FIXTURE_ENABLED\s*\?\s*createPreviewHomeLayout\(\)\s*:\s*await loadPublicHomeLayout\(locale\)/,
	);
	assert.doesNotMatch(index, /getWidgetArea(?:WithCacheHint)?\(|_emdash_widgets|HOME_CENTER_ORDER/);
	assert.match(index, /PREVIEW_FIXTURE_ENABLED\s*\|\|\s*homeLayout\.status !== "ready"\s*\|\|\s*homeData\.hadError/);
	assert.match(index, /shouldCachePublicHome\(homeLayout, homeData, PREVIEW_FIXTURE_ENABLED\)/);
	assert.match(index, /Astro\.cache\.set\(\{ tags: \[\.\.\.cacheTags\] \}\)/);
	assert.match(index, /homeLayout\.status === "missing" \|\| homeLayout\.status === "empty"/);
	assert.match(index, /homeData\.hadError && homeData\.sections\.length === 0/);
	assert.match(index, /kind="error"/);
	assert.match(index, /kind="empty"/);
	assert.match(index, /console\.warn/);
	assert.doesNotMatch(index, /<p[^>]*>\{.*rejected|rejected\.map\([^)]*\)\s*=>\s*<[\s\S]*widgetId/);
});

test("English homepage mirror registers page-level widget and content cache tags before rendering its required Page wrapper", () => {
	const englishIndex = readText("src/pages/en/index.astro");
	assert.match(englishIndex, /import Page from "\.\.\/index\.astro";/);
	assert.match(englishIndex, /await registerHomeCacheHints\(Astro\.cache, locale, resolveModuleRuntime\(\)\)/);
	assert.match(englishIndex, /<Page \/>/);
	const dataSource = readText("src/components/commercial/home/home-data.ts");
	assert.match(dataSource, /export async function registerHomeCacheHints\(/);
	assert.match(dataSource, /cache\.set\(false\);\s*return false;/);
	assert.match(dataSource, /loadHomeHeroSlides\(locale\)/);
	assert.match(
		dataSource,
		/\.\.\.data\.cacheTags,\s*\.\.\.\(clientLogos\.cacheHint\.tags \?\? \[\]\),\s*\.\.\.\(heroSlides\.cacheHint\.tags \?\? \[\]\)/,
	);
});

test("renderer wiring preserves component order, safe props, small token-only CSS and no regression in first/second batch files", () => {
	const sections = readText("src/components/commercial/home/HomeSections.astro");
	const dataSource = readText("src/components/commercial/home/home-data.ts");
	const index = readText("src/pages/index.astro");
	const grid = readText("src/components/commercial/HomeModuleGrid.astro");
	const hero = readText("src/components/commercial/HomeHero.astro");
	const cta = readText("src/components/commercial/CtaBand.astro");
	const css = readText("src/theme/commercial-v43.css");

	for (const component of [
		"HomeHero",
		"HomeModuleGrid",
		"CenterEntryCard",
		"SectionHeader",
		"ProcessSteps",
		"CtaBand",
	]) {
		assert.ok(sections.includes(component), `HomeSections must reuse ${component}`);
	}
	assert.match(sections, /data\.sections\.map/);
	assert.match(sections, /homeSectionRenderer\(section\.component\)/);
	assert.match(sections, /section\.showProcessSteps/);
	assert.match(sections, /section\.mode === "featured"/);
	assert.match(sections, /section\.showCenterLinks/);
	assert.match(sections, /homeCollectionLayoutClass\(section\.layout\)/);
	assert.doesNotMatch(sections, /rejected|widgetId|componentProps/);
	assert.doesNotMatch(grid, /slice\(0,\s*4\)/);
	assert.match(grid, /modules\.length > 0/);
	assert.match(hero, /homeHeroVariantClass\(variant\)/);
	assert.match(hero, /resolveHomeButton\(locale, section\?\.primary/);
	assert.match(cta, /homeCtaSectionClass\(variant\)/);
	assert.match(cta, /homeCtaButtonClass\(primary\.variant, "band"\)/);
	assert.match(dataSource, /loadCommercialEntry/);
	assert.match(dataSource, /entryLoader\(\{/);
	assert.match(dataSource, /runCommercialListQuery/);
	assert.match(dataSource, /normalizeNavigationHref\(locale, href\)/);
	assert.doesNotMatch(dataSource, /getWidgetArea|componentProps|_emdash_widgets/);
	assert.ok(index.indexOf("loadPublicHomeLayout(locale)") < index.indexOf("buildHomePageData({"));
	assert.ok(index.indexOf("buildHomePageData({") < index.indexOf("mergeHomeCacheTags("));
	assert.ok(index.indexOf("mergeHomeCacheTags(") < index.indexOf("shouldCachePublicHome("));

	const controlledCss = css.slice(
		css.indexOf("/* Controlled homepage variants."),
		css.indexOf("@media (min-width: 64rem)"),
	);
	assert.ok(controlledCss.length > 0);
	assert.equal(/#[0-9a-f]{3,8}\b/i.test(controlledCss), false, "controlled variants must use semantic tokens");
	assert.match(controlledCss, /commercial-hero--centered/);
	assert.match(controlledCss, /commercial-hero--minimal/);
	assert.match(controlledCss, /home-collection-grid--grid-4/);
	assert.match(controlledCss, /home-collection-grid--showcase/);
	assert.match(controlledCss, /home-collection-grid--list/);
	assert.match(controlledCss, /commercial-cta-band--surface/);
	assert.match(controlledCss, /commercial-cta-band--plain/);
});
