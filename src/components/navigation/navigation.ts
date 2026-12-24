import navigationConfigJson from "../../../site-config/navigation.json" with { type: "json" };
import type { Locale } from "../../lib/emdash/types.ts";
import type { PublicCenterCollection } from "../../lib/content/contracts.ts";
import {
	getContentCenter,
	isPublicCenterCollection,
	PUBLIC_CENTER_COLLECTIONS,
} from "../content/catalog.ts";
import type { UiKey } from "../../i18n/dictionaries.ts";
import { createTranslator } from "../../i18n/index.ts";
import {
	normalizeNavigationHref,
	stripLocalePrefix,
} from "../../i18n/routing.ts";
import {
	isCenterVisible,
	visibleCenterIds,
	resolveModuleRuntime,
	type RuntimeModuleDefinition,
} from "../../theme/module-visibility.ts";

export interface ConfigNavItem {
	readonly id: string;
	readonly labelKey: string;
	readonly href: string;
	readonly center?: string;
}

export interface ConfigFooterGroup {
	readonly id: string;
	readonly labelKey: string;
	readonly items: readonly ConfigNavItem[];
}

export interface NavigationConfig {
	readonly primary: readonly ConfigNavItem[];
	readonly utility: readonly ConfigNavItem[];
	readonly footerGroups: readonly ConfigFooterGroup[];
}

export interface EmDashMenuItemLike {
	readonly id?: string;
	readonly label: string;
	readonly url: string;
	readonly target?: string;
	readonly children?: readonly EmDashMenuItemLike[];
}

export interface EmDashMenuLike {
	readonly id?: string;
	readonly name?: string;
	readonly label?: string;
	readonly items?: readonly EmDashMenuItemLike[];
}

export const FOOTER_GROUP_IDS = ["company", "content", "products", "services", "legal"] as const;
export type FooterGroupId = (typeof FOOTER_GROUP_IDS)[number];

export interface NavLink {
	readonly id: string;
	readonly label: string;
	readonly href: string;
	readonly target: string | null;
	readonly children: readonly NavLink[];
	readonly center?: PublicCenterCollection | null;
}

export interface FooterNavGroup {
	readonly id: FooterGroupId;
	readonly label: string;
	readonly items: readonly NavLink[];
}

export interface ResolvedNavigation {
	readonly primary: readonly NavLink[];
	readonly utility: readonly NavLink[];
	readonly footer: readonly FooterNavGroup[];
}

