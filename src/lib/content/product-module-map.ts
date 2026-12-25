import type { ModuleId } from "./contracts.ts";

/**
 * Stable link between a top-level product category and its business module.
 *
 * The product editor may keep the visible module field for filtering and
 * module visibility, but publishing validates it against this mapping. New
 * top-level categories need an explicit entry here; the code does not guess
 * from a label or a slug suffix.
 */
export const PRODUCT_CATEGORY_MODULE_MAP = {
	storefront_signage: "storefront",
	letters: "letters",
	lightbox: "lightbox",
	wayfinding: "wayfinding",
	outdoor_facility: "facility",
	printing_display: "printing",
	landscape_installation: "landscape",
	metal_component: "metal",
	display_led: "display",
	site_pack: "site-pack",
	accessories: "general",
} as const satisfies Readonly<Record<string, ModuleId | "general">>;

export interface ProductCategoryTerm {
	readonly id: string;
	readonly slug: string;
	readonly label?: string;
	readonly parentId?: string | null;
	readonly translationGroup?: string | null;
}

export interface ProductCategoryModuleIssue {
	readonly ruleId: "products.category_module";
	readonly message: string;
}

export function productModuleForCategoryRoot(rootSlug: string): ModuleId | "general" | null {
	return Object.hasOwn(PRODUCT_CATEGORY_MODULE_MAP, rootSlug)
		? PRODUCT_CATEGORY_MODULE_MAP[rootSlug as keyof typeof PRODUCT_CATEGORY_MODULE_MAP]
		: null;
}

function findParent(
	term: ProductCategoryTerm,
	terms: readonly ProductCategoryTerm[],
): ProductCategoryTerm | null {
	if (!term.parentId) return null;
	return (
		terms.find((candidate) => candidate.id === term.parentId) ??
		terms.find((candidate) => candidate.translationGroup === term.parentId) ??
		null
	);
}

export function productCategoryRoot(term: ProductCategoryTerm, terms: readonly ProductCategoryTerm[]): ProductCategoryTerm {
	let current = term;
	const visited = new Set<string>();
	for (let depth = 0; depth < 16; depth += 1) {
		if (visited.has(current.id)) break;
		visited.add(current.id);
		const parent = findParent(current, terms);
		if (!parent) return current;
		current = parent;
	}
	return current;
}

export function productCategoryRootSlugs(
	assigned: readonly ProductCategoryTerm[],
	terms: readonly ProductCategoryTerm[],
): readonly string[] {
	const slugs = new Set<string>();
	for (const term of assigned) slugs.add(productCategoryRoot(term, terms).slug);
	return [...slugs].sort();
}

/**
 * Keep the product's searchable module field in step with its top-level
 * category. The check runs at publish/schedule time, not at draft save time,
 * so editors can arrange content and categories without disturbing a live
 * published entry.
 */
export function evaluateProductCategoryModuleConsistency(
	collection: string,
	data: unknown,
	assigned: readonly ProductCategoryTerm[],
	terms: readonly ProductCategoryTerm[],
): readonly ProductCategoryModuleIssue[] {
	if (collection !== "products") return [];
	if (assigned.length === 0) {
		return [
			{
				ruleId: "products.category_module",
				message: "请先选择产品分类（一级产品分类会决定主业务模块）。",
			},
		];
	}

	const roots = productCategoryRootSlugs(assigned, terms);
	if (roots.length !== 1) {
		return [
			{
				ruleId: "products.category_module",
				message: "一个产品只能归属一个一级产品分类；当前分类涉及多个一级分类，请调整后再发布。",
			},
		];
	}

	const rootSlug = roots[0]!;
	const expected = productModuleForCategoryRoot(rootSlug);
	if (!expected) {
		return [
			{
				ruleId: "products.category_module",
				message: `一级产品分类 "${rootSlug}" 尚未配置主业务模块映射，请先更新 taxonomy 与 module 的映射。`,
			},
		];
	}

	const dataRecord =
		typeof data === "object" && data !== null && !Array.isArray(data)
			? (data as Record<string, unknown>)
			: {};
	const actual =
		typeof dataRecord.primary_module === "string" && dataRecord.primary_module.trim()
			? dataRecord.primary_module.trim()
			: "general";
	if (actual === expected) return [];

	const rootLabel = terms.find((term) => term.slug === rootSlug)?.label ?? rootSlug;
	return [
		{
			ruleId: "products.category_module",
			message: `主业务模块应与一级产品分类一致："${rootLabel}" 对应 "${expected}"，当前为 "${actual}"。`,
		},
	];
}
