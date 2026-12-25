export interface CardTaxonomyTerm {
	readonly name: string;
	readonly slug: string;
	readonly label: string;
	readonly parentId?: string;
}

/**
 * Put the primary category chain first, then up to two shared tags. This
 * keeps card labels stable regardless of the database's taxonomy query order.
 */
export function prioritizeCardTaxonomyTerms<T extends CardTaxonomyTerm>(
	terms: readonly T[],
	primaryCategoryTaxonomy: string | null,
): T[] {
	const categories = terms
		.filter((term) => term.name === primaryCategoryTaxonomy)
		.sort((a, b) => Number(Boolean(a.parentId)) - Number(Boolean(b.parentId)))
		.slice(0, 2);
	const sharedTags = terms.filter((term) => term.name === "tag").slice(0, 2);
	return [...categories, ...sharedTags];
}
