import assert from "node:assert/strict";
import test from "node:test";

import {
	centerIdForHref,
	getSafeNavigationHref,
	isHrefVisible,
	resolveNavigation,
	resolveSystemTabs,
} from "../../src/components/navigation/navigation.ts";
import { resolvePublicSiteIdentity } from "../../src/components/navigation/site-identity.ts";
import {
	registerPublicShellCache,
	shouldRegisterPublicShellCache,
} from "../../src/components/navigation/public-shell-cache.ts";
import { resolveModuleRuntime } from "../../src/theme/module-visibility.ts";
import { readText } from "./helpers.mjs";

function menuItem(id, label, url, target = undefined, children = []) {
	return { id, label, url, ...(target === undefined ? {} : { target }), children };
}

test("primary preserves backend order, uses one-level links, localizes without duplicate prefixes, and filters unsafe hrefs", () => {
	const items = [
		menuItem("01KNOWLEDGE", " Knowledge ", "/knowledge/", "_self", [
			menuItem("child", "Child should not become a dropdown", "/knowledge/faq/"),
		]),
		menuItem("02PRODUCTS", "Products", "/en/products/", "_blank"),
		menuItem("03EXTERNAL", "External", "https://example.com/docs", "_blank"),
		menuItem("04SCRIPT", "Script", "javascript:alert(1)", "_blank"),
		menuItem("05PROTOCOL", "Protocol relative", "//evil.example/path", "_blank"),
		menuItem("06MAIL", "Email", "mailto:hello@example.com", "_self"),
	];
	const before = JSON.stringify(items);
	const resolved = resolveNavigation({
		locale: "en",
		runtime: resolveModuleRuntime(),
		emdashPrimaryMenu: items,
		allowConfigFallback: false,
	});

	assert.deepEqual(
		resolved.primary.map((item) => [item.id, item.label, item.href, item.target, item.center]),
		[
			["01KNOWLEDGE", "Knowledge", "/en/knowledge/", null, "knowledge"],
			["02PRODUCTS", "Products", "/en/products/", "_blank", "products"],
			["03EXTERNAL", "External", "https://example.com/docs", "_blank", null],
			["06MAIL", "Email", "mailto:hello@example.com", null, null],
		],
	);
	assert.ok(resolved.primary.every((item) => item.children.length === 0));
	assert.equal(JSON.stringify(items), before, "navigation resolution must not mutate CMS items");

	const defaultLocale = resolveNavigation({
		locale: "zh-cn",
		runtime: resolveModuleRuntime(),
		emdashPrimaryMenu: [menuItem("zh-product", "产品中心", "/products/")],
		allowConfigFallback: false,
	});
	assert.equal(defaultLocale.primary[0]?.href, "/products/");
});

test("safe href filter rejects executable, data, protocol-relative and malformed URLs", () => {
	for (const href of [
		"https://example.com/a",
		"http://example.com/a",
		"mailto:hello@example.com",
		"tel:+86-21-5555-0101",
		"/en/products/",
		"#section",
	]) {
		assert.equal(getSafeNavigationHref(href), href);
	}
	for (const href of [
		"javascript:alert(1)",
		"data:text/html,<script>alert(1)</script>",
		"vbscript:msgbox(1)",
		"//evil.example/path",
		"/\\evil.example/path",
		"relative-without-root",
		"https://exa mple.com/",
		"/products/\u0000bad",
	]) {
		assert.equal(getSafeNavigationHref(href), null, `${href} must be rejected`);
	}
});

