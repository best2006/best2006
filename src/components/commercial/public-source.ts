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
import {
	PREVIEW_FIXTURE_ENABLED,
	PREVIEW_SOURCE_OVERRIDE_ENABLED,
} from "./runtime-mode.ts";
import {
	fixtureCollectionLoader,
	fixtureEntryReader,
	fixtureReferenceReader,
	fixtureSearchFunction,
	previewFixtureTaxonomyTerms,
	previewFixtureTermsForEntries,
	previewPageEntry,
	previewPageFallbackLocale,
} from "./preview-fixtures.ts";

async function withTaxonomyDescendants(
	options: ExecutePublicListOptions,
	previewEnabled: boolean,
): Promise<ExecutePublicListOptions> {
	if (!options.taxonomy || options.taxonomy.slugs?.length || options.taxonomy.name === "tag") {
		return options;
	}
	try {
		const termsResult = await loadCommercialTaxonomyTerms(
			options.taxonomy.name,
			{ locale: options.locale, includeCounts: false },
			previewEnabled,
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
 * Commercial theme content source. Real CMS remains the default. Explicitly
 * enabled sample data still flows through the existing public query adapters,
 * parsers, module rules and published/public-approved checks.
 */
export async function runCommercialListQuery(
	options: ExecutePublicListOptions,
	previewEnabled = PREVIEW_FIXTURE_ENABLED,
): Promise<PublicListResult> {
	const resolvedOptions = await withTaxonomyDescendants(options, previewEnabled);
	if (
		(PREVIEW_FIXTURE_ENABLED || PREVIEW_SOURCE_OVERRIDE_ENABLED) &&
		previewEnabled &&
		!resolvedOptions.loader
	) {
		return executePublicListQuery({ ...resolvedOptions, loader: fixtureCollectionLoader });
	}
	return executePublicListQuery(resolvedOptions);
}

export async function loadCommercialEntry(
	options: LoadPublicEntryOptions,
	previewEnabled = PREVIEW_FIXTURE_ENABLED,
): Promise<PublicEntryLoadResult> {
	if (
		(PREVIEW_FIXTURE_ENABLED || PREVIEW_SOURCE_OVERRIDE_ENABLED) &&
		previewEnabled &&
		!options.entryReader
	) {
		return loadPublicCenterEntry({ ...options, entryReader: fixtureEntryReader });
	}
	return loadPublicCenterEntry(options);
}

export async function loadCommercialRelations(
	options: LoadPublicRelationsOptions,
	previewEnabled = PREVIEW_FIXTURE_ENABLED,
): Promise<PublicRelationsLoadResult> {
	if (
		(PREVIEW_FIXTURE_ENABLED || PREVIEW_SOURCE_OVERRIDE_ENABLED) &&
		previewEnabled &&
		!options.referencesReader
	) {
		return loadPublicRelations({ ...options, referencesReader: fixtureReferenceReader });
	}
	return loadPublicRelations(options);
}

export async function runCommercialSearch(
	options: RunPublicSearchOptions,
	previewEnabled = PREVIEW_FIXTURE_ENABLED,
): Promise<PublicSearchResult> {
	if ((PREVIEW_FIXTURE_ENABLED || PREVIEW_SOURCE_OVERRIDE_ENABLED) && previewEnabled) {
		return runPublicSearch({
			...options,
			...(options.search ? {} : { search: fixtureSearchFunction }),
			...(options.entryReader ? {} : { entryReader: fixtureEntryReader }),
		});
	}
	return runPublicSearch(options);
}

export async function loadCommercialTaxonomyTerms(
	taxonomyName: string,
	options: { readonly locale?: Locale; readonly includeCounts?: boolean } = {},
	previewEnabled = PREVIEW_FIXTURE_ENABLED,
): Promise<{ data: TaxonomyTerm[]; cacheHint: CacheHint }> {
	if ((PREVIEW_FIXTURE_ENABLED || PREVIEW_SOURCE_OVERRIDE_ENABLED) && previewEnabled) {
		return {
			data: [...previewFixtureTaxonomyTerms(taxonomyName, options.locale ?? "zh-cn")],
			cacheHint: { tags: [] },
		};
	}
	return getTaxonomyTermsWithCacheHint(taxonomyName, options);
}

export async function loadCommercialTermsForEntries(
	collection: string,
	entryIds: readonly string[],
	options: { readonly locale?: Locale } = {},
	previewEnabled = PREVIEW_FIXTURE_ENABLED,
): Promise<Map<string, Record<string, TaxonomyTerm[]>>> {
	if ((PREVIEW_FIXTURE_ENABLED || PREVIEW_SOURCE_OVERRIDE_ENABLED) && previewEnabled) {
		return previewFixtureTermsForEntries(collection, entryIds, options.locale ?? "zh-cn");
	}
	return getAllTermsForEntries(collection, [...entryIds], options);
}

export async function loadCommercialPageEntry(
	slug: "about" | "privacy",
	locale: Locale,
	previewEnabled = PREVIEW_FIXTURE_ENABLED,
): Promise<PublicEntryResult<Record<string, unknown>>> {
	if ((PREVIEW_FIXTURE_ENABLED || PREVIEW_SOURCE_OVERRIDE_ENABLED) && previewEnabled) {
		const entry = previewPageEntry(slug, locale);
		const fallbackLocale = previewPageFallbackLocale(locale);
		return {
			entry,
			isPreview: false,
			...(fallbackLocale ? { fallbackLocale } : {}),
			cacheHint: { tags: [] },
		};
	}
	return getPublicEntry<Record<string, unknown>>("pages", slug, locale);
}
