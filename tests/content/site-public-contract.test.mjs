import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { validateSeed } from "emdash";

import { loadPublicSiteProfileWithCacheHint, resolvePublicSiteProfile } from "../../src/lib/content/public-site-profile.ts";
import {
	PUBLIC_MENU_NAMES,
	PUBLIC_MENU_NAME_LIST,
	collectMenuDependencyTags,
	loadPublicMenuSet,
	loadPublicMenuWithCacheHint,
} from "../../src/lib/content/public-menus.ts";

const SEED_PATH = new URL("../../seed/site-public.seed.json", import.meta.url);
const LOCALES = ["zh-cn", "en", "es", "ru", "ar"];

function menu(name, urls) {
	return {
		data: {
			id: `menu-${name}`,
			name,
			label: name,
			locale: "en",
			translationGroup: null,
			items: urls.map((url, index) => ({
				id: `${name}-${index}`,
				label: `Item ${index}`,
				url,
				children: [],
			})),
		},
		cacheHint: { tags: [`emdash:menu:${name}`] },
	};
}

test("public menu names are frozen for primary and footer groups", () => {
	assert.deepEqual(PUBLIC_MENU_NAME_LIST, [
		"primary",
		"footer-company",
		"footer-content",
		"footer-products",
		"footer-services",
		"footer-legal",
	]);
	assert.equal(PUBLIC_MENU_NAMES.primary, "primary");
	assert.equal(PUBLIC_MENU_NAMES.footerLegal, "footer-legal");
});

test("menu dependency tags cover locale-prefixed, nested content URLs and ignore fixed/external links", () => {
	const items = [
		{ id: "1", label: "Products", url: "/en/products/door-sign/", children: [] },
		{
			id: "2",
			label: "Cases",
			url: "/cases/",
			children: [
				{ id: "3", label: "Case", url: "/ar/cases/case-1/?ref=menu", children: [] },
				{ id: "4", label: "Post", url: "/posts/hello", children: [] },
			],
		},
		{ id: "5", label: "About", url: "/about/", children: [] },
		{ id: "6", label: "Search", url: "/search/?q=product", children: [] },
		{ id: "7", label: "External", url: "https://example.com/products/x", children: [] },
		{ id: "8", label: "Hash", url: "#top", children: [] },
	];
	assert.deepEqual(collectMenuDependencyTags(items), ["cases", "posts", "products"]);
	assert.deepEqual(collectMenuDependencyTags(null), []);
});

test("loadPublicMenuWithCacheHint merges native menu tag with content collection dependency tags", async () => {
	const calls = [];
	const loader = async (name, options) => {
		calls.push({ name, options });
		return menu(name, [
			"/en/products/door-sign/",
			"/cases/case-1/",
			"/about/",
			"/solutions/",
		]);
	};

	const result = await loadPublicMenuWithCacheHint("primary", { locale: "en" }, loader);
	assert.deepEqual(calls, [{ name: "primary", options: { locale: "en" } }]);
	assert.equal(result.data?.name, "primary");
	assert.deepEqual(result.dependencyTags, ["cases", "products", "solutions"]);
	assert.deepEqual(result.cacheHint.tags, [
		"emdash:menu:primary",
		"cases",
		"products",
		"solutions",
	]);

	await assert.rejects(
		() => loadPublicMenuWithCacheHint("not-a-menu", {}, loader),
		/Unsupported public menu name/,
	);
});

test("loadPublicMenuSet loads all six menus with a locale and merges tags while preserving missing menus as null", async () => {
	const calls = [];
	const loader = async (name, options) => {
		calls.push({ name, options });
		if (name === "footer-legal") {
			return { data: null, cacheHint: { tags: [`emdash:menu:${name}`] } };
		}
		return menu(name, name === "primary" ? ["/products/"] : ["/cases/"]);
	};

	const result = await loadPublicMenuSet("ar", loader);
	assert.equal(calls.length, 6);
	assert.ok(calls.every((call) => call.options?.locale === "ar"));
	assert.equal(result.menus["footer-legal"], null);
	assert.equal(result.menus.primary?.name, "primary");
	assert.deepEqual(new Set(result.cacheHint.tags), new Set([
		"emdash:menu:primary",
		"emdash:menu:footer-company",
		"emdash:menu:footer-content",
		"emdash:menu:footer-products",
		"emdash:menu:footer-services",
		"emdash:menu:footer-legal",
		"products",
		"cases",
	]));
});

