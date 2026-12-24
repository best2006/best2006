import assert from "node:assert/strict";
import vm from "node:vm";
import test from "node:test";
import { listFiles, readJson, readText } from "./helpers.mjs";
import {
	astNodes,
	classIncludes,
	elementAttribute,
	elementName,
	elements,
	elementsNamed,
	expressionSource,
	hasAttributedAncestor,
	hasLanguageAttributes,
	nodeContains,
	nodeSource,
	openingTag,
	parseAstro,
	renderAstroComponent,
	variableInitializerSource,
} from "./astro-semantics.mjs";
import {
	LOCALE_DEFINITIONS,
	isRtlLocale,
	localizedPath,
} from "../../src/lib/emdash/locales.ts";
import { DEFAULT_LOCALE } from "../../src/lib/emdash/types.ts";
import { createI18nFallbackRoutes } from "../../node_modules/astro/dist/core/routing/create-manifest.js";
import { computeFallbackRoute } from "../../node_modules/astro/dist/i18n/fallback.js";
import {
	getFallbackChain,
	getI18nConfig as getEmDashI18nConfig,
	setI18nConfig as setEmDashI18nConfig,
} from "../../node_modules/emdash/dist/i18n/config.mjs";
import {
	UI_DICTIONARIES,
	UI_REVIEW_STATUS,
	createTranslator,
	describeContentLocale,
	resolveUiString,
} from "../../src/i18n/index.ts";
import {
	buildLanguageLinks,
	resolveRequestLocale,
	stripLocalePrefix,
} from "../../src/i18n/routing.ts";
import {
	DENSITIES,
	MATERIALS,
	MATERIAL_KEYS,
	MODES,
	MOTIONS,
	SHAPES,
	SHAPE_KEYS,
	SKINS,
	SKIN_KEYS,
} from "../../src/theme/tokens.ts";
import {
	THEME_CONFIG,
	applyThemeAttributes,
	buildThemeBootScript,
	normalizeThemePreference,
	persistThemePreference,
	publicCacheIdentity,
	readStoredThemePreference,
	resolveColorMode,
	resolveThemeConfig,
} from "../../src/theme/preferences.ts";

test("five locales, unprefixed default, RTL, fallback annotations, and static UI dictionaries are internally consistent", () => {
	const astroConfig = readText("astro.config.mjs");
	const localeConfig = readJson("site-config/locales.json");
	assert.match(astroConfig, /locales:\s*\["zh-cn",\s*"en",\s*"es",\s*"ru",\s*"ar"\]/);
	assert.match(astroConfig, /defaultLocale:\s*"zh-cn"/);
	assert.match(astroConfig, /prefixDefaultLocale:\s*false/);
	assert.equal(localeConfig.defaultLocale, "zh-cn");
	assert.equal(localeConfig.prefixDefaultLocale, false);
	assert.deepEqual(
		localeConfig.enabledLocales.map((locale) => locale.code),
		["zh-cn", "en", "es", "ru", "ar"],
	);
	assert.equal(localeConfig.enabledLocales.find((locale) => locale.code === "ar").dir, "rtl");

	assert.equal(DEFAULT_LOCALE, "zh-cn");
	assert.deepEqual(
		LOCALE_DEFINITIONS.map((locale) => locale.code),
		["zh-cn", "en", "es", "ru", "ar"],
	);
	assert.equal(localizedPath("zh-cn", "/"), "/");
	assert.equal(localizedPath("zh-cn", "/products/"), "/products/");
	assert.equal(localizedPath("en", "/products/"), "/en/products/");
	assert.equal(localizedPath("ar", "/"), "/ar");
	assert.equal(isRtlLocale("ar"), true);
	assert.equal(isRtlLocale("en"), false);
	assert.equal(resolveRequestLocale({ currentLocale: "ar" }), "ar");
	assert.equal(
		resolveRequestLocale({
			originPathname: "/es/products",
			currentLocale: "en",
			url: new URL("https://example.test/en/products"),
		}),
		"es",
	);
	assert.equal(resolveRequestLocale({ url: new URL("https://example.test/en/products/") }), "en");
	assert.equal(resolveRequestLocale({ url: new URL("https://example.test/products/") }), "zh-cn");
	assert.equal(stripLocalePrefix("/ar/products/"), "/products/");
	assert.equal(stripLocalePrefix("/products/"), "/products/");

	const links = buildLanguageLinks("/en/products/demo/", "en");
	assert.equal(links.length, 5);
	assert.equal(links.find((link) => link.code === "zh-cn").href, "/products/demo/");
	assert.equal(links.find((link) => link.code === "en").href, "/en/products/demo/");
	assert.equal(links.find((link) => link.code === "ar").href, "/ar/products/demo/");
	assert.equal(links.find((link) => link.code === "ar").dir, "rtl");
	const fallbackTargets = buildLanguageLinks("/en/products/demo/", "en", {
		"zh-cn": "/products/",
		en: "/products/",
		es: "/products/",
		ru: "/products/",
		ar: "/products/",
	});
	assert.equal(fallbackTargets.find((link) => link.code === "ar").href, "/ar/products/");

	const defaultKeys = Object.keys(UI_DICTIONARIES["zh-cn"]).sort();
	for (const locale of ["zh-cn", "en", "es", "ru", "ar"]) {
		assert.deepEqual(Object.keys(UI_DICTIONARIES[locale]).sort(), defaultKeys, `${locale} UI keys must match`);
		for (const key of defaultKeys) {
			assert.equal(typeof UI_DICTIONARIES[locale][key], "string");
			assert.ok(UI_DICTIONARIES[locale][key].trim().length > 0, `${locale}.${key} must not be empty`);
		}
	}
	assert.notEqual(UI_DICTIONARIES["zh-cn"]["nav.home"], UI_DICTIONARIES.en["nav.home"]);
	assert.notEqual(UI_DICTIONARIES.en["nav.home"], UI_DICTIONARIES.es["nav.home"]);
	assert.equal(UI_REVIEW_STATUS["zh-cn"], "source");
	assert.equal(UI_REVIEW_STATUS.en, "draft");

	const english = createTranslator("en");
	assert.equal(english.locale, "en");
	assert.equal(english.t("nav.products"), "Products");
	assert.equal(english.t("content.archiveTag", { label: "Test" }), "Tag: Test");

	const dictionariesWithMissing = {
		...UI_DICTIONARIES,
		en: { ...UI_DICTIONARIES.en, "nav.cases": undefined },
	};
	const missing = resolveUiString("en", "nav.cases", {}, dictionariesWithMissing);
	assert.equal(missing.isFallback, true);
	assert.equal(missing.renderedLocale, "zh-cn");
	assert.equal(missing.requestedLocale, "en");
	assert.equal(missing.translated, false);
	assert.equal(missing.missing, true);
	assert.equal(missing.text, UI_DICTIONARIES["zh-cn"]["nav.cases"]);

	const contentFallback = describeContentLocale("ar", "zh-cn");
	assert.equal(contentFallback.requested, "ar");
	assert.equal(contentFallback.renderedLocale, "zh-cn");
	assert.equal(contentFallback.isFallback, true);
	assert.equal(contentFallback.translated, false);
	assert.equal(contentFallback.renderedBcp47, "zh-CN");

	const base = readText("src/layouts/Base.astro");
	assert.match(base, /dir=\{localeDefinition\.dir\}/);
	assert.match(base, /lang=\{localeDefinition\.bcp47\}/);
});