const NAV_CONFIG = navigationConfigJson as unknown as NavigationConfig;
const SAFE_ABSOLUTE_HREF_RE = /^(?:https?:|mailto:|tel:)/i;
const SAFE_SITE_HREF_RE = /^(?:\/(?![/\\])|#)/;
const SAFE_URL_BASE = "https://emdash.invalid/";

function containsUnsafeHrefCharacter(value: string): boolean {
	for (const character of value) {
		const codePoint = character.codePointAt(0);
		if (codePoint !== undefined && (codePoint <= 0x1f || codePoint === 0x7f)) return true;
	}
	return false;
}

/**
 * Render-safe menu href filter. Mirrors EmDash's allowed schemes:
 * http(s), mailto, tel, a same-site absolute path, or a fragment.
 */
export function getSafeNavigationHref(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const href = value.trim();
	if (!href || href.includes("\\") || containsUnsafeHrefCharacter(href)) return null;
	if (SAFE_ABSOLUTE_HREF_RE.test(href)) {
		try {
			new URL(href);
			return href;
		} catch {
			return null;
		}
	}
	if (!SAFE_SITE_HREF_RE.test(href)) return null;
	try {
		return new URL(href, SAFE_URL_BASE).origin === new URL(SAFE_URL_BASE).origin ? href : null;
	} catch {
		return null;
	}
}

function safeMenuTarget(value: unknown): string | null {
	return value === "_blank" ? "_blank" : null;
}

export function centerIdForHref(href: string): PublicCenterCollection | null {
	if (!href || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href) || href.startsWith("#")) return null;
	const path = stripLocalePrefix(href.split(/[?#]/, 1)[0] || "/");
	const firstSegment = path.split("/").filter(Boolean)[0];
	if (!firstSegment) return null;
	return PUBLIC_CENTER_COLLECTIONS.find(
		(collection) => getContentCenter(collection).route === `/${firstSegment}`,
	) ?? null;
}

export function isHrefVisible(
	href: string,
	runtime: readonly RuntimeModuleDefinition[] = resolveModuleRuntime(),
): boolean {
	const path = stripLocalePrefix(href.split(/[?#]/, 1)[0] || "/");
	if (path === "/projects" || path.startsWith("/projects/")) return false;
	const centerId = centerIdForHref(href);
	if (centerId) return isCenterVisible(centerId, runtime);
	return true;
}

function localizeConfigItem(
	item: ConfigNavItem,
	locale: Locale,
	translate: ReturnType<typeof createTranslator>,
	runtime: readonly RuntimeModuleDefinition[],
): NavLink | null {
	if (item.center) {
		if (!isPublicCenterCollection(item.center) || !isCenterVisible(item.center, runtime)) {
			return null;
		}
	}
	const rawHref = getSafeNavigationHref(item.href);
	if (!rawHref || !isHrefVisible(rawHref, runtime)) return null;
	const href = normalizeNavigationHref(locale, rawHref);
	if (!getSafeNavigationHref(href)) return null;
	return {
		id: item.id,
		label: translate.t(item.labelKey as UiKey),
		href,
		target: null,
		children: [],
		center: item.center && isPublicCenterCollection(item.center) ? item.center : null,
	};
}

function mapEmDashItems(
	items: readonly EmDashMenuItemLike[] | undefined,
	locale: Locale,
	runtime: readonly RuntimeModuleDefinition[],
): readonly NavLink[] {
	if (!Array.isArray(items) || items.length === 0) return [];
	const mapped: NavLink[] = [];
	for (const item of items) {
		if (!item || typeof item.url !== "string" || typeof item.label !== "string") continue;
		const label = item.label.trim();
		if (!label) continue;
		const rawHref = getSafeNavigationHref(item.url);
		if (!rawHref || !isHrefVisible(rawHref, runtime)) continue;
		const href = normalizeNavigationHref(locale, rawHref);
		if (!getSafeNavigationHref(href)) continue;
		mapped.push({
			id: typeof item.id === "string" && item.id.trim() ? item.id.trim() : `${label}-${href}`,
			label,
			href,
			target: safeMenuTarget(item.target),
			// Primary/footer links render as direct one-level links. Nested EmDash
			// items are never turned into a public dropdown or flyout.
			children: [],
			center: centerIdForHref(rawHref),
		});
	}
	return mapped;
}

export interface ResolveNavigationInput {
	readonly locale: Locale;
	readonly runtime?: readonly RuntimeModuleDefinition[];
	readonly emdashPrimaryMenu?: readonly EmDashMenuItemLike[] | null;
	readonly footerMenus?: Partial<Readonly<Record<FooterGroupId, EmDashMenuLike | null>>>;
	/**
	 * Explicit development-only fallback to site-config/navigation.json.
	 * Production callers keep this false so missing CMS menus stay absent.
	 */
	readonly allowConfigFallback?: boolean;
}

export function resolveNavigation(input: ResolveNavigationInput): ResolvedNavigation {
	const translate = createTranslator(input.locale);
	const runtime = input.runtime ?? resolveModuleRuntime();
	const allowConfigFallback = input.allowConfigFallback === true;
	const hasPrimaryMenu =
		Array.isArray(input.emdashPrimaryMenu) && input.emdashPrimaryMenu.length > 0;
	const menuLinks = hasPrimaryMenu
		? mapEmDashItems(input.emdashPrimaryMenu ?? undefined, input.locale, runtime)
		: [];
	const configPrimary = NAV_CONFIG.primary
		.map((item) => localizeConfigItem(item, input.locale, translate, runtime))
		.filter((item): item is NavLink => item !== null);
	const utility = NAV_CONFIG.utility
		.map((item) => localizeConfigItem(item, input.locale, translate, runtime))
		.filter((item): item is NavLink => item !== null);
	const footer: FooterNavGroup[] = [];
	for (const groupId of FOOTER_GROUP_IDS) {
		const backendMenu = input.footerMenus?.[groupId];
		const backendItems = Array.isArray(backendMenu?.items) ? backendMenu.items : [];
		if (backendItems.length > 0) {
			const label = typeof backendMenu?.label === "string" ? backendMenu.label.trim() : "";
			const items = mapEmDashItems(backendItems, input.locale, runtime);
			if (label && items.length > 0) footer.push({ id: groupId, label, items });
			continue;
		}
		if (!allowConfigFallback) continue;
		const configGroup = NAV_CONFIG.footerGroups.find((group) => group.id === groupId);
		if (!configGroup) continue;
		const items = configGroup.items
			.map((item) => localizeConfigItem(item, input.locale, translate, runtime))
			.filter((item): item is NavLink => item !== null);
		const label = translate.t(configGroup.labelKey as UiKey);
		if (label && items.length > 0) footer.push({ id: groupId, label, items });
	}

	return {
		primary: hasPrimaryMenu ? menuLinks : allowConfigFallback ? configPrimary : [],
		utility,
		footer,
	};
}

const SYSTEM_TAB_DEFINITIONS = [
	{ id: "products", href: "/products/", labelKey: "nav.products", center: "products" },
	{ id: "cases", href: "/cases/", labelKey: "nav.cases", center: "cases" },
	{ id: "services", href: "/services/", labelKey: "nav.services", center: "services" },
	{ id: "knowledge", href: "/knowledge/", labelKey: "nav.knowledge", center: "knowledge" },
] as const;

/**
 * Fixed mobile system entries (products/cases/services/knowledge, plus the menu
 * opener in the tabbar component). They do not
 * depend on EmDash menu-item ULIDs and remain site functions rather than a
 * second editable primary menu. Center-backed entries still honor modules.
 */
export function resolveSystemTabs(
	locale: Locale,
	runtime: readonly RuntimeModuleDefinition[] = resolveModuleRuntime(),
): readonly NavLink[] {
	const translate = createTranslator(locale);
	const tabs: NavLink[] = [];
	for (const definition of SYSTEM_TAB_DEFINITIONS) {
		const rawHref = getSafeNavigationHref(definition.href);
		if (!rawHref || !isHrefVisible(rawHref, runtime)) continue;
		const href = normalizeNavigationHref(locale, rawHref);
		if (!getSafeNavigationHref(href)) continue;
		const center = definition.center;
		tabs.push({
			id: definition.id,
			label: translate.t(definition.labelKey as UiKey),
			href,
			target: null,
			children: [],
			center: center && isPublicCenterCollection(center) ? center : null,
		});
	}
	return tabs;
}

function normalizePathForComparison(path: string): string {
	const stripped = stripLocalePrefix(path);
	if (!stripped || stripped === "/") return "/";
	return stripped.replace(/\/+$/, "");
}

export function isCurrentNavigationHref(href: string, pathname: string): boolean {
	if (!href || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href) || href.startsWith("#")) return false;
	return normalizePathForComparison(href) === normalizePathForComparison(pathname);
}

export function isNavigationSectionHref(href: string, pathname: string): boolean {
	if (isCurrentNavigationHref(href, pathname)) return true;
	if (!href || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href) || href.startsWith("#")) return false;
	const target = normalizePathForComparison(href);
	const current = normalizePathForComparison(pathname);
	if (target === "/") return current === "/";
	return current.startsWith(`${target}/`);
}

export function hiddenCenterEntries(
	runtime: readonly RuntimeModuleDefinition[] = resolveModuleRuntime(),
): readonly string[] {
	const visible = new Set(visibleCenterIds(runtime));
	return PUBLIC_CENTER_COLLECTIONS.filter((center) => !visible.has(center));
}
