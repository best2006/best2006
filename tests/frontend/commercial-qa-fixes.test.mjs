import assert from "node:assert/strict";
import test from "node:test";
import { listFiles, readText } from "./helpers.mjs";
import {
	classIncludes,
	elementAttribute,
	elementName,
	elements,
	elementsNamed,
	expressionSource,
	parseAstro,
	renderAstroComponent,
	variableInitializerSource,
} from "./astro-semantics.mjs";
import { UI_DICTIONARIES } from "../../src/i18n/index.ts";
import {
	CONTENT_LABEL_REVIEW_STATUS,
	formatLocalizedContentLabel,
	localizeFieldLabel,
	localizeModuleName,
	localizeOptionLabel,
	localizePrimaryModuleOption,
	resolveLocalizedLabel,
} from "../../src/i18n/content-labels.ts";
import {
	CONTENT_CENTERS,
	getEnumLabel,
	getFieldDefinition,
	PACK_DOCUMENT,
} from "../../src/components/content/catalog.ts";
import { buildAttributeRows } from "../../src/components/content/attributes.ts";
import {
	buildListQueryString,
	parseContentCenterQuery,
} from "../../src/components/content/public-query.ts";
import {
	buildNormalizedFilterUrl,
	FILTER_DESKTOP_MEDIA_QUERY,
	normalizeFilterEntries,
	shouldOpenFilterDisclosure,
} from "../../src/components/content/query-params.ts";
import { runCommercialListQuery } from "../../src/components/commercial/public-source.ts";
import { fixtureCollectionLoader } from "../fixtures/commercial-test-fixtures.ts";
import {
	resolveModuleRuntime,
	visibleModuleIds,
} from "../../src/theme/module-visibility.ts";
import { getRobotsDirective } from "../../src/components/seo/seo-policy.ts";
import { SKINS } from "../../src/theme/tokens.ts";
import {
	computeThemeContrastMatrix,
	getThemeCssTokens,
} from "./theme-contrast.mjs";

const CJK_RE = /[\u3400-\u9fff]/;
const DRAFT_LOCALES = ["en", "es", "ru", "ar"];
const CONDITION_FIELDS = [
	"problem_statement",
	"solution_definition",
	"applicable_conditions",
	"exclusion_conditions",
];

const V6_MASTER_SKINS = [
	{
		key: "klein",
		name: "科技蓝",
		primary: "#002FA7",
		primaryText: "#002FA7",
		primaryTextDark: "#3E77F2",
		onPrimary: "#FFFFFF",
	},
	{
		key: "prussian",
		name: "普鲁蓝",
		primary: "#003153",
		primaryText: "#003153",
		primaryTextDark: "#5380A7",
		onPrimary: "#FFFFFF",
	},
	{
		key: "vandyke",
		name: "旷野咖",
		primary: "#492D22",
		primaryText: "#492D22",
		primaryTextDark: "#98776B",
		onPrimary: "#FFFFFF",
	},
	{
		key: "burgundy",
		name: "勃艮红",
		primary: "#800020",
		primaryText: "#800020",
		primaryTextDark: "#CE565F",
		onPrimary: "#FFFFFF",
	},
	{
		key: "china",
		name: "中国红",
		primary: "#E71F18",
		primaryText: "#D8362B",
		primaryTextDark: "#E34235",
		onPrimary: "#FFFFFF",
	},
	{
		key: "marrs",
		name: "马尔绿",
		primary: "#01847F",
		primaryText: "#00817C",
		primaryTextDark: "#138A85",
		onPrimary: "#FFFFFF",
	},
	{
		key: "violet",
		name: "高贵紫",
		primary: "#8B5CF6",
		primaryText: "#8158E2",
		primaryTextDark: "#8A62EC",
		onPrimary: "#FFFFFF",
	},
	{
		key: "hermes",
		name: "爱马橙",
		primary: "#E85827",
		primaryText: "#CF4000",
		primaryTextDark: "#E85827",
		onPrimary: "#14100D",
	},
	{
		key: "tiffany",
		name: "蒂芙蓝",
		primary: "#81D8D0",
		primaryText: "#218079",
		primaryTextDark: "#81D8D0",
		onPrimary: "#14100D",
	},
	{
		key: "schoen",
		name: "申布黄",
		primary: "#FBD26A",
		primaryText: "#946E00",
		primaryTextDark: "#FBD26A",
		onPrimary: "#14100D",
	},
];

