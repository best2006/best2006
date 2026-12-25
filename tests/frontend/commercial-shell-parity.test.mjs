import assert from "node:assert/strict";
import test from "node:test";
import { readText } from "./helpers.mjs";

test("4322 Commercial shell keeps public entries in theme-owned components with PC and H5 modes", () => {
	const base = readText("src/layouts/Base.astro");
	assert.match(base, /<Header/);
	assert.match(base, /<Footer/);
	assert.match(base, /<MobileTabbar/);
	assert.match(base, /<FloatingRail/);
	assert.doesNotMatch(base, /attachNavigationChildren/);
	assert.doesNotMatch(base, /loadCommercialTaxonomyTerms/);
	assert.match(base, /data-shape=\{themeConfig\.defaults\.shape\}/);
	assert.match(base, /data-density=\{themeConfig\.defaults\.density\}/);
	assert.match(base, /data-motion=\{themeConfig\.defaults\.motion\}/);

	const header = readText("src/components/navigation/Header.astro");
	for (const pattern of [
		/data-header-popover/,
		/header-popover--appearance/,
		/header-popover--mode/,
		/header-popover--language/,
		/data-mobile-nav/,
		/data-mobile-nav-open/,
		/data-mobile-nav-close/,
		/role="dialog"/,
		/aria-modal="true"/,
		/setDrawerState/,
		/backgroundNodes/,
		/variant="desktop-theme"/,
		/variant="desktop-mode"/,
		/variant="menu"/,
		/variant="mobile"/,
		/variant="chips"/,
	]) {
		assert.match(header, pattern);
	}
	assert.match(header, /commercial-header__nav-row/);
	assert.match(header, /commercial-header__nav-inner/);
	const desktopNavRow = header.slice(header.indexOf("commercial-header__nav-row"), header.indexOf("</header>"));
	assert.match(desktopNavRow, /<nav class="desktop-nav"/);
	assert.match(desktopNavRow, /class="button desktop-nav-cta"/);
	assert.ok(header.indexOf('<form class="header-search"') < header.indexOf("commercial-header__nav-row"));
	assert.ok(header.indexOf('class="header-utilities') < header.indexOf("commercial-header__nav-row"));
	const desktopNavigation = header.slice(
		header.indexOf('<nav class="desktop-nav"'),
		header.indexOf("</nav>", header.indexOf('<nav class="desktop-nav"')),
	);
	assert.doesNotMatch(desktopNavigation, /<details|<summary|item\.children|desktop-nav__dropdown/);
	const drawerNavigation = header.slice(
		header.indexOf('<nav class="mobile-drawer__nav"'),
		header.indexOf("</nav>", header.indexOf('<nav class="mobile-drawer__nav"')),
	);
	assert.doesNotMatch(drawerNavigation, /<details|<summary|item\.children|mobile-nav-group/);
	assert.doesNotMatch(header, /desktopNavOrder|sortNavItems/);
	assert.match(header, /const desktopNavItems = navigation\.primary/);
	assert.match(header, /const drawerItems = navigation\.primary/);
	assert.match(header, /drawerItems\.map/);

	const tabbar = readText("src/components/navigation/MobileTabbar.astro");
	assert.match(tabbar, /data-mobile-nav-open/);
	for (const tab of ["products", "cases", "services", "knowledge"]) {
		assert.match(tabbar, new RegExp(`\\b${tab}\\b`));
	}
	assert.match(tabbar, /isNavigationSectionHref/);

	const footer = readText("src/components/navigation/Footer.astro");
	assert.match(footer, /footer\.contact/);
	assert.match(footer, /verifiedAccounts/);
	assert.match(footer, /navigation\.footer/);
	assert.match(footer, /siteNavItems\.map/);
	assert.match(footer, /footerProductItems\.map/);
	assert.match(footer, /legalGroup\.label/);
	assert.match(footer, /siteTagline/);
	assert.match(footer, /configuredContact\.phone\.href/);
	assert.doesNotMatch(footer, /PREVIEW_FIXTURE_ENABLED|previewCopy/);
	assert.equal(footer.includes("footer.placeholderNote"), false);
	assert.equal(footer.includes("theme.localOnly"), false);

	const rail = readText("src/components/common/FloatingRail.astro");
	assert.equal((rail.match(/data-float-toggle\s+data-float-target=/g) ?? []).length, 3);
	assert.match(rail, /data-float-top/);
	assert.match(rail, /data-float-popup/);
	assert.match(rail, /data-float-mobile-toggle/);
	assert.match(rail, /data-float-mobile-sheet/);
	assert.match(rail, /setMobileSheet/);
	assert.match(rail, /data-share-network="copy"/);
	assert.match(rail, /floating-rail__qr/);
});

test("4322 theme controls expose all V6 skins, modes, material and experience settings", () => {
	const controls = readText("src/components/common/ThemeControls.astro");
	assert.match(controls, /SKINS\.map/);
	assert.match(controls, /MATERIALS\.map/);
	assert.match(controls, /\[\.\.\.MODES\]\.sort/);
	assert.match(controls, /orderedModes\.map/);
	assert.match(controls, /SHAPES\.map/);
	assert.match(controls, /data-theme-key="shape"/);
	assert.match(controls, /data-theme-key="density"/);
	assert.match(controls, /data-theme-key="motion"/);
	assert.doesNotMatch(controls, /data-experience-key/);
	assert.match(controls, /THEME_CONFIG/);
	assert.match(controls, /localStorage/);

	const css = readText("src/theme/commercial.css");
	for (const selector of [
		".commercial-header.precision-header",
		".header-popover__panel",
		".precision-drawer.mobile-drawer",
		".mobile-tabbar",
		".floating-rail__mobile",
		".commercial-footer__grid",
		".gallery-lightbox",
		".commercial-service-process",
		'.commercial-results--products .commercial-content-grid',
		".precision-poster",
		".precision-capabilities__grid",
	]) {
		assert.ok(css.includes(selector), `${selector} must be present`);
	}
});
