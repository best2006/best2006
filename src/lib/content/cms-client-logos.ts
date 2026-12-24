import { getEmDashCollection } from "emdash";
import type { CacheHint } from "../emdash/types.ts";

export interface CmsClientLogo {
	readonly id: string;
	readonly slug: string;
	readonly name: string;
	readonly src: string;
	readonly alt: string;
}

export interface CmsClientLogos {
	readonly items: readonly CmsClientLogo[];
	readonly cacheHint: CacheHint;
	readonly error?: Error;
}

function asRecord(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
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

function parseLogo(value: unknown, fallbackAlt: string): { src: string; alt: string } | null {
	if (typeof value === "string") {
		const src = safeMediaUrl(value);
		return src ? { src, alt: fallbackAlt } : null;
	}
	const record = asRecord(value);
	const src = safeMediaUrl(record.src ?? record.url);
	if (!src) return null;
	return { src, alt: text(record.alt) || fallbackAlt };
}

/**
 * Load the admin-managed homepage client logo wall.
 * Missing collections return an empty result so the page never breaks before setup.
 */
export async function loadCmsClientLogos(): Promise<CmsClientLogos> {
	try {
		const result = await getEmDashCollection("client_logos", {
			status: "published",
			limit: 22,
			locale: "zh-cn",
			orderBy: { sort_order: "asc" },
		});
		const items = result.entries.flatMap((entry) => {
			const data = asRecord(entry.data);
			const name = text(data.title) || entry.id;
			const logo = parseLogo(data.logo, name);
			if (!logo) return [];
			return [{
				id: entry.id,
				slug: entry.id,
				name,
				src: logo.src,
				alt: logo.alt,
			} satisfies CmsClientLogo];
		});
		return {
			items,
			cacheHint: result.cacheHint,
			...(result.error ? { error: result.error } : {}),
		};
	} catch (error) {
		return {
			items: [],
			cacheHint: { tags: [] },
			error: error instanceof Error ? error : new Error(String(error)),
		};
	}
}
