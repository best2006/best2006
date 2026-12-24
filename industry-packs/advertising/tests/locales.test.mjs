import assert from "node:assert/strict";
import test from "node:test";
import { pack, readPackJson } from "./helpers.mjs";

test("five locales are declared with zh-cn as unprefixed default", () => {
	const locales = readPackJson("dictionaries/locales.json");
	assert.deepEqual(pack.locales, ["zh-cn", "en", "es", "ru", "ar"]);
	assert.equal(pack.defaultLocale, "zh-cn");
	assert.equal(locales.defaultLocale, "zh-cn");
	assert.equal(locales.prefixDefaultLocale, false);
	assert.equal(locales.defaultLocalePrefix, "");
	assert.deepEqual(locales.locales.map((item) => item.code), pack.locales);

	const byCode = new Map(locales.locales.map((item) => [item.code, item]));
	const zh = byCode.get("zh-cn");
	assert.equal(zh.routePrefix, "");
	assert.equal(zh.dir, "ltr");
	assert.equal(byCode.get("ar").dir, "rtl");
	for (const code of ["en", "es", "ru", "ar"]) {
		const item = byCode.get(code);
		assert.equal(item.routePrefix, `/${code}`);
		assert.equal(item.dir === "ltr" || item.dir === "rtl", true);
		assert.ok(item.fallbackChain.includes("zh-cn"), `${code} fallback must include zh-cn`);
	}
	assert.deepEqual(pack.localeConfig, {
		file: "dictionaries/locales.json",
		defaultLocale: "zh-cn",
		prefixDefaultLocale: false,
		rtlLocales: ["ar"],
		translationOwner: "emdash",
	});
});

test("dynamic content translations are owned by EmDash and missing translations remain unverified", () => {
	const locales = readPackJson("dictionaries/locales.json");
	assert.equal(locales.translationModel.owner, "emdash");
	assert.equal(locales.translationModel.description.includes("EmDash"), true);
	assert.equal(locales.missingTranslationPolicy.recordAsTranslated, false);
	assert.equal(locales.missingTranslationPolicy.publishUnverifiedTranslation, false);
	assert.equal(locales.missingTranslationPolicy.fallbackRenderAllowed, true);
	assert.equal(locales.missingTranslationPolicy.renderLocaleMustBeAnnotated, true);
	assert.equal(locales.missingTranslationPolicy.machineTranslationDraftStatus, "draft");
	assert.ok(locales.missingTranslationPolicy.hreflangRule.includes("alternate"));
	for (const item of locales.locales.filter((entry) => entry.code !== "zh-cn")) {
		assert.equal(item.contentStatus, "translation-owned-by-emdash");
	}
	// EmDash 1.8.0 defaultLocale rules: non-empty, no whitespace.
	assert.equal(locales.defaultLocale.length > 0 && !/\s/.test(locales.defaultLocale), true);
	// No second translation table / duplicate locale model is shipped.
	const packText = JSON.stringify(pack).toLowerCase();
	assert.equal(packText.includes("translation_entries"), false);
	assert.equal(packText.includes("i18n_messages"), false);
	// Industry pack static enum/dictionary labels are not asserted as translated facts.
	const enums = readPackJson("dictionaries/enums.json");
	for (const item of enums.enums) {
		for (const option of item.options) {
			assert.equal(typeof option.label, "string");
			assert.equal(option.label.length > 0, true);
		}
	}
});

test("content centers share the five-locale input and missing translation policy is referenced by knowledge center", () => {
	for (const center of pack.contentCenters) {
		const detail = readPackJson(center.file);
		assert.deepEqual(detail.locales, ["zh-cn", "en", "es", "ru", "ar"]);
	}
	const knowledge = readPackJson("content-centers/knowledge.json");
	assert.ok(knowledge.translationPolicy.includes("缺译") || knowledge.translationPolicy.includes("草稿"));
});

test("migration aliases are not formal ids anywhere in formal module, center or mapping files", () => {
	const aliases = readPackJson("migrations/module-key-aliases.json").aliases;
	const legacy = Object.keys(aliases);
	const formalSurfaces = [
		...pack.modules.map((item) => item.file),
		...pack.contentCenters.map((item) => item.file),
		"mappings/routes.json",
		"mappings/components.json",
		"dictionaries/enums.json",
		"dictionaries/display-aliases.json",
	];
	for (const file of formalSurfaces) {
		const raw = JSON.stringify(readPackJson(file));
		for (const key of legacy) {
			assert.equal(raw.includes(`"${key}"`), false, `${file} must not use legacy key ${key} as a machine id`);
		}
	}
	assert.equal(pack.modules.some((item) => legacy.includes(item.id)), false);
	const aliasesFile = readPackJson("migrations/module-key-aliases.json");
	assert.deepEqual(aliasesFile.legacyKeys, legacy);
	assert.deepEqual(aliasesFile.formalKeys, Object.values(aliases));
});
