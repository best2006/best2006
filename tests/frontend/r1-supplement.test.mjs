import assert from "node:assert/strict";
import test from "node:test";
import { readJson, readText } from "./helpers.mjs";
import { resolveFooterLegal } from "../../src/components/navigation/footer-legal.ts";

test("supplementary navigation is one-level direct navigation on PC and H5", () => {
	const header = readText("src/components/navigation/Header.astro");
	const desktopStart = header.indexOf('<nav class="desktop-nav"');
	const desktop = header.slice(desktopStart, header.indexOf("</nav>", desktopStart));
	const drawerStart = header.indexOf('<nav class="mobile-drawer__nav"');
	const drawer = header.slice(drawerStart, header.indexOf("</nav>", drawerStart));

	for (const navigation of [desktop, drawer]) {
		assert.doesNotMatch(navigation, /<details|<summary|item\.children|dropdown|mobile-nav-group/);
		assert.match(navigation, /href=\{item\.href\}/);
		assert.match(navigation, /\{item\.label\}/);
	}

	// Global controls remain independent popovers; this is not a navigation submenu.
	assert.match(header, /data-header-popover/);
	assert.match(header, /variant="desktop-theme"/);
	assert.match(header, /variant="desktop-mode"/);
	assert.match(header, /variant="menu"/);
});

test("footer legal information renders the verified enterprise identity and ICP filing", () => {
	const brand = readJson("site-config/brand.json");
	assert.equal(brand.legal.enterpriseName, "成都倍思特广告传媒有限公司");
	assert.equal(brand.legal.icp.number, "蜀ICP备2026042000号");
	assert.equal(brand.legal.icp.url, "https://beian.miit.gov.cn/");
	assert.equal(brand.legal.publicSecurity.number, "");
	assert.equal(brand.legal.publicSecurity.url, "");

	const empty = resolveFooterLegal(brand.legal, "Verified Site", 2026);
	assert.equal(empty.enterpriseName, "成都倍思特广告传媒有限公司");
	assert.equal(empty.copyrightNotice, "© 2026 成都倍思特广告传媒有限公司");
	assert.deepEqual(empty.icp, {
		number: "蜀ICP备2026042000号",
		href: "https://beian.miit.gov.cn/",
	});
	assert.equal(empty.publicSecurity, null);
	assert.equal(empty.legalNoticeHref, null);
});

test("configured footer filings render only verified values and safe links", () => {
	const configured = resolveFooterLegal(
		{
			enterpriseName: "Verified Enterprise",
			copyrightNotice: "",
			icp: {
				number: "ICP-EXAMPLE-VALID",
				url: "https://beian.miit.gov.cn/",
			},
			publicSecurity: {
				number: "Public-Security-Record",
				url: "https://beian.mps.gov.cn/",
			},
			legalNotice: { href: "/legal/" },
		},
		"Fallback Site",
		2026,
	);
	assert.equal(configured.enterpriseName, "Verified Enterprise");
	assert.equal(configured.copyrightNotice, "© 2026 Verified Enterprise");
	assert.deepEqual(configured.icp, {
		number: "ICP-EXAMPLE-VALID",
		href: "https://beian.miit.gov.cn/",
	});
	assert.deepEqual(configured.publicSecurity, {
		number: "Public-Security-Record",
		href: "https://beian.mps.gov.cn/",
	});
	assert.equal(configured.legalNoticeHref, "/legal/");

	const unsafe = resolveFooterLegal(
		{
			icp: { number: "Should not render", url: "javascript:alert(1)" },
			publicSecurity: { number: "Missing URL", url: "" },
			legalNotice: { href: "//external.example/" },
		},
		"Verified Site",
		2026,
	);
	assert.equal(unsafe.icp, null);
	assert.equal(unsafe.publicSecurity, null);
	assert.equal(unsafe.legalNoticeHref, null);
});

test("the supplementary source uses global semantic color tokens", () => {
	const css = readText("src/theme/commercial.css");
	const supplement = css.slice(css.indexOf("007-E-R1 supplementary design decisions"));
	assert.ok(supplement.length > 0);
	assert.match(supplement, /\.commercial-hero\s*\{[\s\S]*?background:\s*var\(--color-bg\)/);
	assert.match(supplement, /\.site-footer\s*\{[\s\S]*?background:\s*var\(--color-surface\)/);
	assert.match(supplement, /\.commercial-page-hero,\s*\.commercial-detail-header[\s\S]*?background:\s*var\(--color-bg\)/);
	assert.doesNotMatch(supplement, /#[0-9a-f]{3,8}\b/i);
});