test("production empty primary and footer menus stay empty; explicit development fallback is complete and ordered", () => {
	const emptyProduction = resolveNavigation({
		locale: "zh-cn",
		emdashPrimaryMenu: null,
		footerMenus: {
			company: { label: "Empty company", items: [] },
			content: null,
			products: undefined,
			services: null,
			legal: null,
		},
		allowConfigFallback: false,
	});
	assert.deepEqual(emptyProduction.primary, []);
	assert.deepEqual(emptyProduction.footer, []);

	const developmentFallback = resolveNavigation({
		locale: "zh-cn",
		emdashPrimaryMenu: [],
		footerMenus: {
			company: null,
			content: null,
			products: null,
			services: null,
			legal: null,
		},
		allowConfigFallback: true,
	});
	assert.deepEqual(
		developmentFallback.primary.map((item) => item.id),
		["home", "products", "cases", "solutions", "services", "knowledge", "about", "contact"],
	);
	assert.deepEqual(
		developmentFallback.footer.map((group) => group.id),
		["company", "content", "products", "services", "legal"],
	);
	assert.equal(
		developmentFallback.footer.find((group) => group.id === "legal")?.items[0]?.href,
		"/privacy/",
	);
});

test("footer groups use backend labels, order, links and locale prefixes while missing or empty groups are omitted", () => {
	const footerMenus = {
		services: {
			label: "Footer engineering services",
			items: [
				menuItem("s2", "Commissioning", "/en/services/category/commissioning/"),
				menuItem("s1", "Installation", "/services/category/installation_delivery/"),
			],
		},
		legal: {
			label: "Footer legal",
			items: [menuItem("legal-privacy", "Privacy notice", "/privacy/")],
		},
		company: {
			label: "Footer company",
			items: [
				menuItem("company-about", "About the company", "/about/"),
				menuItem("company-contact", "Contact the company", "/contact/"),
			],
		},
		products: {
			label: "Footer product categories",
			items: [menuItem("product-letters", "Lettering", "/products/category/letters/")],
		},
		content: {
			label: "Footer content",
			items: [
				menuItem("content-cases", "Published cases", "/cases/"),
				menuItem("content-products", "Published products", "/en/products/"),
			],
		},
	};
	const resolved = resolveNavigation({
		locale: "en",
		runtime: resolveModuleRuntime(),
		emdashPrimaryMenu: null,
		footerMenus,
		allowConfigFallback: false,
	});

	assert.deepEqual(
		resolved.footer.map((group) => [group.id, group.label]),
		[
			["company", "Footer company"],
			["content", "Footer content"],
			["products", "Footer product categories"],
			["services", "Footer engineering services"],
			["legal", "Footer legal"],
		],
	);
	assert.deepEqual(
		resolved.footer.find((group) => group.id === "services")?.items.map((item) => item.href),
		["/en/services/category/commissioning/", "/en/services/category/installation_delivery/"],
	);
	assert.equal(
		resolved.footer.find((group) => group.id === "content")?.items[1]?.href,
		"/en/products/",
	);
	assert.equal(resolved.footer.find((group) => group.id === "legal")?.items[0]?.label, "Privacy notice");
});

test("module visibility hides only affected entries and never rewrites category, tag or content URLs", () => {
	const runtime = resolveModuleRuntime();
	const productsHidden = runtime.map((module) =>
		module.contentCenters.includes("products")
			? {
					...module,
					contentCenters: module.contentCenters.filter((center) => center !== "products"),
				}
			: module,
	);
	const categoryUrl = "/products/category/storefront_signage/";
	const tagUrl = "/products/tag/waterproof/";
	const contentUrl = "/products/letters/";

	assert.equal(centerIdForHref(categoryUrl), "products");
	assert.equal(isHrefVisible(categoryUrl), true);
	assert.equal(isHrefVisible(categoryUrl, productsHidden), false);
	assert.equal(isHrefVisible(tagUrl, productsHidden), false);
	assert.equal(isHrefVisible(contentUrl, productsHidden), false);
	assert.equal(isHrefVisible("/cases/", productsHidden), true);

	const resolved = resolveNavigation({
		locale: "zh-cn",
		runtime: productsHidden,
		emdashPrimaryMenu: [
			menuItem("p1", "产品中心", "/products/"),
			menuItem("p2", "产品分类入口", categoryUrl),
			menuItem("c1", "工程案例", "/cases/"),
			menuItem("h1", "首页", "/"),
		],
		footerMenus: {
			content: {
				label: "内容中心",
				items: [
					menuItem("fp", "产品中心", "/products/"),
					menuItem("fc", "工程案例", "/cases/"),
				],
			},
			products: {
				label: "产品分类",
				items: [menuItem("fpc", "产品分类入口", categoryUrl)],
			},
		},
		allowConfigFallback: false,
	});
	assert.deepEqual(resolved.primary.map((item) => item.id), ["c1", "h1"]);
	assert.deepEqual(
		resolved.footer.map((group) => [group.id, group.items.map((item) => item.id)]),
		[["content", ["fc"]]],
	);
	assert.equal(categoryUrl, "/products/category/storefront_signage/");
	assert.equal(tagUrl, "/products/tag/waterproof/");
	assert.equal(contentUrl, "/products/letters/");
});

