import { DEFAULT_LOCALE, LOCALES, type Locale, type TextDirection } from "./types.ts";

export interface LocaleDefinition {
	readonly code: Locale;
	readonly bcp47: string;
	readonly label: string;
	readonly nativeLabel: string;
	readonly dir: TextDirection;
	/** Empty for the default locale (`zh-cn`): default locale is served without a prefix. */
	readonly routePrefix: string;
	readonly fallbackChain: readonly Locale[];
}

/**
 * Locale input mirroring `industry-packs/advertising/dictionaries/locales.json`.
 * Astro i18n configuration itself is owned by the generic theme/frontend task.
 */
export const LOCALE_DEFINITIONS: readonly LocaleDefinition[] = [
	{
		code: "zh-cn",
		bcp47: "zh-CN",
		label: "简体中文",
		nativeLabel: "简体中文",
		dir: "ltr",
		routePrefix: "",
		fallbackChain: [],
	},
	{
		code: "en",
		bcp47: "en",
		label: "English",
		nativeLabel: "English",
		dir: "ltr",
		routePrefix: "/en",
		fallbackChain: ["zh-cn"],
	},
	{
		code: "es",
		bcp47: "es",
		label: "Español",
		nativeLabel: "Español",
		dir: "ltr",
		routePrefix: "/es",
		fallbackChain: ["en", "zh-cn"],
	},
	{
		code: "ru",
		bcp47: "ru",
		label: "Русский",
		nativeLabel: "Русский",
		dir: "ltr",
		routePrefix: "/ru",
		fallbackChain: ["en", "zh-cn"],
	},
	{
		code: "ar",
		bcp47: "ar",
		label: "العربية",
		nativeLabel: "العربية",
		dir: "rtl",
		routePrefix: "/ar",
		fallbackChain: ["en", "zh-cn"],
	},
] as const;

export function isLocale(value: string): value is Locale {
	return (LOCALES as readonly string[]).includes(value);
}

export function getLocaleDefinition(code: Locale): LocaleDefinition {
	const definition = LOCALE_DEFINITIONS.find((item) => item.code === code);
	if (!definition) throw new RangeError(`Unsupported locale: ${code}`);
	return definition;
}

export function isRtlLocale(code: Locale): boolean {
	return getLocaleDefinition(code).dir === "rtl";
}

/** Parse a locale from a pathname, defaulting to `zh-cn` when no non-default prefix is present. */
export function localeFromPathname(pathname: string): { locale: Locale; prefixLength: number } {
	const normalized = pathname.startsWith("/") ? pathname : `/${pathname}`;
	for (const definition of LOCALE_DEFINITIONS) {
		if (definition.routePrefix === "") continue;
		if (normalized === definition.routePrefix || normalized.startsWith(`${definition.routePrefix}/`)) {
			return { locale: definition.code, prefixLength: definition.routePrefix.length };
		}
	}
	return { locale: DEFAULT_LOCALE, prefixLength: 0 };
}

/** Build a path for a locale. The default locale never receives a prefix. */
export function localizedPath(code: Locale, path: string): string {
	const definition = getLocaleDefinition(code);
	const suffix = path.startsWith("/") ? path : `/${path}`;
	if (definition.routePrefix === "") return suffix;
	return suffix === "/" ? definition.routePrefix : `${definition.routePrefix}${suffix}`;
}

/**
 * Missing translations are never reported as translated. A fallback may be
 * rendered only with the actual language annotated by the caller.
 */
export function describeTranslationFallback(requested: Locale, fallbackLocale: string | undefined): {
	requested: Locale;
	renderedLocale: string;
	isFallback: boolean;
	translated: boolean;
} {
	if (!fallbackLocale || fallbackLocale === requested) {
		return { requested, renderedLocale: requested, isFallback: false, translated: true };
	}
	return { requested, renderedLocale: fallbackLocale, isFallback: true, translated: false };
}
