import assert from "node:assert/strict";
import test from "node:test";

import {
	composePublicDocumentTitle,
	hasPublicCopyrightIdentity,
	listPublicSocialAccounts,
	resolveEnterpriseFooterLegal,
	resolvePublicContactLinks,
} from "../../src/components/common/public-enterprise.ts";
import { resolvePublicSiteProfile } from "../../src/lib/content/public-site-profile.ts";
import { readText } from "./helpers.mjs";

function configuredProfile() {
	return resolvePublicSiteProfile(
		{
			title: "  Verified Enterprise  ",
			tagline: "  Verified engineering delivery  ",
			url: "https://www.example.com/",
			social: {
				twitter: "https://x.com/acme",
				github: "javascript:alert(1)",
				facebook: "https://facebook.com/acme",
			},
			seo: {
				titleSeparator: " — ",
				googleVerification: "google-verification-token",
				bingVerification: "bing-verification-token",
				robotsTxt: "User-agent: *\nAllow: /",
				disallowAiTraining: true,
				defaultOgImage: {
					mediaId: "og-1",
					url: "https://cdn.example.com/og.png",
					alt: "Verified Enterprise",
				},
			},
			internalSecret: "DO_NOT_EXPOSE",
		},
		{
			brand: {
				name: "Commercial Theme",
				tagline: "Theme placeholder",
				contact: {
					phone: "+86 021-5555 0101",
					email: "sales@example.com",
					address: "上海市浦东新区示例路 1 号",
					serviceHours: "周一至周五 09:00–18:00",
					internalExtension: "secret-ext",
				},
				legal: {
					enterpriseName: "上海示例广告工程有限公司",
					copyrightNotice: "",
					icp: {
						number: "沪ICP备00000000号",
						url: "https://beian.miit.gov.cn/",
					},
					publicSecurity: {
						number: "沪公网安备 00000000000000号",
						url: "https://beian.mps.gov.cn/",
					},
					legalNotice: { href: "/legal-notice/" },
					internalContractRef: "DO_NOT_EXPOSE_CONTRACT",
				},
			},
			social: {
				allowedPlatforms: ["wechat", "weibo", "linkedin", "x"],
				accounts: [
					{ platform: "wechat", label: "WeChat Official", url: "https://mp.weixin.qq.com/s/abc" },
					{ platform: "weibo", label: "Weibo HTTP", url: "http://weibo.com/acme" },
					{ platform: "x", label: "X duplicate", url: "https://x.com/acme" },
					{ platform: "linkedin", label: "LinkedIn", url: "https://www.linkedin.com/company/acme" },
					{ platform: "wechat", label: "Script", url: "javascript:alert(1)" },
					{ platform: "not-allowed", label: "Unknown", url: "https://unknown.example.com" },
				],
			},
			seo: { titleSeparator: " | " },
		},
	);
}

test("normalized public contact fields render only valid values and never empty links", () => {
	const profile = configuredProfile();
	const links = resolvePublicContactLinks(profile.contact);
	assert.deepEqual(links, {
		phone: {
			value: "+86 021-5555 0101",
			href: "tel:+8602155550101",
		},
		email: {
			value: "sales@example.com",
			href: "mailto:sales@example.com",
		},
		address: "上海市浦东新区示例路 1 号",
		serviceHours: "周一至周五 09:00–18:00",
	});

	const empty = resolvePublicSiteProfile(
		{},
		{
			brand: {
				name: "Commercial Theme",
				tagline: "Theme placeholder",
				contact: { phone: " ", email: null, address: "\t", serviceHours: "" },
				legal: {
					icp: { number: "", url: "" },
					publicSecurity: { number: "", url: "" },
					legalNotice: { href: "" },
				},
			},
			social: { allowedPlatforms: [], accounts: [] },
			seo: { titleSeparator: " | " },
		},
	);
	assert.deepEqual(resolvePublicContactLinks(empty.contact), {
		phone: null,
		email: null,
		address: null,
		serviceHours: null,
	});
	assert.deepEqual(
		resolvePublicContactLinks({
			phone: "javascript:alert(1)",
			email: "not-an-email",
			address: "   ",
			serviceHours: null,
		}),
		{ phone: null, email: null, address: null, serviceHours: null },
	);
});

