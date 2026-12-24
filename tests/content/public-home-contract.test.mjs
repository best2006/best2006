import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { validateSeed } from "emdash";

import {
	HOME_REJECTION_CODES,
	HOME_SECTION_COMPONENT_IDS,
	HOME_WIDGET_AREA_NAME,
	loadPublicHomeLayout,
	normalizePublicHomeLayout,
} from "../../src/lib/content/public-home.ts";

const SEED_PATH = new URL("../../seed/site-home.seed.json", import.meta.url);

function area(widgets) {
	return {
		id: "area-home",
		name: "home",
		label: "首页受控区块",
		widgets,
	};
}

function widget(id, componentId, componentProps = {}, extra = {}) {
	return { id, type: "component", componentId, componentProps, ...extra };
}

test("seed/site-home.seed.json defines a valid native widget area home with whitelisted controlled sections only", () => {
	const seed = JSON.parse(readFileSync(SEED_PATH, "utf8"));
	const validation = validateSeed(seed, { validateContent: false });
	assert.equal(validation.valid, true, JSON.stringify(validation.errors));
	assert.deepEqual(Object.keys(seed).sort(), ["$schema", "defaultLocale", "meta", "version", "widgetAreas"]);
	assert.equal(seed.widgetAreas.length, 1);
	const home = seed.widgetAreas[0];
	assert.equal(home.name, HOME_WIDGET_AREA_NAME);
	assert.equal(home.widgets.length, 8);
	for (const item of home.widgets) {
		assert.equal(item.type, "component");
		assert.ok(HOME_SECTION_COMPONENT_IDS.includes(item.componentId));
		assert.ok(item.title && item.title.trim().length > 0);
	}

	const normalized = normalizePublicHomeLayout(
		area(
			home.widgets.map((item, index) => ({
				id: `seed-${index}`,
				type: "component",
				componentId: item.componentId,
				componentProps: item.props ?? {},
			})),
		),
		"zh-cn",
	);
	assert.equal(normalized.status, "ready");
	assert.equal(normalized.rejected.length, 0);
	assert.deepEqual(
		normalized.sections.map((section) => section.component),
		[
			"home.hero",
			"home.capabilities",
			"home.cases",
			"home.solutions",
			"home.services",
			"home.products",
			"home.knowledge",
			"home.cta",
		],
	);
	assert.equal(normalized.sections[0].order, 0);
	assert.equal(normalized.sections[7].order, 7);
});

