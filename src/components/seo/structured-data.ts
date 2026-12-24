export interface StructuredDataAttribute {
	readonly label: string;
	readonly value: string;
}

export interface StructuredDataInput {
	readonly type:
		| "product"
		| "case"
		| "solution"
		| "service"
		| "knowledge"
		| "collection"
		| "contact"
		| "about"
		| "privacy";
	readonly url: string;
	readonly name: string;
	readonly description?: string | null;
	readonly image?: string | null;
	readonly publishedAt?: string | null;
	readonly updatedAt?: string | null;
	readonly category?: string | null;
	readonly problem?: string | null;
	readonly authorName?: string | null;
	readonly attributes?: readonly StructuredDataAttribute[];
	readonly items?: readonly { readonly name: string; readonly url: string }[];
}

function cleanObject(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map(cleanObject).filter((item) => item !== undefined);
	}
	if (value && typeof value === "object") {
		const output: Record<string, unknown> = {};
		for (const [key, child] of Object.entries(value)) {
			const cleaned = cleanObject(child);
			if (
				cleaned !== undefined &&
				cleaned !== null &&
				cleaned !== "" &&
				!(Array.isArray(cleaned) && cleaned.length === 0)
			) {
				output[key] = cleaned;
			}
		}
		return output;
	}
	return value;
}

/**
 * Map real page types only. Never emits offers, prices, aggregateRating,
 * review, certifications, or LocalBusiness. Case pages map to CreativeWork,
 * not Product.
 */
export function buildStructuredData(input: StructuredDataInput): Record<string, unknown> | null {
	const base = {
		"@context": "https://schema.org",
		"@id": `${input.url}#${input.type}`,
		url: input.url,
		name: input.name,
		description: input.description || undefined,
		image: input.image || undefined,
	};

	if (input.type === "product") {
		return cleanObject({
			...base,
			"@type": "Product",
			category: input.category || undefined,
			additionalProperty: (input.attributes ?? []).map((attribute) => ({
				"@type": "PropertyValue",
				name: attribute.label,
				value: attribute.value,
			})),
		}) as Record<string, unknown>;
	}

	if (input.type === "case") {
		return cleanObject({
			...base,
			"@type": "CreativeWork",
			dateCreated: input.publishedAt || undefined,
			dateModified: input.updatedAt || input.publishedAt || undefined,
		}) as Record<string, unknown>;
	}

	if (input.type === "solution") {
		return cleanObject({
			...base,
			"@type": "CreativeWork",
			about: input.problem || undefined,
			dateCreated: input.publishedAt || undefined,
			dateModified: input.updatedAt || input.publishedAt || undefined,
		}) as Record<string, unknown>;
	}

	if (input.type === "service") {
		return cleanObject({
			...base,
			"@type": "Service",
			serviceType: input.category || input.name,
		}) as Record<string, unknown>;
	}

	if (input.type === "knowledge") {
		return cleanObject({
			...base,
			"@type": "Article",
			headline: input.name,
			articleSection: input.category || undefined,
			datePublished: input.publishedAt || undefined,
			dateModified: input.updatedAt || input.publishedAt || undefined,
			author: input.authorName
				? { "@type": "Person", name: input.authorName }
				: undefined,
		}) as Record<string, unknown>;
	}

	if (input.type === "collection") {
		return cleanObject({
			...base,
			"@type": "CollectionPage",
			mainEntity: {
				"@type": "ItemList",
				itemListElement: (input.items ?? []).map((item, index) => ({
					"@type": "ListItem",
					position: index + 1,
					name: item.name,
					url: item.url,
				})),
			},
		}) as Record<string, unknown>;
	}

	if (input.type === "contact") {
		return cleanObject({ ...base, "@type": "ContactPage" }) as Record<string, unknown>;
	}

	if (input.type === "about") {
		return cleanObject({ ...base, "@type": "AboutPage" }) as Record<string, unknown>;
	}

	if (input.type === "privacy") {
		return cleanObject({ ...base, "@type": "WebPage" }) as Record<string, unknown>;
	}

	return null;
}

export function buildBreadcrumbJsonLd(
	items: readonly { readonly name: string; readonly url: string }[],
): Record<string, unknown> | null {
	if (items.length === 0) return null;
	return cleanObject({
		"@context": "https://schema.org",
		"@type": "BreadcrumbList",
		itemListElement: items.map((item, index) => ({
			"@type": "ListItem",
			position: index + 1,
			name: item.name,
			item: item.url,
		})),
	}) as Record<string, unknown>;
}

export function serializeJsonLd(value: unknown): string {
	return JSON.stringify(value)
		.replace(/</g, "\\u003c")
		.replace(/\u2028/g, "\\u2028")
		.replace(/\u2029/g, "\\u2029");
}

const URL_FIELDS = new Set(["url", "@id", "item", "image", "contentUrl"]);

function absolutizeValue(value: unknown, baseUrl: string): unknown {
	if (Array.isArray(value)) return value.map((item) => absolutizeValue(item, baseUrl));
	if (!value || typeof value !== "object") return value;
	const output: Record<string, unknown> = {};
	for (const [key, child] of Object.entries(value)) {
		if (typeof child === "string" && URL_FIELDS.has(key)) {
			try {
				output[key] = new URL(child, baseUrl).href;
			} catch {
				output[key] = child;
			}
		} else {
			output[key] = absolutizeValue(child, baseUrl);
		}
	}
	return output;
}

/**
 * Convert page-relative JSON-LD URLs (`url`, `@id`, breadcrumb `item`, image)
 * to absolute URLs against the resolved public site origin before emission.
 */
export function absolutizeStructuredData<T>(value: T, siteOrigin: string): T {
	const baseUrl = `${siteOrigin.replace(/\/+$/, "")}/`;
	return absolutizeValue(value, baseUrl) as T;
}
