import {
	describeTranslationFallback,
	getLocaleDefinition,
	isLocale,
} from "../lib/emdash/locales.ts";
import { DEFAULT_LOCALE, type Locale } from "../lib/emdash/types.ts";
import {
	UI_DICTIONARIES,
	UI_REVIEW_STATUS,
	type UiDictionaries,
	type UiKey,
} from "./dictionaries.ts";

export type UiParams = Readonly<Record<string, string | number>>;

export interface UiResolution {
	readonly key: UiKey;
	readonly text: string;
	readonly requestedLocale: Locale;
	readonly renderedLocale: Locale;
	readonly isFallback: boolean;
	readonly translated: boolean;
	readonly missing: boolean;
	readonly reviewStatus: "source" | "draft";
}

function interpolate(template: string, params: UiParams): string {
	return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) =>
		Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match,
	);
}

export function normalizeUiLocale(value: unknown): Locale {
	return typeof value === "string" && isLocale(value) ? value : DEFAULT_LOCALE;
}

export function resolveUiString(
	localeInput: unknown,
	key: UiKey,
	params: UiParams = {},
	dictionaries: UiDictionaries = UI_DICTIONARIES,
): UiResolution {
	const requestedLocale = normalizeUiLocale(localeInput);
	const requestedDictionary = dictionaries[requestedLocale];
	const defaultDictionary = dictionaries[DEFAULT_LOCALE];
	const requestedText = requestedDictionary?.[key];
	const defaultText = defaultDictionary?.[key];

	if (typeof requestedText === "string") {
		return {
			key,
			text: interpolate(requestedText, params),
			requestedLocale,
			renderedLocale: requestedLocale,
			isFallback: false,
			translated: true,
			missing: false,
			reviewStatus: UI_REVIEW_STATUS[requestedLocale],
		};
	}

	if (typeof defaultText === "string") {
		return {
			key,
			text: interpolate(defaultText, params),
			requestedLocale,
			renderedLocale: DEFAULT_LOCALE,
			isFallback: requestedLocale !== DEFAULT_LOCALE,
			translated: false,
			missing: true,
			reviewStatus: UI_REVIEW_STATUS[requestedLocale],
		};
	}

	return {
		key,
		text: key,
		requestedLocale,
		renderedLocale: requestedLocale,
		isFallback: false,
		translated: false,
		missing: true,
		reviewStatus: UI_REVIEW_STATUS[requestedLocale],
	};
}

export function createTranslator(
	localeInput: unknown,
	dictionaries: UiDictionaries = UI_DICTIONARIES,
) {
	const locale = normalizeUiLocale(localeInput);
	return {
		locale,
		t(key: UiKey, params: UiParams = {}): string {
			return resolveUiString(locale, key, params, dictionaries).text;
		},
		resolve(key: UiKey, params: UiParams = {}): UiResolution {
			return resolveUiString(locale, key, params, dictionaries);
		},
	};
}

export function describeContentLocale(
	requestedInput: unknown,
	fallbackLocale?: string,
) {
	const requested = normalizeUiLocale(requestedInput);
	const described = describeTranslationFallback(requested, fallbackLocale);
	const definition = getLocaleDefinition(normalizeUiLocale(described.renderedLocale));
	return {
		...described,
		renderedLabel: definition.nativeLabel,
		renderedBcp47: definition.bcp47,
		renderedDir: definition.dir,
	};
}

export { UI_DICTIONARIES, UI_REVIEW_STATUS };
export type { Locale, UiDictionaries, UiKey };