function astroFallbackMap() {
	const source = readText("astro.config.mjs");
	const block = source.match(/fallback:\s*\{([\s\S]*?)\}/)?.[1];
	assert.ok(block, "astro.config.mjs must declare i18n.fallback");
	return Object.fromEntries(
		[...block.matchAll(/([a-z-]+):\s*"([^"]+)"/g)].map((match) => [match[1], match[2]]),
	);
}

test("B-04 fallback chain aligns Astro routes and EmDash content: en -> zh-cn, es/ru/ar -> en -> zh-cn", () => {
	const fallback = astroFallbackMap();
	assert.deepEqual(fallback, {
		en: "zh-cn",
		es: "en",
		ru: "en",
		ar: "en",
	});
	const localeConfig = readJson("site-config/locales.json");
	for (const entry of localeConfig.enabledLocales) {
		if (entry.code === "zh-cn") continue;
		assert.deepEqual(entry.fallbackChain, fallback[entry.code] === "zh-cn" ? ["zh-cn"] : ["en", "zh-cn"]);
	}

	// Actual Astro fallback route generation: direct default fallback routes are
	// created for en; es/ru/ar are reached through the runtime fallback chain.
	const fakeRoutes = [
		{ route: "/", type: "page", pattern: /^\/$/, fallbackRoutes: [] },
		{ route: "/products", type: "page", pattern: /^\/products\/?$/, fallbackRoutes: [] },
		{ route: "/en/products", type: "page", pattern: /^\/en\/products\/?$/, fallbackRoutes: [] },
		{
			route: "/products/[slug]",
			type: "page",
			pattern: /^\/products\/([^/]+)\/?$/,
			fallbackRoutes: [],
		},
	];
	createI18nFallbackRoutes(
		fakeRoutes,
		{
			locales: ["zh-cn", "en", "es", "ru", "ar"],
			defaultLocale: "zh-cn",
			fallback,
			routing: { prefixDefaultLocale: false, fallbackType: "rewrite" },
		},
		{ base: "/", trailingSlash: "ignore", buildFormat: "directory" },
	);
	const enProductsRoute = fakeRoutes.find((route) => route.route === "/en/products");
	assert.deepEqual(
		enProductsRoute.fallbackRoutes.map((route) => route.route),
		["/es/products", "/ru/products", "/ar/products"],
	);
	assert.equal(
		fakeRoutes.find((route) => route.route === "/products").fallbackRoutes.length,
		0,
		"actual /en mirror must replace the one-hop default fallback route",
	);

	const fallbackInput = {
		responseStatus: 404,
		fallback,
		fallbackType: "rewrite",
		locales: ["zh-cn", "en", "es", "ru", "ar"],
		defaultLocale: "zh-cn",
		strategy: "pathname-prefix-other-locales",
	};
	assert.deepEqual(computeFallbackRoute({ ...fallbackInput, pathname: "/es/products" }), {
		type: "rewrite",
		pathname: "/en/products",
	});
	assert.deepEqual(computeFallbackRoute({ ...fallbackInput, pathname: "/ar/products/demo" }), {
		type: "rewrite",
		pathname: "/en/products/demo",
	});
	assert.deepEqual(computeFallbackRoute({ ...fallbackInput, pathname: "/en/products" }), {
		type: "rewrite",
		pathname: "/products",
	});

	const previousEmDashConfig = getEmDashI18nConfig();
	try {
		setEmDashI18nConfig({
			defaultLocale: "zh-cn",
			locales: ["zh-cn", "en", "es", "ru", "ar"],
			fallback,
			prefixDefaultLocale: false,
		});
		assert.deepEqual(getFallbackChain("zh-cn"), ["zh-cn"]);
		assert.deepEqual(getFallbackChain("en"), ["en", "zh-cn"]);
		assert.deepEqual(getFallbackChain("es"), ["es", "en", "zh-cn"]);
		assert.deepEqual(getFallbackChain("ru"), ["ru", "en", "zh-cn"]);
		assert.deepEqual(getFallbackChain("ar"), ["ar", "en", "zh-cn"]);
	} finally {
		setEmDashI18nConfig(previousEmDashConfig);
	}

	const arFallback = describeContentLocale("ar", "en");
	assert.equal(arFallback.requested, "ar");
	assert.equal(arFallback.renderedLocale, "en");
	assert.equal(arFallback.isFallback, true);
	assert.equal(arFallback.translated, false);
	assert.equal(arFallback.renderedBcp47, "en");
	assert.equal(arFallback.renderedDir, "ltr");
	assert.equal(isRtlLocale(arFallback.requested), true);

	// Every request-locale entry point keeps the original requested locale
	// across Astro fallback rewrites by reading Astro.originPathname.
	assert.match(readText("src/layouts/Base.astro"), /Astro\.originPathname/);
	for (const file of [
		"src/layouts/ContentCenterListPage.astro",
		"src/layouts/ContentCenterDetailPage.astro",
		"src/pages/index.astro",
		"src/pages/about.astro",
		"src/pages/contact.astro",
		"src/pages/privacy.astro",
		"src/pages/search.astro",
		"src/pages/404.astro",
		"src/pages/[slug].astro",
		"src/pages/posts/index.astro",
		"src/pages/posts/[slug].astro",
		"src/pages/tag/[slug].astro",
		"src/pages/category/[slug].astro",
	]) {
		assert.match(
			readText(file),
			/originPathname:\s*Astro\.originPathname/,
			`${file} must preserve the original requested locale`,
		);
	}
});