test("mobile system tabs are locale-aware, module-filtered and independent of CMS menu IDs", () => {
	const zh = resolveSystemTabs("zh-cn");
	assert.deepEqual(zh.map((item) => [item.id, item.href]), [
		["products", "/products/"],
		["cases", "/cases/"],
		["services", "/services/"],
		["knowledge", "/knowledge/"],
	]);

	const ar = resolveSystemTabs("ar");
	assert.deepEqual(ar.map((item) => [item.id, item.href]), [
		["products", "/ar/products/"],
		["cases", "/ar/cases/"],
		["services", "/ar/services/"],
		["knowledge", "/ar/knowledge/"],
	]);
	assert.equal(ar[0]?.label, "المنتجات");

	const productsHidden = resolveModuleRuntime().map((module) =>
		module.contentCenters.includes("products")
			? {
					...module,
					contentCenters: module.contentCenters.filter((center) => center !== "products"),
				}
			: module,
	);
	assert.deepEqual(resolveSystemTabs("en", productsHidden).map((item) => item.id), [
		"cases",
		"services",
		"knowledge",
	]);
});

test("site identity uses real settings and only falls back to placeholder brand in explicit development or preview", () => {
	const real = resolvePublicSiteIdentity({
		settings: { title: "  Verified Company  ", tagline: "  Verified tagline  " },
		fallbackName: "Commercial Theme",
		fallbackTagline: "Placeholder slogan",
		allowPlaceholderFallback: false,
	});
	assert.deepEqual(real, { title: "Verified Company", tagline: "Verified tagline" });

	const emptyProduction = resolvePublicSiteIdentity({
		settings: { title: " ", tagline: null },
		fallbackName: "Commercial Theme",
		fallbackTagline: "Placeholder slogan",
		allowPlaceholderFallback: false,
	});
	assert.deepEqual(emptyProduction, { title: "", tagline: "" });

	const explicitDevelopment = resolvePublicSiteIdentity({
		settings: {},
		fallbackName: "  Commercial Theme ",
		fallbackTagline: " Placeholder slogan ",
		allowPlaceholderFallback: true,
	});
	assert.deepEqual(explicitDevelopment, {
		title: "Commercial Theme",
		tagline: "Placeholder slogan",
	});
});

