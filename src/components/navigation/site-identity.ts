/**
 * Resolve the first-batch public shell identity.
 *
 * Native EmDash SiteSettings are authoritative. The controlled site-config
 * brand defaults are an explicit development/preview fallback only; production
 * never turns missing settings into a placeholder enterprise name or slogan.
 */
export interface PublicSiteIdentitySettings {
	readonly title?: unknown;
	readonly tagline?: unknown;
}

export interface ResolvePublicSiteIdentityInput {
	readonly settings?: PublicSiteIdentitySettings | null;
	readonly fallbackName?: unknown;
	readonly fallbackTagline?: unknown;
	readonly allowPlaceholderFallback: boolean;
}

export interface ResolvedPublicSiteIdentity {
	readonly title: string;
	readonly tagline: string;
}

function cleanText(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

export function resolvePublicSiteIdentity(
	input: ResolvePublicSiteIdentityInput,
): ResolvedPublicSiteIdentity {
	const settingsTitle = cleanText(input.settings?.title);
	const settingsTagline = cleanText(input.settings?.tagline);
	const allowFallback = input.allowPlaceholderFallback === true;

	return {
		title: settingsTitle || (allowFallback ? cleanText(input.fallbackName) : ""),
		tagline: settingsTagline || (allowFallback ? cleanText(input.fallbackTagline) : ""),
	};
}
