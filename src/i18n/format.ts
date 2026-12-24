import { getLocaleDefinition } from "../lib/emdash/locales.ts";
import type { Locale } from "../lib/emdash/types.ts";

function toDate(value: unknown): Date | null {
	if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
	if (typeof value === "string" || typeof value === "number") {
		const parsed = new Date(value);
		return Number.isNaN(parsed.getTime()) ? null : parsed;
	}
	return null;
}

export function formatPublicDate(value: unknown, locale: Locale): string {
	const date = toDate(value);
	if (!date) return "";
	return new Intl.DateTimeFormat(getLocaleDefinition(locale).bcp47, {
		year: "numeric",
		month: "short",
		day: "numeric",
		timeZone: "UTC",
	}).format(date);
}

export function formatPublicNumber(value: number, locale: Locale): string {
	return new Intl.NumberFormat(getLocaleDefinition(locale).bcp47, {
		maximumFractionDigits: 4,
	}).format(value);
}
