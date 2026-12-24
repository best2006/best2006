import type { TaxonomyTerm } from "emdash";

/** Depth-first traversal keeps the editorial order defined by the taxonomy. */
export function flattenTaxonomyTerms(
	terms: readonly TaxonomyTerm[],
): TaxonomyTerm[] {
	const output: TaxonomyTerm[] = [];
	const visit = (items: readonly TaxonomyTerm[]) => {
		for (const item of items) {
			output.push(item);
			if (item.children?.length) visit(item.children);
		}
	};
	visit(terms);
	return output;
}

export function findTaxonomyTermPath(
	terms: readonly TaxonomyTerm[],
	slug: string,
): TaxonomyTerm[] {
	for (const term of terms) {
		if (term.slug === slug) return [term];
		if (term.children?.length) {
			const childPath = findTaxonomyTermPath(term.children, slug);
			if (childPath.length > 0) return [term, ...childPath];
		}
	}
	return [];
}

export function taxonomyTermWithDescendants(
	terms: readonly TaxonomyTerm[],
	slug: string,
): TaxonomyTerm[] {
	const path = findTaxonomyTermPath(terms, slug);
	const active = path.at(-1);
	return active ? flattenTaxonomyTerms([active]) : [];
}