test("B-05 about/privacy and Starter CMS pages consume real fallbackLocale values", () => {
	const expectedFallbacks = [
		["zh-cn", undefined, "zh-cn", false],
		["en", "zh-cn", "zh-cn", true],
		["es", "en", "en", true],
		["ru", "en", "en", true],
		["ar", "en", "en", true],
	];
	for (const [requested, fallback, rendered, isFallback] of expectedFallbacks) {
		const result = describeContentLocale(requested, fallback);
		assert.equal(result.renderedLocale, rendered);
		assert.equal(result.isFallback, isFallback);
		assert.equal(result.translated, !isFallback);
		assert.ok(result.renderedBcp47.length > 0);
		assert.ok(["ltr", "rtl"].includes(result.renderedDir));
	}

	for (const file of [
		"src/pages/about.astro",
		"src/pages/privacy.astro",
		"src/pages/[slug].astro",
		"src/pages/posts/[slug].astro",
	]) {
		const source = readText(file);
		assert.match(source, /TranslationFallbackNotice/, `${file} must render fallback notice`);
		assert.match(source, /fallbackLocale/, `${file} must consume actual fallbackLocale`);
	}
	for (const file of [
		"src/pages/posts/index.astro",
		"src/pages/tag/[slug].astro",
		"src/pages/category/[slug].astro",
		"src/components/content/ContentCard.astro",
	]) {
		const source = readText(file);
		assert.match(source, /describeContentLocale/, `${file} must resolve per-entry fallback locale`);
		assert.match(source, /fallback\.renderedIn/, `${file} must display missing-translation marker`);
	}
});

