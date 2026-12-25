import {
	getAllTermsForEntries,
	getTaxonomyTermsWithCacheHint,
	type TaxonomyTerm,
} from "emdash";
import { getPublicEntry } from "../../lib/emdash/index.ts";
import type {
	CacheHint,
	Locale,
	PublicEntryResult,
} from "../../lib/emdash/types.ts";
import { taxonomyTermWithDescendants } from "../content/taxonomy.ts";
import {
	executePublicListQuery,
	loadPublicCenterEntry,
	loadPublicRelations,
	runPublicSearch,
	type ExecutePublicListOptions,
	type LoadPublicEntryOptions,
	type LoadPublicRelationsOptions,
	type PublicEntryLoadResult,
	type PublicListResult,
	type PublicRelationsLoadResult,
	type PublicSearchResult,
	type RunPublicSearchOptions,
} from "../content/public-query.ts";

async function withTaxonomyDescendants(
	options: ExecutePublicListOptions,
): Promise<ExecutePublicListOptions> {
	if (!options.taxonomy || options.taxonomy.slugs?.length || options.taxonomy.name === "tag") {
		return options;
	}
	try {
		const termsResult = await loadCommercialTaxonomyTerms(
			options.taxonomy.name,
			{ locale: options.locale, includeCounts: false },
		);
		const terms = taxonomyTermWithDescendants(termsResult.data, options.taxonomy.slug);
		if (terms.length === 0) return options;
		return {
			...options,
			taxonomy: {
				...options.taxonomy,
				slugs: terms.map((term) => term.slug),
			},
		};
	} catch {
		return options;
	}
}

/**
 * Commercial theme content source. All data comes from the published CMS
 * public query adapters, parsers, module rules and public-approval checks.
 */
export async function runCommercialListQuery(
	options: ExecutePublicListOptions,
): Promise<PublicListResult> {
	const resolvedOptions = await withTaxonomyDescendants(options);
	return executePublicListQuery(resolvedOptions);
}

export async function loadCommercialEntry(
	options: LoadPublicEntryOptions,
): Promise<PublicEntryLoadResult> {
	return loadPublicCenterEntry(options);
}

export async function loadCommercialRelations(
	options: LoadPublicRelationsOptions,
): Promise<PublicRelationsLoadResult> {
	return loadPublicRelations(options);
}

export async function runCommercialSearch(
	options: RunPublicSearchOptions,
): Promise<PublicSearchResult> {
	return runPublicSearch(options);
}

export async function loadCommercialTaxonomyTerms(
	taxonomyName: string,
	options: { readonly locale?: Locale; readonly includeCounts?: boolean } = {},
): Promise<{ data: TaxonomyTerm[]; cacheHint: CacheHint }> {
	return getTaxonomyTermsWithCacheHint(taxonomyName, options);
}

export async function loadCommercialTermsForEntries(
	collection: string,
	entryIds: readonly string[],
	options: { readonly locale?: Locale } = {},
): Promise<Map<string, Record<string, TaxonomyTerm[]>>> {
	return getAllTermsForEntries(collection, [...entryIds], options);
}

export async function loadCommercialPageEntry(
	slug: "about" | "privacy",
	locale: Locale,
): Promise<PublicEntryResult<Record<string, unknown>>> {
	return getPublicEntry<Record<string, unknown>>("pages", slug, locale);
}