test("public site profile whitelists native settings and controlled public fields, rejecting unsafe values", () => {
	const settings = {
		title: "  Acme Signage  ",
		tagline: "Verified wayfinding and signage",
		url: "https://www.example.com/",
		logo: {
			mediaId: "logo-1",
			url: "https://cdn.example.com/logo.png",
			alt: "Acme",
			width: 120,
			height: 40,
		},
		favicon: { mediaId: "fav-1", url: "/_emdash/api/media/file/fav.png" },
		seo: {
			titleSeparator: " — ",
			googleVerification: "google-token",
			bingVerification: "bing-token",
			robotsTxt: "User-agent: *\nAllow: /",
			disallowAiTraining: true,
			defaultOgImage: { mediaId: "og-1", url: "https://cdn.example.com/og.png", alt: "OG" },
		},
		social: {
			twitter: "https://x.com/acme",
			facebook: "https://facebook.com/acme",
			github: "javascript:alert(1)",
			youtube: "http://youtube.com/acme",
		},
		postsPerPage: 10,
		dateFormat: "YYYY-MM-DD",
		timezone: "Asia/Shanghai",
		staging: true,
		internalSecret: "DO_NOT_EXPOSE",
	};
	const brand = {
		name: "Static Brand Name",
		tagline: "Static Brand Tagline",
		contact: {
			phone: "+86 021-5555 0101",
			email: "sales@example.com",
			address: "上海市浦东新区示例路 1 号",
			serviceHours: "Mon–Fri 09:00–18:00",
			internalExtension: "secret-ext",
		},
		legal: {
			enterpriseName: "上海示例广告工程有限公司",
			copyrightNotice: "",
			icp: { number: "沪ICP备00000000号", url: "https://beian.miit.gov.cn/" },
			publicSecurity: { number: "沪公网安备 00000000000000号", url: "http://example.com/bad" },
			legalNotice: { href: "/legal-notice/" },
			internalContractRef: "SECRET-CONTRACT",
		},
		internalBrandSecret: "DO_NOT_EXPOSE_BRAND",
	};
	const social = {
		allowedPlatforms: ["wechat", "weibo", "linkedin", "not-in-code-allowlist"],
		accounts: [
			{ platform: "wechat", label: "公众号", url: "https://mp.weixin.qq.com/s/abc" },
			{ platform: "weibo", label: "微博", url: "http://weibo.com/acme" },
			{ platform: "linkedin", label: "LinkedIn", url: "https://www.linkedin.com/company/acme" },
			{ platform: "not-in-code-allowlist", label: "Bad", url: "https://bad.example.com/" },
			{ platform: "wechat", label: "Bad JS", url: "javascript:alert(1)" },
			{ platform: "wechat", label: " ", url: "https://ignored.example.com/" },
			{ platform: "wechat", label: "Duplicate", url: "https://mp.weixin.qq.com/s/abc" },
		],
		internalSocialSecret: "DO_NOT_EXPOSE_SOCIAL",
	};

	const profile = resolvePublicSiteProfile(settings, { brand, social, seo: { titleSeparator: " | " } });
	assert.equal(profile.title, "Acme Signage");
	assert.equal(profile.tagline, "Verified wayfinding and signage");
	assert.equal(profile.siteUrl, "https://www.example.com");
	assert.deepEqual(profile.logo, {
		id: "logo-1",
		src: "https://cdn.example.com/logo.png",
		alt: "Acme",
		width: 120,
		height: 40,
	});
	assert.equal(profile.faviconUrl, "/_emdash/api/media/file/fav.png");
	assert.deepEqual(profile.contact, {
		phone: "+86 021-5555 0101",
		email: "sales@example.com",
		address: "上海市浦东新区示例路 1 号",
		serviceHours: "Mon–Fri 09:00–18:00",
	});
	assert.equal(profile.enterpriseName, "上海示例广告工程有限公司");
	assert.equal(profile.copyrightNotice, null);
	assert.deepEqual(profile.legal.icp, {
		number: "沪ICP备00000000号",
		href: "https://beian.miit.gov.cn/",
	});
	assert.equal(profile.legal.publicSecurity, null, "http filing URL must be rejected");
	assert.equal(profile.legal.legalNoticeHref, "/legal-notice/");
	assert.deepEqual(profile.social.accounts, [
		{ platform: "wechat", label: "公众号", url: "https://mp.weixin.qq.com/s/abc" },
		{ platform: "linkedin", label: "LinkedIn", url: "https://www.linkedin.com/company/acme" },
	]);
	assert.deepEqual(profile.social.native, [
		{ platform: "x", label: "X", url: "https://x.com/acme" },
		{ platform: "facebook", label: "Facebook", url: "https://facebook.com/acme" },
	]);
	assert.deepEqual(profile.seo, {
		titleSeparator: " — ",
		googleVerification: "google-token",
		bingVerification: "bing-token",
		robotsTxt: "User-agent: *\nAllow: /",
		disallowAiTraining: true,
		defaultOgImage: { mediaId: "og-1", url: "https://cdn.example.com/og.png", alt: "OG" },
	});

	const serialized = JSON.stringify(profile);
	for (const forbidden of [
		"DO_NOT_EXPOSE",
		"secret-ext",
		"SECRET-CONTRACT",
		"DO_NOT_EXPOSE_BRAND",
		"DO_NOT_EXPOSE_SOCIAL",
		"postsPerPage",
		"staging",
		"internalSecret",
	]) {
		assert.equal(serialized.includes(forbidden), false, `${forbidden} must not be exposed`);
	}
});

