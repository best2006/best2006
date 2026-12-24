import type { Locale } from "../../lib/emdash/types.ts";
import type { PublicCenterCollection } from "../../lib/content/contracts.ts";
import { getEnumLabel, getFieldDefinition } from "../content/catalog.ts";
import {
	formatLocalizedContentLabel,
	localizeFieldLabel,
	localizeOptionLabel,
} from "../../i18n/content-labels.ts";

export function cleanText(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

export function recordList(value: unknown): Record<string, unknown>[] {
	if (!Array.isArray(value)) return [];
	return value.filter(
		(item): item is Record<string, unknown> =>
			typeof item === "object" && item !== null && !Array.isArray(item),
	);
}

export function textList(value: unknown): string[] {
	if (Array.isArray(value)) return value.map(cleanText).filter(Boolean);
	const text = cleanText(value);
	return text ? text.split(/\r?\n+/).map((item) => item.trim()).filter(Boolean) : [];
}

export function publicFieldLabel(
	centerId: PublicCenterCollection,
	field: string,
	locale: Locale,
): string {
	const source = getFieldDefinition(centerId, field)?.label ?? field;
	return formatLocalizedContentLabel(localizeFieldLabel(field, locale, source));
}

export function publicOptionLabel(field: string, code: string, locale: Locale): string {
	return formatLocalizedContentLabel(
		localizeOptionLabel(field, code, locale, getEnumLabel(field, code)),
	);
}
