import {
	LOCALE_DEFINITIONS,
	getLocaleDefinition,
	isLocale,
	localeFromPathname,
	localizedPath,
	type LocaleDefinition,
} from "../lib/emdash/locales.ts";
import { DEFAULT_LOCALE, type Locale } from "../lib/emdash/types.ts";
import type { UiKey } from "./dictionaries.ts";

export interface RequestLocaleContext {
	/** Original browser-facing pathname; survives Astro i18n fallback rewrites. */
	readonly originPathname?: string | null;
	readonly currentLocale?: string | null;
	readonly url?: { readonly pathname: string } | URL;
}

export interface LanguageLink {
	readonly code: Locale;
	readonly bcp47: string;
	readonly nativeLabel: string;
	readonly dir: "ltr" | "rtl";
	readonly href: string;
	readonly current: boolean;
}

export function resolveRequestLocale(context: RequestLocaleContext): Locale {
	if (typeof context.originPathname === "string" && context.originPathname.startsWith("/")) {
		return localeFromPathname(context.originPathname).locale;
	}
	if (typeof context.currentLocale === "string" && isLocale(context.currentLocale)) {
		return context.currentLocale;
	}
	return context.url ? localeFromPathname(context.url.pathname).locale : DEFAULT_LOCALE;
}

export function stripLocalePrefix(pathname: string): string {
	const normalized = pathname.startsWith("/") ? pathname : `/${pathname}`;
	for (const definition of LOCALE_DEFINITIONS) {
		if (!definition.routePrefix) continue;
		if (normalized === definition.routePrefix) return "/";
		if (normalized.startsWith(`${definition.routePrefix}/`)) {
			return normalized.slice(definition.routePrefix.length) || "/";
		}
	}
	return normalized;
}

export function localizedRoute(locale: Locale, path: string): string {
	return localizedPath(locale, path);
}

export function localizedCurrentRoute(locale: Locale, pathname: string): string {
	return localizedPath(locale, stripLocalePrefix(pathname));
}

export function isExternalHref(href: string): boolean {
	return /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href);
}

export function normalizeNavigationHref(locale: Locale, href: string): string {
	if (!href || isExternalHref(href) || href.startsWith("#")) return href;
	return localizedPath(locale, stripLocalePrefix(href));
}

export function buildLanguageLinks(
	pathname: string,
	requestedLocale: Locale,
	targets?: Partial<Record<Locale, string>>,
): readonly LanguageLink[] {
	const logicalPath = stripLocalePrefix(pathname);
	return LOCALE_DEFINITIONS.map((definition: LocaleDefinition) => ({
		code: definition.code,
		bcp47: definition.bcp47,
		nativeLabel: definition.nativeLabel,
		dir: definition.dir,
		href: localizedPath(definition.code, targets?.[definition.code] ?? logicalPath),
		current: definition.code === requestedLocale,
	}));
}

export function getLocaleLabelKey(locale: Locale): string {
	return getLocaleDefinition(locale).nativeLabel;
}

export type NavigationLabelKey = Extract<UiKey, `nav.${string}` | `footer.${string}`>;