test("shell source wires backend menu hints, safe links, fixed tabs and production-safe identity without CSS or popup regressions", () => {
	const base = readText("src/layouts/Base.astro");
	assert.match(base, /loadPublicMenuSet\(locale\)/);
	assert.match(base, /getSiteSettingsWithCacheHint\(\)/);
	assert.doesNotMatch(base, /getMenuWithCacheHint/);
	assert.match(base, /Astro\.cache\.set\(settingsResult\.cacheHint\)/);
	assert.match(base, /Astro\.cache\.set\(menuSet\.cacheHint\)/);
	assert.match(base, /Astro\.cache\.set\(false\)/);
	assert.match(base, /allowPlaceholderFallback: allowDevelopmentFallback/);
	assert.match(base, /PREVIEW_FIXTURE_ENABLED \|\| import\.meta\.env\.DEV === true/);
	assert.match(base, /PUBLIC_MENU_NAMES\.footerLegal/);

	const header = readText("src/components/navigation/Header.astro");
	assert.doesNotMatch(header, /desktopNavOrder|sortNavItems/);
	assert.match(header, /const desktopNavItems = navigation\.primary/);
	assert.match(header, /const drawerItems = navigation\.primary/);
	assert.doesNotMatch(header, /data-nav-dropdown|desktop-nav__dropdown|mobile-nav-group/);
	assert.ok((header.match(/rel=\{item\.target === "_blank" \? "noopener noreferrer" : undefined\}/g) ?? []).length >= 2);

	const footer = readText("src/components/navigation/Footer.astro");
	assert.match(footer, /navigation\.footer/);
	assert.doesNotMatch(footer, /primaryById|productParent|serviceParent|localizedPath\(locale, "\/about\/"\)/);
	assert.doesNotMatch(footer, /footer\.heroLead/);
	assert.doesNotMatch(footer, /id: "privacy"/);
	assert.match(footer, /\{siteTagline && <p class="commercial-footer__tagline">\{siteTagline\}<\/p>\}/);
	assert.match(footer, /siteNavItems\.map/);
	assert.match(footer, /footerProductItems\.map/);
	assert.match(footer, /footerServiceItems\.map/);
	assert.match(footer, /loadCommercialTaxonomyTerms/);
	assert.match(footer, /legalGroup\?\.label/);
	assert.ok((footer.match(/rel=\{item\.target === "_blank" \? "noopener noreferrer" : undefined\}/g) ?? []).length >= 3);
	assert.match(footer, /hasCopyrightIdentity && <span data-footer-copyright>/);

	const tabs = readText("src/components/navigation/MobileTabbar.astro");
	assert.match(tabs, /resolveSystemTabs\(locale\)/);
	assert.doesNotMatch(tabs, /navigation\.primary|tabIds/);
	assert.match(tabs, /aria-current=\{active \? "page" : undefined\}/);
	assert.match(tabs, /aria-label=\{t\("common\.menu"\)\}/);

	const home = readText("src/pages/index.astro");
	assert.match(home, /resolvePublicSiteIdentity/);
	assert.match(home, /PREVIEW_FIXTURE_ENABLED \|\| import\.meta\.env\.DEV === true/);
	assert.doesNotMatch(home, /brandConfig\.name \|\| "Site"/);
});

