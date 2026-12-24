import {
	ATTRIBUTE_DEFINITIONS,
	getCenterSchema,
	getEnumDictionary,
	getEnumLabel,
	getFieldDefinition,
} from "./catalog.ts";
import { NEVER_RENDER_FIELDS } from "./card.ts";
import type { PublicCenterCollection } from "../../lib/content/contracts.ts";
import type { Locale } from "../../lib/emdash/types.ts";
import {
	formatLocalizedContentLabel,
	formatLocalizedNumericValue,
	localizeFieldLabel,
	localizeOptionLabel,
} from "../../i18n/content-labels.ts";

export interface PublicAttributeRow {
	readonly key: string;
	readonly label: string;
	readonly value: string;
	readonly valueType: "text" | "boolean" | "enum" | "multi-enum" | "number";
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function valueToText(value: unknown): string {
	if (typeof value === "string") return value.trim();
	if (typeof value === "number" && Number.isFinite(value)) return String(value);
	if (typeof value === "boolean") return value ? "true" : "false";
	return "";
}

/**
 * Build product/service public attributes only from attribute definitions
 * marked `public: "public"`. Internal, conditional (such as unverified
 * certifications), evidence, project, and authorization fields are excluded.
 */
export function buildAttributeRows(
	data: unknown,
	collection: PublicCenterCollection,
	locale: Locale = "zh-cn",
): readonly PublicAttributeRow[] {
	if (!isRecord(data)) return [];
	const rows: PublicAttributeRow[] = [];
	const seen = new Set<string>();
	const schema = getCenterSchema(collection);

	for (const attribute of ATTRIBUTE_DEFINITIONS) {
		if (attribute.public !== "public") continue;
		if (attribute.id === "primary-module") continue;
		const storageFields = attribute.storage?.fields?.filter(
			(field) => field.collection === collection,
		) ?? [];
		for (const storageField of storageFields) {
			const key = storageField.field;
			if (seen.has(key) || NEVER_RENDER_FIELDS.has(key)) continue;
			if (collection !== schema.collection.slug) continue;
			const raw = data[key];
			if (raw === undefined || raw === null || raw === "") continue;

			const definition = getFieldDefinition(collection, key);
			const label = formatLocalizedContentLabel(
				localizeFieldLabel(key, locale, definition?.label || attribute.label),
			);
			const fieldType = definition?.type ?? "";
			const enumId = attribute.enumDictionary || key;

			if (Array.isArray(raw)) {
				const values = raw
					.map((item) =>
						typeof item === "string"
							? formatLocalizedContentLabel(
									localizeOptionLabel(
										enumId,
										item,
										locale,
										getEnumLabel(attribute.enumDictionary, item),
									),
								)
							: valueToText(item),
					)
					.filter(Boolean);
				if (values.length === 0) continue;
				rows.push({
					key,
					label,
					value: values.join(" / "),
					valueType: "multi-enum",
				});
				seen.add(key);
				continue;
			}

			if (typeof raw === "boolean") {
				rows.push({ key, label, value: raw ? "true" : "false", valueType: "boolean" });
				seen.add(key);
				continue;
			}

			if (fieldType === "select" || attribute.enumDictionary) {
				const code = valueToText(raw);
				if (!code) continue;
				const dictionary = getEnumDictionary(attribute.enumDictionary);
				const sourceLabel = dictionary ? getEnumLabel(attribute.enumDictionary, code) : code;
				const value = formatLocalizedContentLabel(
					localizeOptionLabel(enumId, code, locale, sourceLabel),
				);
				rows.push({ key, label, value, valueType: "enum" });
				seen.add(key);
				continue;
			}

			if (fieldType === "number" || fieldType === "integer") {
				const text = valueToText(raw);
				if (!text) continue;
				rows.push({
					key,
					label,
					value: formatLocalizedNumericValue(text, attribute.unit, locale),
					valueType: "number",
				});
				seen.add(key);
				continue;
			}

			const text = valueToText(raw);
			if (text) {
				rows.push({ key, label, value: text, valueType: "text" });
				seen.add(key);
			}
		}
	}

	return rows;
}

export function publicAttributeNames(): readonly string[] {
	return ATTRIBUTE_DEFINITIONS.filter((attribute) => attribute.public === "public")
		.flatMap((attribute) => attribute.storage?.fields?.map((field) => field.field) ?? [])
		.filter((field) => !NEVER_RENDER_FIELDS.has(field));
}