test("native social links and controlled accounts are normalized, HTTPS-only and deduplicated", () => {
	const profile = configuredProfile();
	const accounts = listPublicSocialAccounts(profile.social);
	assert.deepEqual(
		accounts.map((account) => [account.platform, account.label, account.url]),
		[
			["x", "X", "https://x.com/acme"],
			["facebook", "Facebook", "https://facebook.com/acme"],
			["wechat", "WeChat Official", "https://mp.weixin.qq.com/s/abc"],
			["linkedin", "LinkedIn", "https://www.linkedin.com/company/acme"],
		],
	);
	assert.equal(accounts.some((account) => account.label === "X duplicate"), false);
	assert.equal(accounts.some((account) => /^http:|^javascript:/i.test(account.url)), false);

	// Defense in depth: even a caller bypassing the profile helper cannot turn
	// unsafe or credentialed URLs into rendered links.
	const defensivelyFiltered = listPublicSocialAccounts({
		native: [
			{ platform: "x", label: "HTTP", url: "http://x.com/acme" },
			{ platform: "x", label: "Credentials", url: "https://user:pass@x.com/acme" },
			{ platform: "x", label: "Valid", url: "https://x.com/acme" },
		],
		accounts: [
			{ platform: "x", label: "Duplicate", url: "https://x.com/acme" },
			{ platform: "wechat", label: "Script", url: "javascript:alert(1)" },
		],
	});
	assert.deepEqual(defensivelyFiltered, [
		{ platform: "x", label: "Valid", url: "https://x.com/acme" },
	]);
});

test("legal rendering requires number plus HTTPS URL and keeps explicit copyright or verified enterprise identity", () => {
	const profile = configuredProfile();
	const legal = resolveEnterpriseFooterLegal(profile, "", 2026);
	assert.equal(legal.enterpriseName, "上海示例广告工程有限公司");
	assert.equal(legal.copyrightNotice, "© 2026 上海示例广告工程有限公司");
	assert.deepEqual(legal.icp, {
		number: "沪ICP备00000000号",
		href: "https://beian.miit.gov.cn/",
	});
	assert.deepEqual(legal.publicSecurity, {
		number: "沪公网安备 00000000000000号",
		href: "https://beian.mps.gov.cn/",
	});
	assert.equal(legal.legalNoticeHref, "/legal-notice/");
	assert.equal(hasPublicCopyrightIdentity(profile, legal, ""), true);

	const explicitCopyright = resolvePublicSiteProfile(
		{},
		{
			brand: {
				contact: {},
				legal: {
					enterpriseName: "",
					copyrightNotice: "© 2026 Verified Enterprise. All rights reserved.",
					icp: { number: "only-number", url: "" },
					publicSecurity: { number: "credentials", url: "https://user:pass@example.com/" },
					legalNotice: { href: "//evil.example/notice" },
				},
			},
			social: { allowedPlatforms: [], accounts: [] },
			seo: { titleSeparator: " | " },
		},
	);
	const explicitLegal = resolveEnterpriseFooterLegal(explicitCopyright, "", 2026);
	assert.equal(explicitLegal.copyrightNotice, "© 2026 Verified Enterprise. All rights reserved.");
	assert.equal(explicitLegal.icp, null, "a filing number without its HTTPS URL is private");
	assert.equal(explicitLegal.publicSecurity, null, "credentialed filing URL is rejected");
	assert.equal(explicitLegal.legalNoticeHref, null, "protocol-relative legal link is rejected");

	const empty = resolvePublicSiteProfile(
		{},
		{
			brand: { contact: {}, legal: { icp: { number: "", url: "" } } },
			social: { allowedPlatforms: [], accounts: [] },
			seo: { titleSeparator: " | " },
		},
	);
	const emptyLegal = resolveEnterpriseFooterLegal(empty, "", 2026);
	assert.equal(emptyLegal.enterpriseName, "");
	assert.equal(emptyLegal.icp, null);
	assert.equal(emptyLegal.publicSecurity, null);
	assert.equal(emptyLegal.legalNoticeHref, null);
	assert.equal(hasPublicCopyrightIdentity(empty, emptyLegal, ""), false);
});

