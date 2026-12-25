import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileExists, listFiles, projectPath, readText } from "./helpers.mjs";
import { parseAstro, elementsNamed, renderAstroComponent } from "./astro-semantics.mjs";
import { UI_DICTIONARIES } from "../../src/i18n/index.ts";

const CONTENT_CENTERS = ["products", "services", "solutions", "cases", "knowledge"];

function resolvesRelativeImport(relativeFile, specifier) {
	const baseDirectory = dirname(projectPath(relativeFile));
	const target = resolve(baseDirectory, specifier);
	if (/\.[a-z0-9]+$/i.test(specifier)) return existsSync(target);
	const candidates = [
		`${target}.ts`,
		`${target}.tsx`,
		`${target}.js`,
		`${target}.mjs`,
		`${target}.astro`,
		`${target}.json`,
		resolve(target, "index.ts"),
		resolve(target, "index.js"),
	];
	return candidates.some((candidate) => existsSync(candidate));
}

test("Commercial Theme V1.0 maps nine page groups and 23 primary logic routes to real Astro pages", () => {
	const fixedFiles = [
		"src/pages/index.astro",
		"src/pages/about.astro",
		"src/pages/contact.astro",
	];
	const centerFiles = [];
	for (const center of CONTENT_CENTERS) {
		const files = {
			list: `src/pages/${center}/index.astro`,
			detail: `src/pages/${center}/[slug].astro`,
			category: `src/pages/${center}/category/[slug].astro`,
			tag: `src/pages/${center}/tag/[slug].astro`,
		};
		centerFiles.push(files);
		for (const file of Object.values(files)) {
			assert.equal(fileExists(file), true, `${file} must exist`);
		}
		assert.match(readText(files.list), /ContentCenterListPage/);
		assert.match(readText(files.detail), /ContentCenterDetailPage/);
		assert.match(readText(files.category), /ContentCenterListPage/);
		assert.match(readText(files.tag), /ContentCenterListPage/);
	}
	assert.equal(centerFiles.length * 4 + fixedFiles.length, 23);
	for (const file of ["src/pages/privacy.astro", "src/pages/search.astro", "src/pages/404.astro"]) {
		assert.equal(fileExists(file), true, `${file} must be delivered as an integrated route`);
	}

	assert.equal(fileExists("src/pages/[...path].astro"), false);
	assert.equal(fileExists("src/pages/[[...slug]].astro"), false);
	assert.equal(fileExists("src/pages/projects/index.astro"), false);
	assert.equal(fileExists("src/pages/projects/[slug].astro"), false);

	const enMirrors = listFiles("src/pages/en", ".astro");
	assert.equal(enMirrors.length, 30, "30 /en mirror shells must keep mapping to the same page implementations");
	for (const mirror of enMirrors) {
		const source = readText(mirror.slice(mirror.indexOf("src/")));
		assert.match(source, /import Page from /);
		assert.match(source, /<Page(?:\s+preflight=\{preflight\})?\s*\/>/);
		if (CONTENT_CENTERS.some((center) => mirror.includes(`/en/${center}/`))) {
			assert.match(source, /prepareContentCenter(?:List|Detail)Route/);
			assert.match(source, /applyContentCenterResponseStatus/);
			assert.match(source, /<Page\s+preflight=\{preflight\}\s*\/>/);
		}
		assert.equal(source.includes("projects"), false);
	}

	const home = readText("src/pages/index.astro");
	const homeSections = readText("src/components/commercial/home/HomeSections.astro");
	for (const component of ["HomeHero", "SectionHeader", "ProcessSteps", "CtaBand"]) {
		assert.ok(homeSections.includes(component), `home must render ${component}`);
	}
	assert.match(home, /HomeSections/);
	assert.match(home, /loadPublicHomeLayout/);
	assert.match(home, /buildHomePageData/);
	assert.match(readText("src/components/commercial/home/home-data.ts"), /runCommercialListQuery/);
	assert.match(home, /StatePanel/);

	const listLayout = readText("src/layouts/ContentCenterListPage.astro");
	for (const token of ["PageHero", "ContentFilters", "CenterEntryCard", "CtaBand", "runCommercialListQuery"]) {
		assert.ok(listLayout.includes(token), `content-center list must wire ${token}`);
	}
	assert.match(listLayout, /getRobotsDirective\(\{ kind: "tag" \}\)/);
	assert.match(listLayout, /getRobotsDirective\(\{ kind: "filtered" \}\)/);

	const detailLayout = readText("src/layouts/ContentCenterDetailPage.astro");
	for (const component of [
		"RepeaterGallery",
		"AttributeTable",
		"PortableTextBody",
		"RelatedContent",
		"InquiryForm",
		"VerificationBadge",
		"MediaFigure",
	]) {
		assert.ok(detailLayout.includes(component), `content-center detail must wire ${component}`);
	}
	assert.match(detailLayout, /commercial-inquiry/);

	for (const file of [
		"src/pages/about.astro",
		"src/pages/privacy.astro",
		"src/pages/contact.astro",
		"src/pages/search.astro",
		"src/pages/404.astro",
	]) {
		assert.match(readText(file), /commercial-/, `${file} must use the commercial presentation layer`);
	}
	assert.doesNotMatch(readText("src/pages/contact.astro"), /<InquiryForm/);
	assert.match(readText("src/layouts/Base.astro"), /<InquiryDialog/);
	assert.match(readText("src/components/forms/InquiryDialog.astro"), /<InquiryForm/);
});