function assertDraftTranslation(resolution, locale, label) {
	assert.equal(resolution.requestedLocale, locale, `${label}: requested locale`);
	assert.equal(resolution.renderedLocale, locale, `${label}: rendered locale`);
	assert.equal(resolution.isFallback, false, `${label}: must not fallback in ${locale}`);
	assert.equal(resolution.missing, false, `${label}: must not be missing in ${locale}`);
	assert.equal(resolution.reviewStatus, CONTENT_LABEL_REVIEW_STATUS[locale], `${label}: review status`);
	assert.equal(resolution.reviewStatus, "draft");
	assert.ok(resolution.text.trim().length > 0, `${label}: non-empty`);
	assert.equal(CJK_RE.test(resolution.text), false, `${label}: unexpected CJK in ${locale}`);
}

function descendantElements(parsed, containerEntry, name) {
	return elements(parsed).filter(
		(entry) => elementName(entry.element) === name && entry.ancestors.includes(containerEntry.element),
	);
}

function visibleText(html) {
	return html
		.replace(/<script\b[\s\S]*?<\/script>/gi, " ")
		.replace(/<style\b[\s\S]*?<\/style>/gi, " ")
		.replace(/<[^>]+>/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

test("D-01 light PageHero buttons use readable semantic variants while the dark hero keeps light/ghost buttons", () => {
	const aboutPage = parseAstro("src/pages/about.astro");
	assert.equal(
		elements(aboutPage).filter((entry) =>
			classIncludes(aboutPage, entry.element, "commercial-page-hero__actions"),
		).length,
		0,
		"about page focuses on company information and keeps conversion CTAs in the lower band",
	);
	for (const file of [
		"src/pages/privacy.astro",
	]) {
		const parsed = parseAstro(file);
		const actionContainers = elements(parsed).filter((entry) =>
			classIncludes(parsed, entry.element, "commercial-page-hero__actions"),
		);
		assert.equal(actionContainers.length, 1, `${file} must have one PageHero action row`);
		const buttons = descendantElements(parsed, actionContainers[0], "a");
		assert.ok(buttons.length >= 2, `${file} must have primary and secondary hero actions`);
		for (const button of buttons) {
			assert.equal(classIncludes(parsed, button.element, "commercial-button--light"), false);
			assert.equal(classIncludes(parsed, button.element, "commercial-button--ghost"), false);
		}
		assert.ok(
			buttons.some(
				(entry) =>
					classIncludes(parsed, entry.element, "button") &&
					!classIncludes(parsed, entry.element, "button--secondary"),
			),
			`${file} page hero needs a semantic primary action`,
		);
		assert.ok(
			buttons.some((entry) => classIncludes(parsed, entry.element, "button--secondary")),
			`${file} page hero needs a surface-backed secondary action`,
		);
	}
	const contactPage = parseAstro("src/pages/contact.astro");
	assert.equal(
		elements(contactPage).filter((entry) =>
			classIncludes(contactPage, entry.element, "commercial-page-hero__actions"),
		).length,
		0,
		"contact page must not repeat a current-page inquiry CTA in its hero",
	);

	const homeHero = readText("src/components/commercial/HomeHero.astro");
	const homeViewSource = readText("src/components/commercial/home/home-data.ts");
	assert.ok(homeHero.includes("homeCtaButtonClass"));
	assert.ok(homeViewSource.includes("commercial-button--light"));
	assert.ok(homeViewSource.includes("commercial-button--ghost"));
	const globalCss = readText("src/theme/global.css");
	assert.match(
		globalCss,
		/\.button,\s*button\s*\{[\s\S]*?background:\s*var\(--color-action-bg\);[\s\S]*?color:\s*var\(--color-action-fg\);/,
	);
	assert.match(
		globalCss,
		/\.button--secondary:hover,[\s\S]*?background:\s*var\(--color-surface-muted\);[\s\S]*?color:\s*var\(--color-text\);/,
	);
	assert.match(globalCss, /\.button:hover,[\s\S]*?text-decoration:\s*underline;/);
	assert.match(globalCss, /\.button:active,[\s\S]*?outline:\s*2px solid var\(--color-focus\);/);
	assert.match(globalCss, /\.button:disabled,[\s\S]*?opacity:\s*0\.65;/);
	assert.match(globalCss, /:focus-visible\s*\{[\s\S]*?outline:\s*3px solid var\(--color-focus\);/);
	const commercialCss = readText("src/theme/commercial.css");
	assert.match(
		commercialCss,
		/\.commercial-page-hero \.commercial-page-hero__button\s*\{[\s\S]*?background:\s*var\(--color-action-bg\);[\s\S]*?color:\s*var\(--color-action-fg\);/,
	);
	assert.match(
		commercialCss,
		/\.commercial-page-hero \.commercial-page-hero__button--secondary\s*\{[\s\S]*?background:\s*var\(--color-surface\);[\s\S]*?color:\s*var\(--color-primary-text\);/,
	);
	assert.match(
		commercialCss,
		/\.commercial-hero :focus-visible,[\s\S]*?outline-color:\s*var\(--color-hero-text\);/,
	);
});

test("D-02 fixed filter, attribute, enum, module and condition labels are localized without silent Chinese fallback", async () => {
	for (const locale of DRAFT_LOCALES) {
		for (const center of CONTENT_CENTERS) {
			for (const field of center.filterFields) {
				const definition = getFieldDefinition(center.collection, field);
				assert.ok(definition, `${center.collection}.${field} definition`);
				assertDraftTranslation(
					localizeFieldLabel(field, locale, definition.label || field),
					locale,
					`${locale} field ${center.collection}.${field}`,
				);
				if (definition.type !== "select") continue;
				for (const option of definition.validation?.options ?? []) {
					if (field === "primary_module") {
						const resolution = localizePrimaryModuleOption(
							option,
							locale,
							getEnumLabel("primary_module", option),
						);
						assertDraftTranslation(resolution, locale, `${locale} module option ${option}`);
						const module = PACK_DOCUMENT.modules.find((item) => item.id === option);
						if (module) assert.ok(resolution.text.includes(module.code));
					} else {
						assertDraftTranslation(
							localizeOptionLabel(field, option, locale, getEnumLabel(field, option)),
							locale,
							`${locale} option ${field}.${option}`,
						);
					}
				}
			}
		}

		for (const module of PACK_DOCUMENT.modules) {
			assertDraftTranslation(
				localizeModuleName(module.id, locale, module.name),
				locale,
				`${locale} module ${module.id}`,
			);
			const filterLabel = localizePrimaryModuleOption(
				module.id,
				locale,
				getEnumLabel("primary_module", module.id),
			);
			assertDraftTranslation(filterLabel, locale, `${locale} filter module ${module.id}`);
			assert.ok(filterLabel.text.includes(module.code), `${locale} ${module.id} keeps stable code`);
		}

		for (const field of [
			...CONDITION_FIELDS,
			"material",
			"manufacturing_process",
			"light_source_type",
			"power_watt",
			"input_voltage_v",
			"ip_rating",
			"installation_method",
			"width_min_mm",
			"width_max_mm",
			"height_min_mm",
			"height_max_mm",
			"thickness_mm",
			"customizable",
			"warranty_months",
			"finish_options",
			"model_no",
			"parameter_notes",
		]) {
			const source = getFieldDefinition("products", field)?.label
				|| getFieldDefinition("solutions", field)?.label
				|| field;
			assertDraftTranslation(
				localizeFieldLabel(field, locale, source),
				locale,
				`${locale} label ${field}`,
			);
		}
	}

	const enToOther = resolveLocalizedLabel(
		"test.fallback.en",
		["English fallback", "", "", ""],
		"es",
		"中文回退",
	);
	assert.equal(enToOther.renderedLocale, "en");
	assert.equal(enToOther.isFallback, true);
	assert.equal(enToOther.missing, false);
	assert.equal(formatLocalizedContentLabel(enToOther), "English fallback (English)");

	const zhFromAr = resolveLocalizedLabel("test.fallback.zh", ["", "", "", ""], "ar", "未翻译字段");
	assert.equal(zhFromAr.renderedLocale, "zh-cn");
	assert.equal(zhFromAr.isFallback, true);
	assert.equal(zhFromAr.missing, true);
	assert.match(formatLocalizedContentLabel(zhFromAr), /\(简体中文\)$/);

	const products = await runCommercialListQuery(
		{
			centerId: "products",
			locale: "zh-cn",
			searchParams: new URLSearchParams(),
			loader: fixtureCollectionLoader,
		},
	);
	assert.equal(products.status, "ready");
	const productData = products.entries[0]?.data ?? {};
	const expectedPowerUnit = { en: "W", es: "W", ru: "Вт", ar: "واط" };
	for (const locale of DRAFT_LOCALES) {
		const rows = buildAttributeRows(productData, "products", locale);
		assert.ok(rows.length >= 5, `${locale} attributes must render`);
		for (const row of rows) {
			assert.equal(CJK_RE.test(row.label), false, `${locale} attribute label ${row.key}`);
			assert.equal(CJK_RE.test(row.value), false, `${locale} attribute value ${row.key}`);
		}
		const power = rows.find((row) => row.key === "power_watt");
		assert.ok(power && power.value.includes(expectedPowerUnit[locale]), `${locale} power unit`);
	}
	const extendedProduct = {
		...productData,
		warranty_months: 12,
		manufacturing_process: "welding",
		finish_options: ["brushed", "powder_coated"],
		parameter_notes: "Preview parameter note",
	};
	const extendedEn = buildAttributeRows(extendedProduct, "products", "en");
	assert.equal(extendedEn.find((row) => row.key === "warranty_months")?.value, "12 months");
	assert.equal(
		extendedEn.find((row) => row.key === "manufacturing_process")?.value,
		"Welding",
	);
	assert.equal(
		extendedEn.find((row) => row.key === "finish_options")?.value,
		"Brushed / Powder coated",
	);
	const extendedAr = buildAttributeRows(extendedProduct, "products", "ar");
	assert.ok(extendedAr.find((row) => row.key === "warranty_months")?.value.includes("أشهر"));
	assert.ok(extendedAr.find((row) => row.key === "finish_options")?.value.includes("مصقول"));
	for (const row of [...extendedEn, ...extendedAr]) {
		assert.equal(CJK_RE.test(row.label), false);
		assert.equal(CJK_RE.test(row.value), false);
	}

	for (const locale of ["en", "ar"]) {
		const ui = UI_DICTIONARIES[locale];
		const rows = buildAttributeRows(productData, "products", locale);
		const table = await renderAstroComponent("src/components/content/AttributeTable.astro", {
			rows,
			title: ui["content.attributesTitle"],
			emptyLabel: ui["content.attributesEmpty"],
			yesLabel: ui["common.yes"],
			noLabel: ui["common.no"],
		});
		assert.equal(CJK_RE.test(visibleText(table)), false, `${locale} AttributeTable output must not contain CJK`);
		assert.ok(table.includes("<bdi>"));
		assert.ok(table.includes(locale === "ar" ? "المادة" : "Material"));
		assert.ok(table.includes(locale === "ar" ? "ألومنيوم" : "Aluminum"));
	}

	const conditionItems = CONDITION_FIELDS.slice(0, 2).map((field) => ({
		label: formatLocalizedContentLabel(
			localizeFieldLabel(
				field,
				"ar",
				getFieldDefinition("solutions", field)?.label || field,
			),
		),
		text: UI_DICTIONARIES.ar["about.description"],
	}));
	const conditionHtml = await renderAstroComponent("src/components/content/ConditionList.astro", {
		title: UI_DICTIONARIES.ar["content.conditionsTitle"],
		items: conditionItems,
	});
	assert.equal(CJK_RE.test(visibleText(conditionHtml)), false);
	assert.ok(conditionHtml.includes(conditionItems[0].label));

	const runtime = resolveModuleRuntime();
	for (const locale of ["en", "ar"]) {
		const initial = parseContentCenterQuery(
			"products",
			new URLSearchParams("filter.material=acrylic"),
			runtime,
		);
		const html = await renderAstroComponent("src/components/content/ContentFilters.astro", {
			centerId: "products",
			locale,
			initial,
			actionPath: locale === "en" ? "/en/products/" : "/ar/products/",
			visibleModules: visibleModuleIds(runtime),
		});
		assert.equal(CJK_RE.test(visibleText(html)), false, `${locale} ContentFilters output must not contain CJK`);
		assert.ok(html.includes(locale === "ar" ? "المادة" : "Material"));
		assert.ok(html.includes(locale === "ar" ? "أكريليك" : "Acrylic"));
	}

	const detail = parseAstro("src/layouts/ContentCenterDetailPage.astro");
	assert.match(
		variableInitializerSource(detail, "attributeRows") ?? "",
		/buildAttributeRows\(data,\s*centerId,\s*locale\)/,
	);
	assert.match(
		variableInitializerSource(detail, "primaryModuleName") ?? "",
		/localizeModuleName/,
	);
	assert.match(
		variableInitializerSource(detail, "conditionItems") ?? "",
		/localizeFieldLabel/,
	);
});

test("D-03/D-04 mobile filters start collapsed with native disclosure and GET URLs omit empty values", async () => {
	const parsed = parseAstro("src/components/content/ContentFilters.astro");
	const disclosure = elementsNamed(parsed, "details")[0];
	assert.ok(disclosure);
	assert.equal(elementAttribute(disclosure.element, "open"), null);
	assert.ok(elementAttribute(disclosure.element, "data-filter-disclosure"));
	assert.equal(FILTER_DESKTOP_MEDIA_QUERY, "(min-width: 60rem)");
	assert.match(
		expressionSource(parsed, elementAttribute(disclosure.element, "data-desktop-query")),
		/FILTER_DESKTOP_MEDIA_QUERY/,
	);
	assert.equal(shouldOpenFilterDisclosure(390), false);
	assert.equal(shouldOpenFilterDisclosure(1440), true);
	const filtersSource = readText("src/components/content/ContentFilters.astro");
	assert.match(filtersSource, /window\.matchMedia\(query\)\.matches/);
	assert.match(filtersSource, /data-filter-form/);
	assert.match(filtersSource, /buildNormalizedFilterUrl/);
	assert.match(filtersSource, /window\.location\.assign/);

	const runtime = resolveModuleRuntime();
	const activeInitial = parseContentCenterQuery(
		"products",
		new URLSearchParams("filter.material=acrylic&sort=newest"),
		runtime,
	);
	const rendered = await renderAstroComponent("src/components/content/ContentFilters.astro", {
		centerId: "products",
		locale: "en",
		initial: activeInitial,
		actionPath: "/en/products/",
		visibleModules: visibleModuleIds(runtime),
	});
	assert.equal(/<details[^>]*\sopen(?=[\s>])/.test(rendered), false);
	assert.match(rendered, /data-desktop-query="\(min-width: 60rem\)"/);
	assert.match(rendered, /filters-disclosure__count">1</);
	assert.match(rendered, /filters-selected-summary">Material: Acrylic</);
	assert.match(rendered, /data-filter-form/);

	const emptyFields = [
		"primary_module",
		"light_source_type",
		"power_watt",
		"input_voltage_v",
		"ip_rating",
		"installation_method",
		"width_min_mm",
		"width_max_mm",
		"height_min_mm",
		"height_max_mm",
		"thickness_mm",
		"customizable",
		"warranty_months",
	].map((field) => [`filter.${field}`, ""]);
	const normalized = normalizeFilterEntries([
		...emptyFields,
		["filter.material", " acrylic "],
		["filter.material", "aluminum"],
		["sort", "oldest"],
		["cursor", "2"],
		["filter.query", "A&B / 中文"],
	]);
	assert.equal(normalized.has("filter.primary_module"), false);
	assert.equal([...normalized.values()].includes(""), false);
	assert.deepEqual(normalized.getAll("filter.material"), ["acrylic", "aluminum"]);
	assert.equal(normalized.getAll("sort").length, 1);
	assert.equal(normalized.getAll("cursor").length, 1);
	assert.equal(normalized.get("filter.query"), "A&B / 中文");
	assert.ok(normalized.toString().includes("A%26B+%2F+%E4%B8%AD%E6%96%87"));

	const normalizedUrl = buildNormalizedFilterUrl(
		"/en/products/category/letters/",
		[
			...emptyFields,
			["filter.material", "acrylic"],
			["sort", "oldest"],
			["cursor", "2"],
		],
		"#results",
	);
	assert.equal(
		normalizedUrl,
		"/en/products/category/letters/?filter.material=acrylic&sort=oldest&cursor=2#results",
	);
	assert.equal(buildNormalizedFilterUrl("/products/", []), "/products/");
	assert.equal(
		buildNormalizedFilterUrl("/ar/products/tag/waterproof/", [["filter.material", ""]]),
		"/ar/products/tag/waterproof/",
	);

	const applied = parseContentCenterQuery(
		"products",
		new URLSearchParams("filter.material=acrylic&sort=oldest"),
		runtime,
	);
	assert.equal(
		buildListQueryString(applied),
		"?filter.material=acrylic&sort=oldest",
	);
	assert.equal(
		buildListQueryString(applied, "cursor-2"),
		"?filter.material=acrylic&sort=oldest&cursor=cursor-2",
	);
	assert.equal(
		buildListQueryString(parseContentCenterQuery("products", new URLSearchParams(), runtime)),
		"",
	);

	const noResults = await runCommercialListQuery(
		{
			centerId: "products",
			locale: "en",
			searchParams: new URLSearchParams("filter.material=pvc"),
			loader: fixtureCollectionLoader,
		},
	);
	assert.equal(noResults.status, "empty");
	assert.equal(
		buildNormalizedFilterUrl("/en/products/", [
			["filter.primary_module", ""],
			["filter.material", "pvc"],
			["sort", "newest"],
		]),
		"/en/products/?filter.material=pvc&sort=newest",
	);
	assert.match(getRobotsDirective({ kind: "filtered" }), /noindex/);
});

test("D-05 V6 Master skin definitions remain immutable and all 20 skin-mode palettes meet contrast targets", () => {
	const { skinVars, modeVars, systemDarkVars } = getThemeCssTokens();
	const matrix = computeThemeContrastMatrix();
	assert.equal(matrix.length, 20);

	assert.deepEqual(
		SKINS.map(({ key, name, primary, primaryText, primaryTextDark, onPrimary }) => ({
			key,
			name,
			primary,
			primaryText,
			primaryTextDark,
			onPrimary,
		})),
		V6_MASTER_SKINS,
	);

	for (const skin of V6_MASTER_SKINS) {
		const vars = skinVars[skin.key];
		assert.equal(vars.get("--skin-primary"), skin.primary);
		assert.equal(vars.get("--skin-primary-text"), skin.primaryText);
		assert.equal(vars.get("--skin-primary-text-dark"), skin.primaryTextDark);
		assert.equal(vars.get("--skin-on-primary"), skin.onPrimary);
		assert.match(vars.get("--skin-action-bg") ?? "", /^#[0-9A-F]{6}$/);
		assert.match(vars.get("--skin-action-fg") ?? "", /^#[0-9A-F]{6}$/);
		assert.match(vars.get("--skin-link-text-light") ?? "", /^#[0-9A-F]{6}$/);
		assert.match(vars.get("--skin-link-text-dark") ?? "", /^#[0-9A-F]{6}$/);
	}
	assert.ok(
		modeVars.light.get("--color-primary-text")?.includes("var(--skin-link-text-light)"),
	);
	assert.ok(
		modeVars.dark.get("--color-primary-text")?.includes("var(--skin-link-text-dark)"),
	);
	assert.equal(modeVars.light.get("--color-action-bg"), "var(--skin-action-bg)");
	assert.equal(modeVars.dark.get("--color-action-bg"), "var(--skin-action-bg)");
	assert.equal(modeVars.light.get("--color-primary"), "var(--skin-primary)");
	assert.equal(modeVars.dark.get("--color-primary"), "var(--skin-primary)");
	assert.equal(skinVars.violet.get("--skin-primary"), "#8B5CF6");
	assert.equal(skinVars.violet.get("--skin-action-bg"), "#8155E5");
	const legacyDemoColors = new Set(["#10243D", "#17365D", "#0B1320", "#12243B", "#2878D0"]);
	const darkColorTokens = [...modeVars.dark].filter(([name]) => name.startsWith("--color-"));
	assert.ok(darkColorTokens.length >= 30);
	for (const [name, value] of darkColorTokens) {
		assert.equal(
			systemDarkVars.get(name),
			value,
			`prefers-color-scheme system fallback must mirror dark token ${name}`,
		);
	}

	for (const row of matrix) {
		const label = `${row.skin}/${row.mode}`;
		const master = V6_MASTER_SKINS.find((skin) => skin.key === row.skin);
		assert.equal(row.tokens.primary, master.primary, `${label} primary must stay unchanged`);
		for (const [token, value] of Object.entries(row.tokens)) {
			assert.equal(
				legacyDemoColors.has(value),
				false,
				`${label}:${token} must not resolve to legacy Demo color ${value}`,
			);
		}
		assert.ok(row.body >= 4.5, `${label} body contrast ${row.body}`);
		assert.ok(row.muted >= 4.5, `${label} muted contrast ${row.muted}`);
		assert.ok(row.linkSurface >= 4.75, `${label} link on surface ${row.linkSurface}`);
		assert.ok(row.linkMuted >= 4.75, `${label} link on muted surface ${row.linkMuted}`);
		assert.ok(row.linkBackground >= 4.75, `${label} link on page background ${row.linkBackground}`);
		assert.ok(row.action >= 4.75, `${label} primary button pair ${row.action}`);
		assert.ok(row.secondaryHover >= 4.75, `${label} secondary hover pair ${row.secondaryHover}`);
		assert.ok(row.states >= 4.5, `${label} state text contrast ${row.states}`);
		assert.ok(row.heroTitle >= 4.5, `${label} hero title contrast ${row.heroTitle}`);
		assert.ok(row.heroMuted >= 4.5, `${label} hero muted contrast ${row.heroMuted}`);
		assert.ok(row.heroAccent >= 4.5, `${label} hero accent contrast ${row.heroAccent}`);
		assert.ok(row.footerTitle >= 4.5, `${label} footer title contrast ${row.footerTitle}`);
		assert.ok(row.footerMuted >= 4.5, `${label} footer muted contrast ${row.footerMuted}`);
		assert.ok(row.footerAccent >= 4.5, `${label} footer accent contrast ${row.footerAccent}`);
		assert.ok(row.container >= 4.5, `${label} container contrast ${row.container}`);
		assert.ok(row.focusSurface >= 4.5, `${label} focus contrast ${row.focusSurface}`);
		assert.ok(row.cardText >= 4.5, `${label} card text contrast ${row.cardText}`);
		assert.ok(row.formText >= 4.5, `${label} form text contrast ${row.formText}`);
	}

	const neutralTokens = [
		"background",
		"surface",
		"surfaceMuted",
		"text",
		"muted",
		"border",
		"borderStrong",
		"cardBg",
		"cardBorder",
		"formBg",
		"formBorder",
		"heroBg",
		"heroBg2",
		"heroText",
		"heroMuted",
		"footerBg",
		"footerText",
		"footerMuted",
		"successSurface",
		"warningSurface",
		"dangerSurface",
	];
	const brandTokens = ["primary", "actionBg", "link", "container"];
	for (const mode of ["light", "dark"]) {
		const rows = matrix.filter((row) => row.mode === mode);
		for (const token of neutralTokens) {
			assert.equal(
				new Set(rows.map((row) => row.tokens[token])).size,
				1,
				`${mode}:${token} must stay neutral and independent from the selected skin`,
			);
		}
		for (const token of brandTokens) {
			assert.equal(
				new Set(rows.map((row) => row.tokens[token])).size,
				10,
				`${mode}:${token} must follow the selected skin`,
			);
		}
		const signatures = rows.map((row) =>
			[...brandTokens, "background", "surface", "text", "border", "cardBg"]
				.map((token) => row.tokens[token])
				.join("|"),
		);
		assert.equal(new Set(signatures).size, 10, `${mode} complete palette signatures must be unique`);
	}

	const modesCss = readText("src/theme/modes.css");
	for (const legacyDemoColor of legacyDemoColors) {
		assert.equal(
			modesCss.toUpperCase().includes(legacyDemoColor),
			false,
			`modes.css must not keep fixed Demo color ${legacyDemoColor}`,
		);
	}
	for (const neutral of ["--color-bg", "--color-surface", "--color-text", "--color-border"]) {
		const declaration = modesCss.match(new RegExp(`${neutral}:\\s*([^;]+);`))?.[1] ?? "";
		assert.equal(
			declaration.includes("var(--skin-primary)"),
			false,
			`${neutral} must be decoupled from the selected skin`,
		);
	}
	assert.match(modesCss, /--color-primary:\s*var\(--skin-primary\);/);
	assert.match(modesCss, /--color-action-bg:\s*var\(--skin-action-bg\);/);
	assert.match(
		modesCss,
		/--color-container:\s*color-mix\(in srgb,\s*var\(--skin-primary\)/,
	);
	assert.ok(modesCss.includes("var(--skin-link-text-light)"));
	assert.ok(modesCss.includes("var(--skin-link-text-dark)"));

	const globalCss = readText("src/theme/global.css");
	const commercialCss = readText("src/theme/commercial.css");
	const materialsCss = readText("src/theme/materials.css");
	assert.ok(globalCss.includes("background: var(--color-header-bg)"));
	assert.ok(globalCss.includes("background: var(--color-form-bg)"));
	assert.ok(globalCss.includes("border: var(--material-border-width) solid var(--color-form-border)"));
	assert.ok(globalCss.includes("background: var(--color-card-bg)"));
	assert.ok(globalCss.includes("background: var(--color-footer-bg)"));
	const forcedColorsStart = globalCss.indexOf("@media (forced-colors: active)");
	assert.notEqual(forcedColorsStart, -1);
	const forcedColorsBlock = globalCss.slice(forcedColorsStart);
	for (const token of [
		"--color-hero-bg: Canvas",
		"--color-hero-text: CanvasText",
		"--color-footer-bg: Canvas",
		"--color-footer-text: CanvasText",
		"--color-card-bg: Canvas",
		"--color-form-bg: Canvas",
	]) {
		assert.ok(forcedColorsBlock.includes(token), `forced-colors must normalize ${token}`);
	}
	assert.ok(commercialCss.includes("background: var(--color-header-bg)"));
	assert.ok(commercialCss.includes("var(--color-footer-bg)"));
	assert.ok(commercialCss.includes("var(--color-hero-accent)"));
	assert.equal(
		materialsCss.match(/--material-card-fill:\s*var\(--color-card-bg\);/g)?.length,
		5,
	);
});

test("Theme UI consumes semantic tokens only and industry packs do not supply colors", () => {
	const uiFiles = [
		"src/theme/global.css",
		"src/theme/commercial.css",
		...listFiles("src/components", ".astro"),
		...listFiles("src/layouts", ".astro"),
		...listFiles("src/pages", ".astro"),
	];
	for (const file of uiFiles) {
		const relative = file.slice(file.indexOf("src/"));
		const source = readText(relative);
		assert.equal(
			source.includes("var(--skin-"),
			false,
			`${relative} must consume semantic --color-* tokens rather than low-level --skin-* tokens`,
		);
		assert.equal(/#[0-9a-f]{3,8}\b/i.test(source), false, `${relative} contains a fixed hex color`);
		assert.equal(/\brgba?\(/i.test(source), false, `${relative} contains a fixed rgb color`);
		assert.equal(/\bhsla?\(/i.test(source), false, `${relative} contains a fixed hsl color`);
		assert.equal(/\boklch\(/i.test(source), false, `${relative} contains a fixed oklch color`);
	}

	const packFiles = listFiles("industry-packs/advertising").filter((file) =>
		/\.(?:json|ts|mjs)$/.test(file),
	);
	for (const file of packFiles) {
		const relative = file.slice(file.indexOf("industry-packs/"));
		const source = readText(relative);
		assert.equal(
			/--(?:skin|color)-[\w-]+/i.test(source),
			false,
			`${relative} must not define theme color tokens`,
		);
	}
});

test("product detail exposes manufacturing_process as a common attribute and keeps every existing attribute visible", () => {
	const source = readText("src/layouts/ContentCenterDetailPage.astro");
	assert.match(
		source,
		/addRow\("material"\);\s*addRow\("manufacturing_process"\);/,
	);
	const attributeKeys = /const productAttributeKeys = new Set\(\[([\s\S]*?)\]\);/.exec(source)?.[1] ?? "";
	for (const key of ["material", "manufacturing_process", "light_source_type", "installation_method", "finish_options"]) {
		assert.match(attributeKeys, new RegExp(`"${key}"`));
	}
	for (const key of ["power_watt", "input_voltage_v", "ip_rating", "model_no", "parameter_notes"]) {
		assert.match(source, new RegExp(`addRow\\("${key}"\\)`));
	}
	assert.match(source, /const keySpecs = productAttributeRows;/);
	assert.match(readText("src/components/content/ContentFilters.astro"), /manufacturing_process/);
});