test("public SEO profile is a whitelist and only normalized titleSeparator is composed by the shell", () => {
	const profile = configuredProfile();
	assert.deepEqual(Object.keys(profile).sort(), [
		"contact",
		"copyrightNotice",
		"enterpriseName",
		"faviconUrl",
		"legal",
		"logo",
		"seo",
		"siteUrl",
		"social",
		"tagline",
		"title",
	]);
	assert.deepEqual(Object.keys(profile.seo).sort(), [
		"bingVerification",
		"defaultOgImage",
		"disallowAiTraining",
		"googleVerification",
		"robotsTxt",
		"titleSeparator",
	]);
	assert.deepEqual(profile.seo, {
		titleSeparator: " — ",
		googleVerification: "google-verification-token",
		bingVerification: "bing-verification-token",
		robotsTxt: "User-agent: *\nAllow: /",
		disallowAiTraining: true,
		defaultOgImage: {
			mediaId: "og-1",
			url: "https://cdn.example.com/og.png",
			alt: "Verified Enterprise",
		},
	});
	assert.equal(JSON.stringify(profile).includes("DO_NOT_EXPOSE"), false);
	assert.equal(JSON.stringify(profile).includes("secret-ext"), false);

	const unsafeSeo = resolvePublicSiteProfile(
		{
			seo: {
				titleSeparator: " ",
				googleVerification: "x".repeat(301),
				bingVerification: "bing-token",
				disallowAiTraining: "yes",
				defaultOgImage: { mediaId: "bad", url: "javascript:alert(1)" },
			},
		},
		{ brand: { contact: {}, legal: {} }, social: { allowedPlatforms: [], accounts: [] }, seo: {} },
	);
	assert.equal(unsafeSeo.seo.titleSeparator, " | ");
	assert.equal(unsafeSeo.seo.googleVerification, null);
	assert.equal(unsafeSeo.seo.bingVerification, "bing-token");
	assert.equal(unsafeSeo.seo.disallowAiTraining, false);
	assert.equal(unsafeSeo.seo.defaultOgImage, null);

	assert.equal(composePublicDocumentTitle("Products", "Verified Enterprise", profile.seo.titleSeparator), "Products — Verified Enterprise");
	assert.equal(composePublicDocumentTitle("Verified Enterprise", "Verified Enterprise", " | "), "Verified Enterprise");
	assert.equal(composePublicDocumentTitle("Products | Verified Enterprise", "Verified Enterprise", " | "), "Products | Verified Enterprise");
	assert.equal(composePublicDocumentTitle("Products", "", " | "), "Products");
	assert.equal(composePublicDocumentTitle("", "Verified Enterprise", " | "), "Verified Enterprise");
});

function inlineScripts(source) {
	return [...source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)]
		.map((match) => match[1] ?? "")
		.join("\n");
}