test("public site profile keeps empty, malformed and unsafe values empty instead of inventing facts", () => {
	const profile = resolvePublicSiteProfile(
		{
			title: " ",
			tagline: " ",
			url: "javascript:alert(1)",
			seo: { titleSeparator: " ", defaultOgImage: { mediaId: "x", url: "data:image/png;base64,xx" } },
		},
		{
			brand: {
				name: "Theme Placeholder",
				tagline: "Theme placeholder tagline",
				contact: { phone: "abc", email: "not-an-email", address: "   ", serviceHours: null },
				legal: {
					icp: { number: "沪ICP备00000000号", url: "http://beian.miit.gov.cn/" },
					publicSecurity: { number: "", url: "https://example.com" },
					legalNotice: { href: "//evil.example/notice" },
				},
			},
			social: { allowedPlatforms: [], accounts: [] },
			seo: { titleSeparator: " | " },
		},
	);

	assert.equal(profile.title, "Theme Placeholder");
	assert.equal(profile.tagline, "Theme placeholder tagline");
	assert.equal(profile.siteUrl, null);
	assert.deepEqual(profile.contact, { phone: null, email: null, address: null, serviceHours: null });
	assert.equal(profile.legal.icp, null);
	assert.equal(profile.legal.publicSecurity, null);
	assert.equal(profile.legal.legalNoticeHref, null);
	assert.deepEqual(profile.social, { accounts: [], native: [] });
	assert.equal(profile.seo.titleSeparator, " | ");
	assert.equal(profile.seo.defaultOgImage, null);
	assert.equal(profile.seo.googleVerification, null);
	assert.equal(profile.seo.disallowAiTraining, false);
	assert.equal(profile.logo, null);
	assert.equal(profile.faviconUrl, null);

	// Explicit empty brand input must not invent enterprise facts. The bundled
	// demo brand config is asserted separately by routes-and-config.test.mjs.
	const defaults = resolvePublicSiteProfile({}, { brand: { contact: {}, legal: {} } });
	assert.equal(defaults.legal.icp, null);
	assert.equal(defaults.legal.publicSecurity, null);
	assert.equal(defaults.legal.legalNoticeHref, null);
	assert.deepEqual(defaults.contact, { phone: null, email: null, address: null, serviceHours: null });
	assert.deepEqual(defaults.social.accounts, []);
});