test("normalizePublicHomeLayout preserves order, types whitelisted sections, and rejects unsupported or invalid widgets", () => {
	const result = normalizePublicHomeLayout(
		area([
			widget("w-content", "home.hero", {}, { type: "content" }),
			{
				id: "w-unknown",
				type: "component",
				componentId: "home.custom-html",
				componentProps: {},
			},
			widget("w-hero", "home.hero", {
				variant: "centered",
				highlight: "not allowed", // unknown prop -> whole widget rejected
			}),
			widget("w-modules", "home.modules", {
				centers: ["products", "cases"],
				heading: { "zh-cn": "核心业务", en: "Core services" },
			}),
			widget("w-products", "home.products", {
				featuredSlugs: ["door-sign-a", "door-sign-b"],
				limit: 4,
				layout: "grid-4",
				cta: { label: { "zh-cn": "查看全部产品", en: "View all products" }, href: "/products/" },
			}),
			widget("w-products-dup", "home.products", {}),
			widget("w-services", "home.services", {
				mode: "featured",
				showProcessSteps: true,
				featuredSlugs: ["survey-design"],
				layout: "grid-3",
			}),
			widget("w-disabled", "home.knowledge", { enabled: false }),
			widget("w-bad-props", "home.cases", {
				featuredSlugs: ["https://example.com/case"],
			}),
			widget("w-cta", "home.cta", {
				variant: "surface",
				heading: { "zh-cn": "开始沟通", en: "Let us talk" },
				primary: { label: { "zh-cn": "联系我们", en: "Contact" }, href: "/contact/", variant: "primary" },
				secondary: { label: "About", href: "https://example.com/about", variant: "outline" },
			}),
		]),
		"zh-cn",
	);

	assert.equal(result.status, "ready");
	assert.deepEqual(
		result.sections.map((section) => section.component),
		["home.modules", "home.products", "home.services", "home.cta"],
	);
	assert.deepEqual(
		result.sections.map((section) => section.order),
		[0, 1, 2, 3],
	);
	assert.deepEqual(result.rejected, [
		{ widgetId: "w-content", code: "UNSUPPORTED_WIDGET_TYPE" },
		{ widgetId: "w-unknown", code: "UNSUPPORTED_COMPONENT" },
		{ widgetId: "w-hero", code: "INVALID_PROPS" },
		{ widgetId: "w-products-dup", code: "DUPLICATE_SECTION" },
		{ widgetId: "w-bad-props", code: "INVALID_PROPS" },
	]);
	assert.ok(result.rejected.every((entry) => HOME_REJECTION_CODES.includes(entry.code)));

	const modules = result.sections[0];
	assert.deepEqual(modules.centers, ["products", "cases"]);
	assert.deepEqual(modules.heading, {
		text: "核心业务",
		requestedLocale: "zh-cn",
		renderedLocale: "zh-cn",
		isFallback: false,
	});

	const products = result.sections[1];
	assert.equal(products.center, "products");
	assert.deepEqual(products.featuredSlugs, ["door-sign-a", "door-sign-b"]);
	assert.equal(products.limit, 4);
	assert.equal(products.layout, "grid-4");
	assert.deepEqual(products.cta, {
		label: { text: "查看全部产品", requestedLocale: "zh-cn", renderedLocale: "zh-cn", isFallback: false },
		href: "/products/",
		variant: "primary",
	});
	assert.equal(products.heading, null);
	assert.equal(products.subheading, null);

	const services = result.sections[2];
	assert.equal(services.center, "services");
	assert.equal(services.mode, "featured");
	assert.equal(services.showProcessSteps, true);
	assert.equal(services.layout, "grid-3");
	assert.equal(services.limit, 3);

	const cta = result.sections[3];
	assert.equal(cta.variant, "surface");
	assert.equal(cta.primary.href, "/contact/");
	assert.equal(cta.primary.variant, "primary");
	assert.equal(cta.secondary.href, "https://example.com/about");
	assert.equal(cta.secondary.variant, "outline");
	assert.equal(cta.heading.text, "开始沟通");

	assert.deepEqual(result.dependencyTags, ["cases", "products", "services"]);
});

test("localized text uses documented fallback chains and malformed or unsafe props reject the whole section", () => {
	const localized = normalizePublicHomeLayout(
		area([
			widget("w-modules", "home.modules", {
				heading: { "zh-cn": "中文标题", en: "English title" },
				subheading: { es: "Solo español" },
			}),
		]),
		"ar",
	);
	assert.equal(localized.status, "ready");
	assert.equal(localized.sections[0].heading.text, "English title");
	assert.equal(localized.sections[0].heading.renderedLocale, "en");
	assert.equal(localized.sections[0].heading.isFallback, true);
	// ar -> en -> zh-cn has neither Spanish-only subheading nor a default copy.
	assert.equal(localized.sections[0].subheading, null);

	const rejectedCases = [
		widget("slug-uppercase", "home.products", { featuredSlugs: ["Door-Sign"] }),
		widget("slug-duplicate", "home.products", { featuredSlugs: ["a", "a"] }),
		widget("slug-ulid", "home.products", { featuredSlugs: ["01ARZ3NDEKTSV4RRFFQ69G5FAV"] }),
		widget("slug-url", "home.cases", { featuredSlugs: ["/cases/a/"] }),
		widget("limit-zero", "home.solutions", { limit: 0 }),
		widget("limit-big", "home.solutions", { limit: 13 }),
		widget("layout-bad", "home.solutions", { layout: "carousel" }),
		widget("centers-empty", "home.modules", { centers: [] }),
		widget("centers-bad", "home.modules", { centers: ["knowledge", "knowledge"] }),
		widget("centers-unknown", "home.modules", { centers: ["projects"] }),
		widget("cta-js", "home.cta", { primary: { label: "Go", href: "javascript:alert(1)" } }),
		widget("cta-proto", "home.cta", { primary: { label: "Go", href: "//evil.example/x" } }),
		widget("cta-http", "home.cta", { primary: { label: "Go", href: "http://example.com/" } }),
		widget("cta-no-label", "home.cta", { primary: { href: "/contact/" } }),
		widget("cta-label-only", "home.cta", { primary: { label: "Talk" } }),
		widget("cta-empty", "home.cta", { primary: { variant: "primary" } }),
		widget("cta-unknown-variant", "home.cta", { primary: { label: "Go", href: "/", variant: "danger" } }),
		widget("text-control", "home.hero", { heading: "bad\u0007title" }),
		widget("text-locale", "home.hero", { heading: { fr: "Bonjour" } }),
		widget("text-empty", "home.hero", { heading: {} }),
		widget("props-array", "home.hero", []),
		widget("enabled-string", "home.hero", { enabled: "false" }),
		widget("unknown-prop", "home.capabilities", { showBanner: true }),
	];
	const rejected = normalizePublicHomeLayout(area(rejectedCases), "zh-cn");
	assert.equal(rejected.status, "empty");
	assert.equal(rejected.sections.length, 0);
	assert.equal(rejected.rejected.length, rejectedCases.length);
	assert.ok(rejected.rejected.every((entry) => entry.code === "INVALID_PROPS"));
});