test("Commercial shell renders localized hero, process and CTA modules with accessible navigation and filter contracts", async () => {
	const centers = [
		{ href: "/products/", title: UI_DICTIONARIES["zh-cn"]["nav.products"] },
		{ href: "/solutions/", title: UI_DICTIONARIES["zh-cn"]["nav.solutions"] },
		{ href: "/cases/", title: UI_DICTIONARIES["zh-cn"]["nav.cases"] },
	];
	const zhHero = await renderAstroComponent("src/components/commercial/HomeHero.astro", {
		locale: "zh-cn",
		centers,
	});
	assert.ok(zhHero.includes(UI_DICTIONARIES["zh-cn"]["home.heroTitle"]));
	assert.ok(zhHero.includes('href="/products/"'));
	assert.ok(zhHero.includes('href="/contact/"'));
	assert.ok(zhHero.includes('aria-labelledby="commercial-hero-title"'));

	const arHero = await renderAstroComponent("src/components/commercial/HomeHero.astro", {
		locale: "ar",
		centers: [{ href: "/ar/products/", title: UI_DICTIONARIES.ar["nav.products"] }],
	});
	assert.ok(arHero.includes(UI_DICTIONARIES.ar["home.heroTitle"]));
	assert.ok(arHero.includes('href="/ar/products/"'));
	assert.ok(arHero.includes('href="/ar/contact/"'));

	const steps = await renderAstroComponent("src/components/commercial/ProcessSteps.astro", {
		locale: "en",
	});
	assert.equal((steps.match(/class="commercial-step"/g) ?? []).length, 6);
	for (const key of [
		"home.process.discover",
		"home.process.survey",
		"home.process.scope",
		"home.process.select",
		"home.process.install",
		"home.process.connect",
	]) {
		assert.ok(steps.includes(UI_DICTIONARIES.en[key]));
	}

	const arCta = await renderAstroComponent("src/components/commercial/CtaBand.astro", {
		locale: "ar",
	});
	assert.ok(arCta.includes('href="/ar/contact/"'));
	assert.ok(arCta.includes(UI_DICTIONARIES.ar["home.ctaTitle"]));

	const header = readText("src/components/navigation/Header.astro");
	assert.match(header, /<form class="header-search"[^>]*method="get"[^>]*role="search"/);
	assert.match(header, /localizedPath\(locale, "\/search\/"\)/);
	assert.match(header, /localizedPath\(locale, "\/contact\/"\)/);
	assert.match(header, /data-mobile-nav/);
	assert.doesNotMatch(header, /data-nav-dropdown|desktop-nav__dropdown|mobile-nav-group/);
	assert.match(header, /desktopNavItems\.map/);
	assert.match(header, /drawerItems\.map/);
	assert.match(header, /<ThemeControls/);
	assert.match(header, /<LanguageSwitcher/);

	const footer = readText("src/components/navigation/Footer.astro");
	assert.match(footer, /localizedPath\(locale, "\/contact\/"\)/);
	assert.match(footer, /localizedPath\(locale, "\/search\/"\)/);
	assert.match(footer, /navigation\.footer/);

	const filters = parseAstro("src/components/content/ContentFilters.astro");
	const disclosure = elementsNamed(filters, "details")[0];
	assert.ok(disclosure, "filters must be collapsible on narrow screens");
	assert.match(readText("src/components/content/ContentFilters.astro"), /method="get"/);
	assert.match(readText("src/layouts/ContentCenterListPage.astro"), /<ContentFilters/);
	assert.match(readText("src/layouts/ContentCenterListPage.astro"), /StatePanel/);
	assert.match(readText("src/layouts/ContentCenterListPage.astro"), /Pagination/);

	const css = readText("src/theme/commercial.css");
	assert.match(css, /var\(--color-primary\)/);
	assert.match(css, /var\(--shape-(?:radius|panel)-/);
	assert.equal(/#[0-9a-f]{3,8}\b/i.test(css), false, "commercial.css must consume tokens instead of raw HEX colors");
	assert.equal(/(?:margin|padding|border)-(?:left|right)\s*:/.test(css), false);
	assert.equal(/\b(?:left|right)\s*:/.test(css), false);
	assert.equal(/text-align\s*:\s*(?:left|right)\b/.test(css), false);

	for (const file of [
		"src/components/commercial/HomeHero.astro",
		"src/components/commercial/SectionHeader.astro",
		"src/components/commercial/ProcessSteps.astro",
		"src/components/commercial/CtaBand.astro",
		"src/components/commercial/PageHero.astro",
	]) {
		const source = readText(file);
		assert.equal(/advertising/i.test(source), false, `${file} must remain industry-agnostic`);
		assert.equal(source.includes("广告与广告工程"), false, `${file} must not hard-code an industry identity`);
	}
});

test("Base CSS imports and all relative frontend source imports resolve from their importing file", () => {
	const base = readText("src/layouts/Base.astro");
	const baseCssImports = [...base.matchAll(/import\s+["'](\.\.?\/[^"']+\.css)["']/g)].map(
		(match) => match[1],
	);
	assert.deepEqual(baseCssImports, [
		"../theme/skins.css",
		"../theme/modes.css",
		"../theme/materials.css",
		"../theme/experience.css",
		"../theme/global.css",
		"../theme/commercial.css",
		"../theme/commercial-v43.css",
		"../theme/shapes.css",
		"../theme/demo-alignment.css",
	]);

	const frontendRoots = [
		"src/layouts",
		"src/components",
		"src/pages",
		"src/theme",
		"src/i18n",
	];
	const sourceFiles = frontendRoots
		.flatMap((directory) => listFiles(directory))
		.filter((file) => /\.(astro|ts|mjs|js)$/.test(file))
		.filter((file) => !file.replaceAll("\\", "/").includes("src/pages/api/"));
	const unresolved = [];
	let importCount = 0;
	for (const absoluteFile of sourceFiles) {
		const relativeFile = absoluteFile.slice(absoluteFile.indexOf("src/"));
		const source = readText(relativeFile);
		const patterns = [
			/\bfrom\s+["'](\.[^"']+)["']/g,
			/\bimport\s+["'](\.[^"']+)["']/g,
		];
		for (const pattern of patterns) {
			for (const match of source.matchAll(pattern)) {
				const specifier = match[1];
				importCount += 1;
				if (!resolvesRelativeImport(relativeFile, specifier)) {
					unresolved.push(`${relativeFile} -> ${specifier}`);
				}
			}
		}
	}
	assert.ok(importCount > 100, "relative import scanner must cover the frontend source tree");
	assert.deepEqual(
		unresolved,
		[],
		`unresolved relative frontend imports must fail before an isolated build: ${unresolved.join("; ")}`,
	);
});