test("B-06 ar-to-en notices stay RTL while only fallback CMS data receives en/LTR and InquiryForm stays RTL", async () => {
	const arFallback = describeContentLocale("ar", "en");
	const arNoticeHtml = await renderAstroComponent(
		"src/components/common/TranslationFallbackNotice.astro",
		{
			resolution: arFallback,
			missingLabel: UI_DICTIONARIES.ar["fallback.missingTranslation"],
			renderedInTemplate: UI_DICTIONARIES.ar["fallback.renderedIn"],
		},
	);
	const arNoticeTag = openingTag(arNoticeHtml, "aside");
	assert.match(arNoticeTag, /\blang="ar"/);
	assert.match(arNoticeTag, /\bdir="rtl"/);
	assert.equal(/\blang="en"/.test(arNoticeTag), false);
	assert.equal(/\bdir="ltr"/.test(arNoticeTag), false);
	assert.ok(arNoticeHtml.includes(UI_DICTIONARIES.ar["fallback.missingTranslation"]));
	assert.ok(arNoticeHtml.includes("English"));

	const enFallback = describeContentLocale("en", "zh-cn");
	const enNoticeHtml = await renderAstroComponent(
		"src/components/common/TranslationFallbackNotice.astro",
		{
			resolution: enFallback,
			missingLabel: UI_DICTIONARIES.en["fallback.missingTranslation"],
			renderedInTemplate: UI_DICTIONARIES.en["fallback.renderedIn"],
		},
	);
	const enNoticeTag = openingTag(enNoticeHtml, "aside");
	assert.match(enNoticeTag, /\blang="en"/);
	assert.match(enNoticeTag, /\bdir="ltr"/);
	assert.ok(enNoticeHtml.includes("简体中文"));

	const noFallbackHtml = await renderAstroComponent(
		"src/components/common/TranslationFallbackNotice.astro",
		{
			resolution: describeContentLocale("ar", "ar"),
			missingLabel: UI_DICTIONARIES.ar["fallback.missingTranslation"],
			renderedInTemplate: UI_DICTIONARIES.ar["fallback.renderedIn"],
		},
	);
	assert.equal(/<aside\b/.test(noFallbackHtml), false);

	const assertGatedFallbackVariables = (parsed) => {
		const langInitializer = variableInitializerSource(parsed, "fallbackContentLang") ?? "";
		const dirInitializer = variableInitializerSource(parsed, "fallbackContentDir") ?? "";
		assert.match(
			langInitializer,
			/fallbackDescription(?:\?\.|\.)isFallback[\s\S]*fallbackDescription\.renderedBcp47[\s\S]*undefined/,
			`${parsed.relativePath} must gate fallback lang on isFallback`,
		);
		assert.match(
			dirInitializer,
			/fallbackDescription(?:\?\.|\.)isFallback[\s\S]*fallbackDescription\.renderedDir[\s\S]*undefined/,
			`${parsed.relativePath} must gate fallback dir on isFallback`,
		);
	};

	for (const file of ["src/pages/about.astro", "src/pages/privacy.astro"]) {
		const parsed = parseAstro(file);
		assertGatedFallbackVariables(parsed);
		const notice = elementsNamed(parsed, "TranslationFallbackNotice")[0];
		assert.ok(notice, `${file} must render the fallback notice`);
		assert.equal(hasLanguageAttributes(notice.element), false);
		assert.equal(hasAttributedAncestor(notice), false, `${file} notice must inherit requested language`);

		const prose = elements(parsed).filter((entry) => classIncludes(parsed, entry.element, "prose"));
		assert.equal(prose.length, 1, `${file} must have one CMS content region`);
		assert.equal(hasLanguageAttributes(prose[0].element), false);
		assert.equal(hasAttributedAncestor(prose[0]), false);

		const portableText = elementsNamed(parsed, "PortableTextBody")[0];
		assert.ok(portableText, `${file} must render CMS content through PortableTextBody`);
		assert.equal(hasAttributedAncestor(portableText), false);
		assert.match(
			expressionSource(parsed, elementAttribute(portableText.element, "contentLang")),
			/fallbackContentLang/,
		);
		assert.match(
			expressionSource(parsed, elementAttribute(portableText.element, "contentDir")),
			/fallbackContentDir/,
		);

		const header = elementsNamed(parsed, "header")[0];
		assert.ok(header);
		assert.equal(hasLanguageAttributes(header.element), false);
		assert.equal(hasAttributedAncestor(header), false, `${file} request-language UI header must not inherit fallback lang`);

		const languageNodes = elements(parsed).filter((entry) => hasLanguageAttributes(entry.element));
		assert.equal(languageNodes.length, 0, `${file} must not place lang/dir on a shared wrapper`);
	}

	{
		const parsed = parseAstro("src/layouts/ContentCenterDetailPage.astro");
		assertGatedFallbackVariables(parsed);
		const article = elementsNamed(parsed, "article").find((entry) =>
			classIncludes(parsed, entry.element, "detail-layout"),
		);
		assert.ok(article);
		assert.equal(hasLanguageAttributes(article.element), false);
		assert.equal(hasAttributedAncestor(article), false);

		const notice = elementsNamed(parsed, "TranslationFallbackNotice")[0];
		assert.ok(notice);
		assert.equal(hasLanguageAttributes(notice.element), false);
		assert.equal(hasAttributedAncestor(notice), false);

		const inquiry = elementsNamed(parsed, "InquiryForm");
		assert.ok(inquiry.length > 0);
		for (const entry of inquiry) {
			assert.equal(hasLanguageAttributes(entry.element), false);
			assert.equal(hasAttributedAncestor(entry), false, "InquiryForm must retain requested ar/rtl context");
		}

		const heading = elementsNamed(parsed, "h1")[0];
		assert.ok(heading);
		assert.match(expressionSource(parsed, elementAttribute(heading.element, "lang")), /fallbackContentLang/);
		assert.match(expressionSource(parsed, elementAttribute(heading.element, "dir")), /fallbackContentDir/);

		const languageNodes = elements(parsed).filter((entry) => hasLanguageAttributes(entry.element));
		assert.deepEqual(
			[...new Set(languageNodes.map((entry) => elementName(entry.element)))].sort(),
			["h1", "p"],
			"detail page language markers must cover only the CMS title and excerpt",
		);
		assert.ok(languageNodes.filter((entry) => elementName(entry.element) === "h1").length >= 1);
		assert.ok(languageNodes.filter((entry) => elementName(entry.element) === "p").length >= 1);
		for (const entry of languageNodes) {
			assert.equal(hasAttributedAncestor(entry), false);
			assert.match(expressionSource(parsed, elementAttribute(entry.element, "lang")), /fallbackContentLang/);
			assert.match(expressionSource(parsed, elementAttribute(entry.element, "dir")), /fallbackContentDir/);
		}

		for (const name of [
			"MediaFigure",
			"RepeaterGallery",
			"PortableTextBody",
			"AttributeTable",
			"ConditionList",
			"RepeaterList",
			"RepeaterSteps",
			"TextSection",
			"SourceList",
			"CtaBlock",
		]) {
			const nodes = elementsNamed(parsed, name);
			assert.ok(nodes.length > 0, `detail page must render ${name}`);
			for (const entry of nodes) {
				assert.equal(hasAttributedAncestor(entry), false, `${name} must not be wrapped by fallback lang/dir`);
				assert.match(expressionSource(parsed, elementAttribute(entry.element, "contentLang")), /fallbackContentLang/);
				assert.match(expressionSource(parsed, elementAttribute(entry.element, "contentDir")), /fallbackContentDir/);
			}
		}
		for (const entry of elementsNamed(parsed, "CtaBlock")) {
			assert.doesNotMatch(
				expressionSource(parsed, elementAttribute(entry.element, "label")),
				/content\.ctaDefault/,
				"CtaBlock must receive the raw nullable CMS label so its UI fallback is not marked as fallback content",
			);
			assert.match(
				expressionSource(parsed, elementAttribute(entry.element, "fallbackLabel")),
				/content\.ctaDefault/,
			);
		}

		for (const name of ["time", "VerificationBadge", "RelatedContent", "Breadcrumbs"]) {
			for (const entry of elementsNamed(parsed, name)) {
				assert.equal(hasLanguageAttributes(entry.element), false);
				assert.equal(hasAttributedAncestor(entry), false, `${name} UI must remain in requested locale`);
			}
		}
	}

	{
		const parsed = parseAstro("src/components/content/ContentCard.astro");
		assertGatedFallbackVariables(parsed);
		const article = elementsNamed(parsed, "article")[0];
		assert.ok(article);
		assert.equal(hasLanguageAttributes(article.element), false);
		assert.equal(hasAttributedAncestor(article), false);

		const languageNodes = elements(parsed).filter((entry) => hasLanguageAttributes(entry.element));
		assert.deepEqual(languageNodes.map((entry) => elementName(entry.element)).sort(), ["h2", "p"]);
		for (const entry of languageNodes) {
			assert.equal(hasAttributedAncestor(entry), false);
			assert.match(expressionSource(parsed, elementAttribute(entry.element, "lang")), /fallbackContentLang/);
			assert.match(expressionSource(parsed, elementAttribute(entry.element, "dir")), /fallbackContentDir/);
		}

		const media = elementsNamed(parsed, "MediaFigure")[0];
		assert.ok(media);
		assert.match(expressionSource(parsed, elementAttribute(media.element, "contentLang")), /fallbackContentLang/);
		assert.match(expressionSource(parsed, elementAttribute(media.element, "contentDir")), /fallbackContentDir/);

		const chips = elementsNamed(parsed, "span").filter((entry) =>
			classIncludes(parsed, entry.element, "chip"),
		);
		assert.ok(chips.length > 0);
		for (const entry of chips) {
			assert.equal(hasLanguageAttributes(entry.element), false);
			assert.equal(hasAttributedAncestor(entry), false, "fallback UI marker must stay request-language");
		}
		for (const entry of elementsNamed(parsed, "time")) {
			assert.equal(hasLanguageAttributes(entry.element), false);
			assert.equal(hasAttributedAncestor(entry), false);
		}
	}

	for (const file of ["src/pages/[slug].astro", "src/pages/posts/[slug].astro"]) {
		const parsed = parseAstro(file);
		assertGatedFallbackVariables(parsed);
		const notice = elementsNamed(parsed, "TranslationFallbackNotice")[0];
		assert.ok(notice);
		assert.equal(hasLanguageAttributes(notice.element), false);
		assert.equal(hasAttributedAncestor(notice), false);

		const article = elementsNamed(parsed, "article")[0];
		assert.ok(article);
		assert.equal(hasLanguageAttributes(article.element), false);
		assert.equal(hasAttributedAncestor(article), false);

		const languageNodes = elements(parsed).filter((entry) => hasLanguageAttributes(entry.element));
		const expectedLanguageNodes = file.endsWith("posts/[slug].astro")
			? ["div", "div", "h1"]
			: ["div", "h1"];
		assert.deepEqual(
			languageNodes.map((entry) => elementName(entry.element)).sort(),
			expectedLanguageNodes,
		);
		for (const entry of languageNodes) {
			assert.equal(hasAttributedAncestor(entry), false);
			assert.match(expressionSource(parsed, elementAttribute(entry.element, "lang")), /fallbackContentLang/);
			assert.match(expressionSource(parsed, elementAttribute(entry.element, "dir")), /fallbackContentDir/);
		}

		if (file.endsWith("posts/[slug].astro")) {
			for (const name of ["Image", "PortableText"]) {
				const contentNodes = elementsNamed(parsed, name);
				assert.ok(contentNodes.length > 0);
				for (const entry of contentNodes) {
					assert.equal(
						hasAttributedAncestor(entry, ["lang", "dir"]),
						true,
						`${name} must sit inside a fallback-marked CMS region`,
					);
				}
			}
			for (const name of ["time", "WidgetArea"]) {
				for (const entry of elementsNamed(parsed, name)) {
					assert.equal(hasLanguageAttributes(entry.element), false);
					assert.equal(hasAttributedAncestor(entry), false);
				}
			}
			for (const entry of elementsNamed(parsed, "a")) {
				assert.equal(hasAttributedAncestor(entry), false, "post taxonomy navigation must keep request-language context");
			}
		}
	}

	for (const file of [
		"src/pages/posts/index.astro",
		"src/pages/tag/[slug].astro",
		"src/pages/category/[slug].astro",
	]) {
		const parsed = parseAstro(file);
		const listItem = elementsNamed(parsed, "li")[0];
		assert.ok(listItem);
		assert.equal(hasLanguageAttributes(listItem.element), false);
		assert.equal(hasAttributedAncestor(listItem), false);

		const languageNodes = elements(parsed).filter((entry) => hasLanguageAttributes(entry.element));
		assert.deepEqual(languageNodes.map((entry) => elementName(entry.element)).sort(), ["div", "h2", "p"]);
		for (const entry of languageNodes) {
			assert.equal(hasAttributedAncestor(entry), false);
			assert.match(expressionSource(parsed, elementAttribute(entry.element, "lang")), /fallbackDescription\?\.isFallback.*renderedBcp47/);
			assert.match(expressionSource(parsed, elementAttribute(entry.element, "dir")), /fallbackDescription\?\.isFallback.*renderedDir/);
		}

		const fallbackMarkers = elementsNamed(parsed, "p").filter((entry) =>
			classIncludes(parsed, entry.element, "chip"),
		);
		assert.ok(fallbackMarkers.length > 0);
		for (const entry of fallbackMarkers) {
			assert.equal(hasLanguageAttributes(entry.element), false);
			assert.equal(hasAttributedAncestor(entry), false);
		}
	}

	const scopedContentElements = new Map([
		["src/components/content/PortableTextBody.astro", [["div"], []]],
		["src/components/content/MediaFigure.astro", [["figure"], []]],
		["src/components/content/RepeaterGallery.astro", [["ul"], ["h2"]]],
		["src/components/content/AttributeTable.astro", [["td"], ["h2", "caption", "th"]]],
		["src/components/content/ConditionList.astro", [["p"], ["h2", "h3"]]],
		["src/components/content/TextSection.astro", [["p"], ["h2"]]],
		["src/components/content/RepeaterList.astro", [["ul"], ["h2"]]],
		["src/components/content/RepeaterSteps.astro", [["ol"], ["h2"]]],
		["src/components/content/SourceList.astro", [["ul"], ["h2"]]],
		["src/components/content/CtaBlock.astro", [["a"], []]],
	]);
	for (const [file, [contentElements, uiElements]] of scopedContentElements) {
		const parsed = parseAstro(file);
		for (const name of contentElements) {
			const nodes = elementsNamed(parsed, name);
			assert.ok(nodes.length > 0, `${file} must have a ${name} content region`);
			for (const entry of nodes) {
				assert.equal(hasAttributedAncestor(entry), false);
				const lang = expressionSource(parsed, elementAttribute(entry.element, "lang"));
				const dir = expressionSource(parsed, elementAttribute(entry.element, "dir"));
				assert.match(lang || expressionSource(parsed, elementAttribute(entry.element, "contentLang")), /contentLang/);
				assert.match(dir || expressionSource(parsed, elementAttribute(entry.element, "contentDir")), /contentDir/);
			}
		}
		for (const name of uiElements) {
			for (const entry of elementsNamed(parsed, name)) {
				assert.equal(hasLanguageAttributes(entry.element), false, `${file} ${name} is UI and must not be fallback-marked`);
				assert.equal(hasAttributedAncestor(entry), false);
			}
		}
	}

	const ctaSource = parseAstro("src/components/content/CtaBlock.astro");
	const ctaLang = expressionSource(ctaSource, elementAttribute(elementsNamed(ctaSource, "a")[0].element, "lang"));
	assert.match(ctaLang, /contentLabel\s*\?\s*contentLang\s*:\s*undefined/);
});

