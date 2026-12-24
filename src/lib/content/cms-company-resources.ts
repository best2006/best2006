import { getEmDashCollection } from "emdash";
import type { CacheHint } from "../emdash/types.ts";

export interface CmsCertificate {
	readonly id: string;
	readonly slug: string;
	readonly title: string;
	readonly kind: string;
	readonly certificateNo: string;
	readonly issuer: string;
	readonly validUntil: string;
	readonly relatedProduct: string;
	readonly scope: string;
	readonly description: string;
	readonly image: { readonly src: string; readonly alt: string } | null;
	readonly fileUrl: string | null;
}

export interface CmsEquipment {
	readonly id: string;
	readonly slug: string;
	readonly title: string;
	readonly model: string;
	readonly quantity: string;
	readonly capability: string;
	readonly description: string;
	readonly location: string;
	readonly image: { readonly src: string; readonly alt: string } | null;
	readonly fileUrl: string | null;
}

export interface CmsCompanyResources {
	readonly certificates: readonly CmsCertificate[];
	readonly equipment: readonly CmsEquipment[];
	readonly cacheHint: CacheHint;
	readonly error?: Error;
}

function asRecord(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function parseMaybeJson(value: unknown): unknown {
	if (typeof value !== "string") return value;
	const trimmed = value.trim();
	if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return value;
	try {
		return JSON.parse(trimmed);
	} catch {
		return value;
	}
}

function text(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

function safeMediaUrl(value: unknown): string | null {
	const url = text(value);
	if (!url) return null;
	if (url.startsWith("/") && !url.startsWith("//")) return url;
	try {
		const parsed = new URL(url);
		return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
	} catch {
		return null;
	}
}

function media(value: unknown, fallbackAlt: string): { src: string; alt: string } | null {
	const parsed = parseMaybeJson(value);
	if (typeof parsed === "string") {
		const src = safeMediaUrl(parsed);
		return src ? { src, alt: fallbackAlt } : null;
	}
	const record = asRecord(parsed);
	const src = safeMediaUrl(record.src ?? record.url);
	if (!src) return null;
	return { src, alt: text(record.alt) || fallbackAlt };
}

function fileUrl(value: unknown): string | null {
	const parsed = parseMaybeJson(value);
	if (typeof parsed === "string") return safeMediaUrl(parsed);
	const record = asRecord(parsed);
	return safeMediaUrl(record.src ?? record.url);
}

/**
 * Load the CMS-managed company certificate and factory equipment libraries.
 * Both collections are supplemental admin collections; a missing collection
 * simply yields an empty list so the public page keeps its minimal fallback.
 */
export async function loadCmsCompanyResources(): Promise<CmsCompanyResources> {
	try {
		const [certificateResult, equipmentResult] = await Promise.all([
			getEmDashCollection("company_certificates", {
				status: "published",
				limit: 50,
				locale: "zh-cn",
				orderBy: { sort_order: "asc" },
			}),
			getEmDashCollection("factory_equipment", {
				status: "published",
				limit: 50,
				locale: "zh-cn",
				orderBy: { sort_order: "asc" },
			}),
		]);
		const certificates = certificateResult.entries.map((entry) => {
			const data = asRecord(entry.data);
			const title = text(data.title) || entry.id;
			return {
				id: entry.id,
				slug: entry.id,
				title,
				kind: text(data.certificate_kind),
				certificateNo: text(data.certificate_no),
				issuer: text(data.issuer),
				validUntil: text(data.valid_until),
				relatedProduct: text(data.related_product),
				scope: text(data.scope),
				description: text(data.description),
				image: media(data.certificate_image, title),
				fileUrl: fileUrl(data.certificate_file),
			} satisfies CmsCertificate;
		});
		const equipment = equipmentResult.entries.map((entry) => {
			const data = asRecord(entry.data);
			const title = text(data.title) || entry.id;
			return {
				id: entry.id,
				slug: entry.id,
				title,
				model: text(data.model),
				quantity: typeof data.quantity === "number" ? String(data.quantity) : text(data.quantity),
				capability: text(data.capability),
				description: text(data.description),
				location: text(data.location),
				image: media(data.equipment_image, title),
				fileUrl: fileUrl(data.attachment),
			} satisfies CmsEquipment;
		});
		const tags = [
			...(certificateResult.cacheHint.tags ?? []),
			...(equipmentResult.cacheHint.tags ?? []),
		];
		return {
			certificates,
			equipment,
			cacheHint: { tags: [...new Set(tags)] },
			...(certificateResult.error || equipmentResult.error
				? { error: certificateResult.error ?? equipmentResult.error }
				: {}),
		};
	} catch (error) {
		return {
			certificates: [],
			equipment: [],
			cacheHint: { tags: [] },
			error: error instanceof Error ? error : new Error(String(error)),
		};
	}
}