test("mobile drawer keeps the backdrop out of tab order and traps focus with a stable initial target", () => {
	const header = readText("src/components/navigation/Header.astro");
	assert.match(header, /drawerBackdrop\.tabIndex = -1/);
	assert.doesNotMatch(header, /drawerBackdrop\.tabIndex\s*=\s*open\s*\?/);
	assert.match(header, /function focusInitialControl\(\)/);
	assert.match(header, /style\.visibility !== "visible"/);
	assert.match(header, /target\.getClientRects\(\)\.length === 0/);
	assert.match(
		header,
		/drawerFocusFrame = requestAnimationFrame\(\(\) => \{[\s\S]*?drawerFocusFrame = requestAnimationFrame/,
	);
	assert.match(header, /drawerFocusTimer = setTimeout\(\(\) => \{[\s\S]*?\}, 260\)/);
	assert.match(header, /drawer\?\.addEventListener\("transitionend"/);
	assert.match(header, /if \(event\.defaultPrevented\) return/);
	assert.match(header, /document\.addEventListener\("keydown"/);
	assert.match(header, /drawer\.contains\(document\.activeElement\)/);
	assert.match(header, /element\.closest\("\[inert\]"\)/);
	assert.match(header, /element\.closest\("details:not\(\[open\]\)"\)/);
	assert.match(header, /element\.tagName === "SUMMARY" && element\.parentElement === closedDetails/);
	assert.match(header, /event\.shiftKey\s*\?\s*last\s*:\s*first/);
	assert.match(header, /setDrawerState\(false\)/);
	assert.doesNotMatch(header, /for \(const node of backgroundNodes\) node\.inert = false/);
});

test("floating rail mobile sheet waits for visibility and Escape only handles its own layer", () => {
	const rail = readText("src/components/common/FloatingRail.astro");
	assert.match(rail, /function focusInitialMobileAction\(\)/);
	assert.match(rail, /style\.visibility !== "visible"/);
	assert.match(rail, /target\.getClientRects\(\)\.length === 0/);
	assert.match(
		rail,
		/mobileSheetFocusFrame = requestAnimationFrame\(\(\) => \{[\s\S]*?mobileSheetFocusFrame = requestAnimationFrame/,
	);
	assert.match(rail, /mobileSheetFocusTimer = setTimeout\(\(\) => \{[\s\S]*?\}, 220\)/);
	assert.match(rail, /mobileSheet\?\.addEventListener\("transitionend"/);
	assert.match(rail, /if \(event\.key !== "Escape" \|\| event\.defaultPrevented\) return/);
	assert.match(rail, /if \(!mobileOpen && !openToggle\) return/);
	assert.match(rail, /if \(mobileOpen\) \{\s*setMobileSheet\(false, true\)/);
	assert.match(rail, /mobileSheetOwnsTabbarInert/);
	assert.doesNotMatch(rail, /if \(mobileTabbar\) mobileTabbar\.inert = open/);
});

test("floating rail releases tabbar inert only while it owns it and Header drawer is closed", () => {
	const rail = readText("src/components/common/FloatingRail.astro");
	const header = readText("src/components/navigation/Header.astro");
	assert.match(
		rail,
		/const headerDrawer = document\.querySelector\("\[data-mobile-nav\]"\) as HTMLElement \| null/,
	);
	assert.match(
		rail,
		/const shouldReleaseTabbarInert =\s*mobileSheetOwnsTabbarInert && headerDrawer\?\.dataset\.state !== "open"/,
	);
	assert.match(
		rail,
		/mobileSheetOwnsTabbarInert = false;\s*if \(mobileTabbar && shouldReleaseTabbarInert\) \{\s*mobileTabbar\.inert = false/,
	);
	assert.doesNotMatch(
		rail,
		/if \(mobileTabbar && mobileSheetOwnsTabbarInert\) \{\s*mobileTabbar\.inert = false/,
	);
	assert.match(rail, /if \(event\.key !== "Escape" \|\| event\.defaultPrevented\) return/);
	assert.match(rail, /if \(!mobileOpen && !openToggle\) return/);
	assert.match(header, /for \(const node of backgroundNodes\) node\.inert = open/);
});

test("v43 microcopy uses at least 12px and mobile knowledge actions keep 44px touch targets", () => {
	const css = readText("src/theme/commercial-v43.css");
	const pixelFontSizes = [...css.matchAll(/font-size:\s*([\d.]+)px/g)].map((match) =>
		Number.parseFloat(match[1]),
	);
	assert.ok(pixelFontSizes.length > 20);
	assert.deepEqual(
		pixelFontSizes.filter((size) => size < 12),
		[],
		"v43 must not shrink metadata or body copy below 12px",
	);
	assert.match(
		css,
		/\.commercial-knowledge-rail__consult \.button\s*\{[^}]*min-block-size:\s*44px/,
	);
});

test("knowledge center shares the taxonomy strip instead of a separate content-type quick filter", () => {
	const page = readText("src/layouts/ContentCenterListPage.astro");
	const css = readText("src/theme/commercial-v43.css");
	assert.match(page, /\{taxonomyTerms\.length > 0 && \(\s*<nav/);
	assert.doesNotMatch(page, /commercial-knowledge-types/);
	assert.doesNotMatch(css, /commercial-knowledge-types/);
	assert.match(
		css,
		/grid-template-areas:\s*"taxonomy taxonomy"\s*"sidebar sidebar"\s*"results rail"/,
	);
});

test("mobile hit areas keep 44px logical targets for footer, card, filing and breadcrumb links", () => {
	const css = readText("src/theme/commercial-v43.css");
	const baseCss = readText("src/theme/commercial.css");
	const mobileAcceptance = css.slice(css.indexOf("/* Batch 4 mobile acceptance"));
	assert.ok(mobileAcceptance.length > 0);
	for (const selector of [
		".precision-footer .commercial-footer__column li a",
		".precision-footer .footer-platforms a",
		".precision-footer .footer-legal-info__filings a",
		".theme-commercial .commercial-entry-card h3 a",
		".theme-commercial .breadcrumbs li a",
	]) {
		assert.ok(mobileAcceptance.includes(selector), `${selector} must have a 44px mobile hit area`);
	}
	assert.match(mobileAcceptance, /min-block-size:\s*2\.75rem/);
	assert.match(mobileAcceptance, /min-inline-size:\s*2\.75rem/);
	assert.doesNotMatch(mobileAcceptance, /font-size|line-height|padding-inline/);
	assert.match(
		baseCss,
		/\.precision-drawer \.mobile-search input\s*\{[^}]*min-block-size:\s*2\.75rem/,
	);
	assert.match(
		baseCss,
		/\.precision-drawer \.mobile-search button\s*\{[^}]*min-block-size:\s*2\.75rem/,
	);
	assert.match(
		mobileAcceptance,
		/\.precision-rail \.floating-rail__toast\s*\{[^}]*transform:\s*translateY\(0\.625rem\)/,
	);
	assert.match(
		mobileAcceptance,
		/\.precision-rail \.floating-rail__toast\[data-state="visible"\]\s*\{[^}]*transform:\s*translateY\(0\)/,
	);
});

test("public shell seeds settings and six-menu cache tags before streaming for production pages", async () => {
	assert.equal(shouldRegisterPublicShellCache("GET", "/"), true);
	assert.equal(shouldRegisterPublicShellCache("HEAD", "/ar/"), true);
	assert.equal(shouldRegisterPublicShellCache("POST", "/"), false);
	assert.equal(shouldRegisterPublicShellCache("GET", "/api/inquiry"), false);
	assert.equal(shouldRegisterPublicShellCache("GET", "/_emdash/admin"), false);
	assert.equal(shouldRegisterPublicShellCache("GET", "/admin"), false);
	assert.equal(shouldRegisterPublicShellCache("GET", "/preview/home"), false);

	const tags = new Set();
	const calls = [];
	const cache = {
		enabled: true,
		set(input) {
			calls.push(input);
			for (const tag of input.tags ?? []) tags.add(tag);
		},
	};
	const registered = await registerPublicShellCache(
		{ method: "GET", pathname: "/es/contact/", locale: "es", cache },
		{
			loadSettings: async () => ({ cacheHint: { tags: ["emdash:settings"] } }),
			loadMenus: async (locale) => ({
				cacheHint: {
					tags: [
						"emdash:menu:primary",
						"emdash:menu:footer-company",
						"emdash:menu:footer-content",
						"emdash:menu:footer-products",
						"emdash:menu:footer-services",
						"emdash:menu:footer-legal",
						`locale:${locale}`,
					],
				},
			}),
		},
	);
	assert.equal(registered, true);
	assert.equal(calls.length, 2);
	for (const tag of [
		"emdash:settings",
		"emdash:menu:primary",
		"emdash:menu:footer-legal",
		"locale:es",
	]) {
		assert.ok(tags.has(tag), `missing shared cache tag ${tag}`);
	}

	const skippedCache = { enabled: false, set() { throw new Error("must not set when disabled"); } };
	assert.equal(
		await registerPublicShellCache({
			method: "GET",
			pathname: "/",
			locale: "zh-cn",
			cache: skippedCache,
		}),
		false,
	);
	const privateCache = { enabled: true, set() { throw new Error("must not set on private route"); } };
	assert.equal(
		await registerPublicShellCache({
			method: "GET",
			pathname: "/api/inquiry",
			locale: "zh-cn",
			cache: privateCache,
		}),
		false,
	);

	const middleware = readText("src/middleware.ts");
	assert.match(middleware, /registerPublicShellCache\(\{/);
	assert.match(middleware, /pathname: context\.url\.pathname/);
	assert.match(middleware, /cache: context\.cache/);
	assert.ok(
		middleware.indexOf("registerPublicShellCache(") < middleware.indexOf("return next()"),
		"shared tags must be seeded before next() starts the page stream",
	);
});