test("B-06-R1 about/privacy placeholders stay request-language while only actual CMS Portable Text content carries fallback attributes", () => {
	const arToEn = describeContentLocale("ar", "en");
	assert.equal(arToEn.requested, "ar");
	assert.equal(arToEn.renderedLocale, "en");
	assert.equal(arToEn.renderedBcp47, "en");
	assert.equal(arToEn.renderedDir, "ltr");
	assert.equal(arToEn.isFallback, true);
	assert.equal(arToEn.translated, false);
	assert.equal(isRtlLocale(arToEn.requested), true);

	const arWithoutFallback = describeContentLocale("ar", undefined);
	assert.equal(arWithoutFallback.requested, "ar");
	assert.equal(arWithoutFallback.renderedLocale, "ar");
	assert.equal(arWithoutFallback.isFallback, false);
	assert.equal(arWithoutFallback.translated, true);

	const pageCases = [
		{
			file: "src/pages/about.astro",
			wrapper: "section",
			placeholderKeys: ["about.placeholder"],
		},
		{
			file: "src/pages/privacy.astro",
			wrapper: "article",
			placeholderKeys: [
				"privacy.placeholder",
				"privacy.dataUse",
				"privacy.rights",
				"privacy.reviewNote",
			],
		},
	];

	for (const { file, wrapper, placeholderKeys } of pageCases) {
		const parsed = parseAstro(file);

		// Fallback locale variables remain gated by isFallback, so neither an
		// entry-less request nor a non-fallback request can mark placeholder UI.
		const langInitializer = variableInitializerSource(parsed, "fallbackContentLang") ?? "";
		const dirInitializer = variableInitializerSource(parsed, "fallbackContentDir") ?? "";
		assert.match(
			langInitializer,
			/fallbackDescription\.isFallback[\s\S]*fallbackDescription\.renderedBcp47[\s\S]*undefined/,
		);
		assert.match(
			dirInitializer,
			/fallbackDescription\.isFallback[\s\S]*fallbackDescription\.renderedDir[\s\S]*undefined/,
		);

		// No static wrapper, form, placeholder, or header in these pages may
		// carry fallback language. The only fallback metadata is passed to
		// PortableTextBody for the CMS-content branch.
		const prose = elements(parsed).filter((entry) => classIncludes(parsed, entry.element, "prose"));
		assert.equal(prose.length, 1);
		assert.equal(elementName(prose[0].element), wrapper);
		assert.equal(hasLanguageAttributes(prose[0].element), false);
		assert.equal(hasAttributedAncestor(prose[0]), false);
		assert.equal(elements(parsed).filter((entry) => hasLanguageAttributes(entry.element)).length, 0);

		const conditional = astNodes(parsed, "ConditionalExpression").find((node) =>
			/entry\s*&&\s*typeof\s+data\.content\s*!==\s*["']undefined["']/.test(
				nodeSource(parsed, node.test),
			),
		);
		assert.ok(conditional, `${file} must explicitly branch on CMS content presence`);
		const contentTestSource = nodeSource(parsed, conditional.test).trim();
		assert.match(
			contentTestSource,
			/^\s*entry\s*&&\s*typeof\s+data\.content\s*!==\s*["']undefined["']\s*$/,
		);

		// CMS-content branch: entry exists and data.content is defined. The
		// branch itself stays unannotated; PortableTextBody receives fallback
		// props and renders them only for a non-empty block list.
		const cmsBranches = elementsNamed(parsed, "PortableTextBody").filter((entry) =>
			nodeContains(conditional.consequent, entry.element),
		);
		assert.equal(cmsBranches.length, 1, `${file} must contain one CMS Portable Text branch`);
		const cmsBranch = cmsBranches[0];
		assert.equal(hasLanguageAttributes(cmsBranch.element), false);
		assert.equal(hasAttributedAncestor(cmsBranch), false);
		assert.match(expressionSource(parsed, elementAttribute(cmsBranch.element, "value")), /data\.content/);
		assert.match(
			expressionSource(parsed, elementAttribute(cmsBranch.element, "contentLang")),
			/fallbackContentLang/,
		);
		assert.match(
			expressionSource(parsed, elementAttribute(cmsBranch.element, "contentDir")),
			/fallbackContentDir/,
		);

		// Placeholder branch: selected when entry is missing or fallback entry
		// exists without data.content. Every request-language placeholder must
		// remain outside any fallback language container.
		const placeholderParagraphs = elementsNamed(parsed, "p").filter((entry) =>
			nodeContains(conditional.alternate, entry.element),
		);
		assert.equal(placeholderParagraphs.length, placeholderKeys.length);
		const placeholderSources = placeholderParagraphs.map((entry) =>
			nodeSource(parsed, entry.element),
		);
		for (const key of placeholderKeys) {
			const index = placeholderSources.findIndex((source) => source.includes(`t("${key}")`));
			assert.notEqual(index, -1, `${file} must cover ${key} in the placeholder branch`);
			const paragraph = placeholderParagraphs[index];
			assert.equal(hasLanguageAttributes(paragraph.element), false);
			assert.equal(
				hasAttributedAncestor(paragraph),
				false,
				`${file} ${key} must keep requested ar/rtl language`,
			);
		}

		// Exercise the actual test expression from the Astro branch against
		// the required request/fallback/entry combinations.
		const selectBranch = (entryValue, dataValue) =>
			vm.runInNewContext(`Boolean(${contentTestSource})`, {
				entry: entryValue,
				data: dataValue,
			})
				? conditional.consequent
				: conditional.alternate;
		const fallbackEntry = { id: "en/about", data: { slug: "about" } };
		const fallbackWithoutContent = selectBranch(fallbackEntry, { slug: "about" });
		for (const paragraph of placeholderParagraphs) {
			assert.equal(
				nodeContains(fallbackWithoutContent, paragraph.element),
				true,
				`${file} must choose the request-language placeholder when an entry exists but data.content is undefined`,
			);
		}
		const missingEntry = selectBranch(null, {});
		for (const paragraph of placeholderParagraphs) {
			assert.equal(
				nodeContains(missingEntry, paragraph.element),
				true,
				`${file} must choose the request-language placeholder when no entry exists`,
			);
		}
		const withCmsContent = selectBranch(fallbackEntry, {
			slug: "about",
			content: [{ _type: "block", children: [] }],
		});
		assert.equal(
			nodeContains(withCmsContent, cmsBranch.element),
			true,
			`${file} must choose the Portable Text branch when CMS content exists`,
		);
	}

	// PortableTextBody itself guards the fallback attributes with a non-empty
	// block list, so even the CMS branch emits en/ltr only when it actually
	// renders CMS content.
	const portableParsed = parseAstro("src/components/content/PortableTextBody.astro");
	const portableProse = elementsNamed(portableParsed, "div").find((entry) =>
		classIncludes(portableParsed, entry.element, "prose"),
	);
	assert.ok(portableProse);
	assert.match(
		expressionSource(portableParsed, elementAttribute(portableProse.element, "lang")),
		/contentLang/,
	);
	assert.match(
		expressionSource(portableParsed, elementAttribute(portableProse.element, "dir")),
		/contentDir/,
	);
	const blockGuards = astNodes(portableParsed, "LogicalExpression").filter(
		(node) =>
			/blocks\.length\s*>\s*0/.test(nodeSource(portableParsed, node.left)) &&
			nodeContains(node, portableProse.element),
	);
	assert.equal(blockGuards.length, 1, "fallback lang/dir must be guarded by blocks.length > 0");
});

test("theme config exposes 10 skins, 4 materials plus base, 3 modes, RTL-safe CSS, and accessibility fallbacks", () => {
	const themeConfig = readJson("site-config/theme.json");
	assert.deepEqual(themeConfig.allowed.skins, [
		"klein",
		"prussian",
		"vandyke",
		"burgundy",
		"china",
		"marrs",
		"violet",
		"hermes",
		"tiffany",
		"schoen",
	]);
	assert.deepEqual(themeConfig.allowed.materials, [
		"base",
		"industrial-crisp",
		"soft-elevated",
		"glass-clean",
		"editorial-flat",
	]);
	assert.deepEqual(themeConfig.allowed.modes, ["light", "dark", "system"]);
	assert.deepEqual(themeConfig.allowed.shapes, ["sharp", "refined", "soft", "editorial"]);
	assert.deepEqual(themeConfig.allowed.densities, ["comfortable", "compact"]);
	assert.deepEqual(themeConfig.allowed.motions, ["system", "standard", "reduced"]);
	assert.deepEqual(themeConfig.siteVisitorControls, {
		skin: true,
		material: true,
		mode: true,
		shape: true,
		density: true,
		motion: true,
	});
	assert.equal(themeConfig.persistence.entersUrl, false);
	assert.equal(themeConfig.persistence.entersCms, false);
	assert.equal(themeConfig.persistence.entersPublicCacheKey, false);

	assert.deepEqual(SKIN_KEYS, themeConfig.allowed.skins);
	assert.deepEqual(MATERIAL_KEYS, themeConfig.allowed.materials);
	assert.deepEqual([...MODES], themeConfig.allowed.modes);
	assert.deepEqual(SHAPE_KEYS, themeConfig.allowed.shapes);
	assert.deepEqual([...DENSITIES], themeConfig.allowed.densities);
	assert.deepEqual([...MOTIONS], themeConfig.allowed.motions);
	assert.equal(SKINS.length, 10);
	assert.equal(MATERIALS.length, 5);
	assert.equal(SHAPES.length, 4);
	for (const skin of SKINS) {
		for (const token of ["primary", "primaryText", "primaryTextDark", "onPrimary"]) {
			assert.match(skin[token], /^#[0-9A-F]{6}$/i, `${skin.key}.${token}`);
		}
	}

	const skinsCss = readText("src/theme/skins.css");
	for (const skin of SKIN_KEYS) {
		assert.ok(skinsCss.includes(`[data-skin="${skin}"]`), `missing skin selector ${skin}`);
	}
	const modesCss = readText("src/theme/modes.css");
	for (const selector of ['[data-mode="light"]', '[data-mode="dark"]', '[data-mode="system"]']) {
		assert.ok(modesCss.includes(selector), `missing ${selector}`);
	}
	assert.ok(modesCss.includes("prefers-color-scheme: dark"));

	const materialsCss = readText("src/theme/materials.css");
	for (const material of MATERIAL_KEYS) {
		assert.ok(materialsCss.includes(`[data-material="${material}"]`), `missing material ${material}`);
	}
	assert.ok(materialsCss.includes("prefers-reduced-transparency"));
	const shapesCss = readText("src/theme/shapes.css");
	for (const shape of SHAPE_KEYS) {
		assert.ok(shapesCss.includes(`[data-shape="${shape}"]`), `missing shape ${shape}`);
	}
	const experienceCss = readText("src/theme/experience.css");
	assert.ok(experienceCss.includes('[data-density="compact"]'));
	assert.ok(experienceCss.includes('[data-motion="system"]'));
	assert.ok(experienceCss.includes('[data-motion="standard"]'));
	assert.ok(experienceCss.includes("prefers-reduced-motion: reduce"));
	const globalCss = readText("src/theme/global.css");
	assert.ok(globalCss.includes("prefers-reduced-motion"));
	assert.ok(globalCss.includes("forced-colors: active"));
	assert.ok(globalCss.includes("margin-inline"));
	assert.ok(globalCss.includes("padding-inline"));
	assert.ok(globalCss.includes("inset-inline"));
	assert.equal(/(?:margin|padding|border)-(?:left|right)\s*:/.test(globalCss), false);
	assert.equal(/text-align\s*:\s*(?:left|right)\b/.test(globalCss), false);
	assert.equal(/float\s*:\s*(?:left|right)\b/.test(globalCss), false);

	// Material files must never define absolute colours.
	const materialFiles = listFiles("src/theme").filter((file) => /material/i.test(file));
	assert.ok(materialFiles.length > 0);
	for (const file of materialFiles) {
		const source = readText(file.slice(file.indexOf("src/theme/")));
		assert.equal(/#[0-9a-f]{3,8}\b/i.test(source), false, `${file} contains a hex colour`);
		assert.equal(/\brgba?\(/i.test(source), false, `${file} contains an rgb colour`);
		assert.equal(/\bhsla?\(/i.test(source), false, `${file} contains an hsl colour`);
		assert.equal(/\boklch\(/i.test(source), false, `${file} contains an oklch colour`);
	}
	const base = readText("src/layouts/Base.astro");
	assert.ok(base.includes("data-skin"));
	assert.ok(base.includes("data-material"));
	assert.ok(base.includes("data-mode"));
	assert.ok(base.includes("data-shape"));
	assert.ok(base.includes("data-density"));
	assert.ok(base.includes("data-motion"));
});

test("theme preferences persist only in localStorage, reject unknown values, and never enter URLs or cache keys", () => {
	const expectedPreference = {
		skin: "china",
		material: "glass-clean",
		mode: "dark",
		shape: "soft",
		density: "compact",
		motion: "reduced",
	};
	const defaultPreference = {
		skin: "klein",
		material: "base",
		mode: "light",
		shape: "refined",
		density: "comfortable",
		motion: "system",
	};
	const normalized = normalizeThemePreference({
		...expectedPreference,
		locale: "ar",
		url: "/products/?skin=china",
		username: "secret",
	});
	assert.deepEqual(normalized, expectedPreference);
	assert.deepEqual(Object.keys(normalized).sort(), [
		"density",
		"material",
		"mode",
		"motion",
		"shape",
		"skin",
	]);
	assert.deepEqual(
		normalizeThemePreference({
			skin: "unknown",
			material: "unknown",
			mode: "auto",
			shape: "round",
			density: "dense",
			motion: "full",
		}),
		defaultPreference,
	);
	assert.deepEqual(
		normalizeThemePreference(
			expectedPreference,
			{ ...THEME_CONFIG, visitorControls: { ...THEME_CONFIG.visitorControls, skin: false } },
		),
		{ ...expectedPreference, skin: "klein" },
	);
	assert.deepEqual(
		normalizeThemePreference(expectedPreference, resolveThemeConfig(THEME_CONFIG, "site")),
		expectedPreference,
	);

	const store = new Map();
	const storage = {
		getItem: (key) => (store.has(key) ? store.get(key) : null),
		setItem: (key, value) => store.set(key, value),
	};
	const persisted = persistThemePreference(storage, normalized);
	assert.deepEqual(persisted, normalized);
	assert.deepEqual(Object.keys(JSON.parse(store.get(THEME_CONFIG.storageKey))).sort(), [
		"density",
		"material",
		"mode",
		"motion",
		"shape",
		"skin",
	]);
	assert.deepEqual(readStoredThemePreference(storage), normalized);
	assert.deepEqual(
		readStoredThemePreference({ getItem: () => "{bad json", setItem: () => undefined }),
		defaultPreference,
	);
	assert.deepEqual(readStoredThemePreference(null), defaultPreference);

	assert.equal(resolveColorMode("system", true), "dark");
	assert.equal(resolveColorMode("system", false), "light");
	assert.equal(resolveColorMode("light", true), "light");
	assert.equal(resolveColorMode("dark", false), "dark");

	assert.equal(
		publicCacheIdentity("https://example.test/products/?skin=china&material=glass-clean&mode=dark&shape=soft&density=compact&motion=reduced&sort=title&q=door"),
		"/products/?q=door&sort=title",
	);
	assert.equal(
		publicCacheIdentity("https://example.test/products/?theme=dark"),
		"/products/",
	);

	const script = buildThemeBootScript(THEME_CONFIG);
	assert.equal(/location|history|URLSearchParams|fetch\s*\(|document\.cookie/i.test(script), false);
	const document = { documentElement: { dataset: {} } };
	const storedValue = JSON.stringify({
		skin: "tiffany",
		material: "soft-elevated",
		mode: "dark",
		shape: "sharp",
		density: "compact",
		motion: "standard",
		locale: "ar",
		url: "/?skin=china",
	});
	vm.runInNewContext(script, {
		document,
		localStorage: { getItem: () => storedValue, setItem: () => undefined },
	});
	assert.deepEqual(
		{ ...document.documentElement.dataset },
		{
			skin: "tiffany",
			material: "soft-elevated",
			mode: "dark",
			shape: "sharp",
			density: "compact",
			motion: "standard",
		},
	);

	const invalidDocument = { documentElement: { dataset: {} } };
	vm.runInNewContext(script, {
		document: invalidDocument,
		localStorage: { getItem: () => JSON.stringify({ skin: "not-real", material: "none", mode: "auto" }), setItem: () => undefined },
	});
	assert.deepEqual(
		{ ...invalidDocument.documentElement.dataset },
		defaultPreference,
	);

	const target = { dataset: {} };
	applyThemeAttributes(target, normalized);
	assert.deepEqual(target.dataset, normalized);

	const controlsSource = readText("src/components/common/ThemeControls.astro");
	assert.equal(controlsSource.includes("window.location"), false);
	assert.equal(controlsSource.includes("history."), false);
	assert.equal(controlsSource.includes("URLSearchParams"), false);
	assert.ok(controlsSource.includes("localStorage"));
	const preferencesSource = readText("src/theme/preferences.ts");
	assert.equal(preferencesSource.includes("fetch("), false);
	assert.equal(preferencesSource.includes("window.location"), false);
});


test("six-dimensional preferences migrate legacy experience storage and enforce the public-site profile at first paint", () => {
	const records = new Map([
		[
			THEME_CONFIG.storageKey,
			JSON.stringify({ skin: "china", material: "glass-clean", mode: "dark" }),
		],
		[
			THEME_CONFIG.legacyStorageKeys.experience,
			JSON.stringify({ density: "compact", motion: "reduced" }),
		],
	]);
	const storage = {
		getItem: (key) => records.get(key) ?? null,
		setItem: (key, value) => records.set(key, value),
	};
	assert.deepEqual(readStoredThemePreference(storage), {
		skin: "china",
		material: "glass-clean",
		mode: "dark",
		shape: "refined",
		density: "compact",
		motion: "reduced",
	});

	const persisted = persistThemePreference(storage, {
		...readStoredThemePreference(storage),
		shape: "soft",
		motion: "standard",
	});
	assert.equal(persisted.shape, "soft");
	assert.equal(persisted.motion, "standard");
	assert.deepEqual(Object.keys(JSON.parse(records.get(THEME_CONFIG.storageKey))).sort(), [
		"density",
		"material",
		"mode",
		"motion",
		"shape",
		"skin",
	]);
	assert.ok(records.has(THEME_CONFIG.legacyStorageKeys.experience), "migration must not delete the old record");

	const siteConfig = resolveThemeConfig(THEME_CONFIG, "site");
	const siteDocument = { documentElement: { dataset: {} } };
	vm.runInNewContext(buildThemeBootScript(siteConfig), {
		document: siteDocument,
		localStorage: {
			getItem: (key) =>
				key === siteConfig.storageKey
					? JSON.stringify({
							skin: "china",
							material: "glass-clean",
							mode: "dark",
							shape: "soft",
							density: "compact",
							motion: "reduced",
						})
					: null,
			setItem: () => undefined,
		},
	});
	assert.deepEqual({ ...siteDocument.documentElement.dataset }, {
		skin: "china",
		material: "glass-clean",
		mode: "dark",
		shape: "soft",
		density: "compact",
		motion: "reduced",
	});
});

test("Shape, Material, Density and Motion have separate CSS ownership and shared controls", () => {
	const shapes = readText("src/theme/shapes.css");
	for (const [shape, values] of Object.entries({
		sharp: ["2px", "2px", "3px", "2px", "3px"],
		refined: ["14px", "8px", "14px", "10px", "999px"],
		soft: ["22px", "14px", "22px", "18px", "999px"],
		editorial: ["0px", "2px", "0px", "0px", "2px"],
	})) {
		const block = shapes.match(new RegExp(`\\[data-shape="${shape}"\\]\\s*\\{([\\s\\S]*?)\\}`))?.[1];
		assert.ok(block, `missing ${shape} token block`);
		for (const [index, token] of [
			"--shape-card-radius",
			"--shape-control-radius",
			"--shape-panel-radius",
			"--shape-media-radius",
			"--shape-pill-radius",
		].entries()) {
			assert.match(block, new RegExp(`${token}:\\s*${values[index].replace("px", "px")}`));
		}
	}
	assert.ok(shapes.includes("var(--shape-card-radius)"));
	assert.ok(shapes.includes("var(--shape-control-radius)"));
	assert.ok(shapes.includes("var(--shape-panel-radius)"));
	assert.ok(shapes.includes("var(--shape-media-radius)"));
	assert.ok(shapes.includes("var(--shape-pill-radius)"));

	const materials = readText("src/theme/materials.css");
	assert.equal(/--material-(?:radius|card-padding|control-height|section-space|hover-lift|letter-spacing)/.test(materials), false);
	assert.equal(/--(?:shape|density|motion)-/.test(materials), false);
	const experience = readText("src/theme/experience.css");
	assert.match(experience, /--density-control-height:\s*2\.75rem/);
	assert.match(experience, /@media \(prefers-reduced-motion: reduce\)[\s\S]*--motion-hover-lift:\s*0px/);

	const controls = readText("src/components/common/ThemeControls.astro");
	assert.equal(controls.includes("data-experience-key"), false);
	assert.equal(controls.includes("multi-industry-theme:experience:v1"), false);
	for (const key of ["skin", "material", "mode", "shape", "density", "motion"]) {
		assert.ok(controls.includes(`data-theme-key="${key}"`), `missing unified ${key} control`);
	}
	assert.ok(controls.includes("resolveThemeConfig"));
});