test("loadPublicSiteProfileWithCacheHint preserves EmDash settings cache hint", async () => {
	const result = await loadPublicSiteProfileWithCacheHint(async () => ({
		data: { title: "Loaded Title" },
		cacheHint: { tags: ["emdash:settings"] },
	}));
	assert.equal(result.data.title, "Loaded Title");
	assert.deepEqual(result.cacheHint, { tags: ["emdash:settings"] });
});

test("seed/site-public.seed.json defines 30 valid native EmDash menus across five locales with no content or settings", () => {
	const seed = JSON.parse(readFileSync(SEED_PATH, "utf8"));
	const validation = validateSeed(seed, { validateContent: false });
	assert.equal(validation.valid, true, JSON.stringify(validation.errors));
	assert.equal(validation.errors.length, 0);
	assert.deepEqual(Object.keys(seed).sort(), ["$schema", "defaultLocale", "menus", "meta", "version"]);
	assert.equal(seed.defaultLocale, "zh-cn");
	assert.equal(seed.menus.length, 30);

	const names = ["primary", "footer-company", "footer-content", "footer-products", "footer-services", "footer-legal"];
	const expectedCounts = {
		primary: 8,
		"footer-company": 2,
		"footer-content": 5,
		"footer-products": 6,
		"footer-services": 5,
		"footer-legal": 1,
	};
	for (const locale of LOCALES) {
		const localized = seed.menus.filter((entry) => entry.locale === locale);
		assert.deepEqual(localized.map((entry) => entry.name).sort(), [...names].sort(), `missing menu for ${locale}`);
		for (const entry of localized) {
			assert.equal(entry.items.length, expectedCounts[entry.name], `${locale}/${entry.name} item count`);
			assert.ok(entry.label.trim().length > 0);
			for (const item of entry.items) {
				assert.equal(item.type, "custom");
				assert.match(item.url, /^\/[a-z0-9/_-]*$/);
				assert.ok(item.label.trim().length > 0);
				assert.equal(/TODO|placeholder/i.test(`${entry.label} ${item.label}`), false);
			}
			if (locale !== "zh-cn") {
				assert.equal(entry.translationOf, `menu:${entry.name}:zh-cn`);
				const zh = seed.menus.find((candidate) => candidate.locale === "zh-cn" && candidate.name === entry.name);
				assert.notEqual(entry.label, zh.label, `${locale}/${entry.name} label should be localized`);
			}
		}
	}

	const zhPrimary = seed.menus.find((entry) => entry.locale === "zh-cn" && entry.name === "primary");
	assert.deepEqual(zhPrimary.items.map((item) => [item.label, item.url]), [
		["首页", "/"],
		["产品中心", "/products/"],
		["工程案例", "/cases/"],
		["解决方案", "/solutions/"],
		["服务项目", "/services/"],
		["知识中心", "/knowledge/"],
		["关于我们", "/about/"],
		["联系我们", "/contact/"],
	]);
	const arPrimary = seed.menus.find((entry) => entry.locale === "ar" && entry.name === "primary");
	assert.equal(arPrimary.items[0].label, "الرئيسية");
	const ruLegal = seed.menus.find((entry) => entry.locale === "ru" && entry.name === "footer-legal");
	assert.deepEqual(ruLegal.items, [{ type: "custom", label: "Конфиденциальность", url: "/privacy/", target: "_self" }]);
});