test("public shell consumes profile server-side without raw enterprise config imports or whole-profile client serialization", () => {
	const base = readText("src/layouts/Base.astro");
	const footer = readText("src/components/navigation/Footer.astro");
	const rail = readText("src/components/common/FloatingRail.astro");
	const contact = readText("src/pages/contact.astro");
	const helper = readText("src/components/common/public-enterprise.ts");

	for (const source of [footer, rail, contact, helper]) {
		assert.doesNotMatch(source, /site-config\/(?:brand|social-accounts|seo)\.json/);
		assert.doesNotMatch(source, /brandConfigJson|socialConfigJson|brandConfig|socialConfig/);
	}

	assert.match(
		base,
		/resolvePublicSiteProfile\(\s*settingsResult\.data,\s*\{\s*brand: buildPublicBrandWithCmsSettings\(/,
	);
	assert.match(base, /resolvePublicContactLinks\(publicProfile\.contact\)/);
	assert.match(base, /listPublicSocialAccounts\(publicProfile\.social\)/);
	assert.match(base, /composePublicDocumentTitle\(/);
	assert.match(base, /publicProfile\.seo\.titleSeparator/);
	assert.match(base, /<EmDashHead page=\{pageCtx\} \/>/);
	assert.match(base, /profile=\{publicProfile\}/);
	assert.match(base, /contact=\{publicContactLinks\}/);
	assert.match(base, /socialAccounts=\{publicSocialAccounts\}/);

	assert.match(footer, /resolvePublicContactLinks\(profile\.contact\)/);
	assert.match(footer, /resolveEnterpriseFooterLegal\(profile, siteTitle, year\)/);
	assert.match(footer, /listPublicSocialAccounts\(profile\.social\)/);
	assert.match(footer, /configuredContact\.phone\.href/);
	assert.match(footer, /configuredContact\.email\.href/);
	assert.match(footer, /hasConfiguredContact \?/);
	assert.match(footer, /PREVIEW_FIXTURE_ENABLED \?/);
	assert.match(footer, /contact\.channelsNotConfigured/);

	assert.match(rail, /contact: PublicContactLinks/);
	assert.match(rail, /socialAccounts: readonly PublicSocialAccount\[\]/);
	assert.match(rail, /contact\.phone\?\.href/);
	assert.match(rail, /contact\.phone\?\.value/);
	assert.match(rail, /contact\.serviceHours/);
	assert.match(rail, /PREVIEW_FIXTURE_ENABLED/);
	assert.match(rail, /phoneHref && displayPhone/);
	assert.match(rail, /const configuredWechat =[\s\S]*?account\.platform === "wechat"/);
	assert.match(
		rail,
		/const showWechatItem = PREVIEW_FIXTURE_ENABLED \|\| Boolean\(wechatHref\) \|\| Boolean\(wechatQrSrc\)/,
	);
	assert.match(rail, /PREVIEW_FIXTURE_ENABLED \|\| wechatQrSrc \? \(/);
	assert.match(rail, /wechatHref && \(/);
	assert.match(rail, /href=\{wechatHref\}\s+target="_blank"\s+rel="noopener noreferrer"/);

	assert.match(contact, /PREVIEW_FIXTURE_ENABLED\s*\? resolvePublicSiteProfile\(\{\}\)\s*:\s*\(await loadPublicSiteProfileWithCacheHint\(undefined,\s*\{\s*cmsSettings\s*\}\)\)\.data/);
	assert.match(contact, /resolvePublicContactLinks\(profile\.contact\)/);
	assert.match(contact, /contact\.channelsNotConfigured/);
	assert.match(contact, /publicContact\.phone\?\.href/);
	assert.match(contact, /publicContact\.email\?\.href/);

	for (const source of [base, footer, rail, contact]) {
		assert.doesNotMatch(
			source,
			/(?:JSON\.stringify|serializeJsonLd)\(\s*(?:publicProfile|publicContactLinks|configuredContact|verifiedAccounts|profile)\b/,
		);
		assert.doesNotMatch(source, /data-(?:profile|settings|contact-values|social-accounts)=/);
		const scripts = inlineScripts(source);
		assert.doesNotMatch(
			scripts,
			/\b(?:publicProfile|publicContactLinks|configuredContact|verifiedAccounts)\b|profile\.(?:contact|social|legal)/,
		);
	}
});