test("empty, disabled-only and missing widget areas produce explicit non-fabricated states", () => {
	assert.deepEqual(normalizePublicHomeLayout(null, "zh-cn"), {
		status: "missing",
		sections: [],
		rejected: [],
		dependencyTags: [],
	});
	const empty = normalizePublicHomeLayout(area([]), "zh-cn");
	assert.equal(empty.status, "empty");
	assert.deepEqual(empty.sections, []);
	const disabled = normalizePublicHomeLayout(
		area([widget("w-hero", "home.hero", { enabled: false }), widget("w-cta", "home.cta", { enabled: false })]),
		"zh-cn",
	);
	assert.equal(disabled.status, "empty");
	assert.equal(disabled.sections.length, 0);
	assert.equal(disabled.rejected.length, 0);
	assert.deepEqual(disabled.dependencyTags, []);
});

test("loadPublicHomeLayout merges native widget-area tag with collection dependency tags and handles loader errors", async () => {
	const calls = [];
	const loader = async (name) => {
		calls.push(name);
		return {
			data: area([
				widget("w-hero", "home.hero", {}),
				widget("w-modules", "home.modules", { centers: ["products", "knowledge"] }),
				widget("w-products", "home.products", { featuredSlugs: ["product-a"] }),
				widget("w-services", "home.services", { mode: "process" }),
				widget("w-cta", "home.cta", {}),
			]),
			cacheHint: { tags: [`emdash:widget-area:${name}`], maxAge: 300, swr: 3600 },
		};
	};
	const result = await loadPublicHomeLayout("en", loader);
	assert.deepEqual(calls, [HOME_WIDGET_AREA_NAME]);
	assert.equal(result.status, "ready");
	assert.deepEqual(result.dependencyTags, ["knowledge", "products", "services"]);
	assert.deepEqual(result.cacheHint, {
		tags: ["emdash:widget-area:home", "knowledge", "products", "services"],
		maxAge: 300,
		swr: 3600,
	});

	const emptyResult = await loadPublicHomeLayout("en", async (name) => ({
		data: null,
		cacheHint: { tags: [`emdash:widget-area:${name}`] },
	}));
	assert.equal(emptyResult.status, "missing");
	assert.deepEqual(emptyResult.cacheHint.tags, ["emdash:widget-area:home"]);

	const errorResult = await loadPublicHomeLayout("en", async () => {
		throw new Error("SECRET_DATABASE_FAILURE");
	});
	assert.deepEqual(errorResult, {
		status: "error",
		sections: [],
		rejected: [],
		dependencyTags: [],
		cacheHint: { tags: [] },
	});
	assert.equal(JSON.stringify(errorResult).includes("SECRET_DATABASE_FAILURE"), false);
});
