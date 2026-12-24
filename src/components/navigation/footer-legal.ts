/**
 * Resolve public footer legal information from site-config/brand.json.
 *
 * Filing values are intentionally empty by default. A filing is rendered only
 * after both its record number and its https query link have been configured;
 * missing or unsafe values never fall back to sample data.
 */

export interface FooterLegalRecordInput {
	readonly number?: unknown;
	readonly url?: unknown;
}

export interface FooterLegalInput {
	readonly enterpriseName?: unknown;
	readonly copyrightNotice?: unknown;
	readonly icp?: FooterLegalRecordInput | null;
	readonly publicSecurity?: FooterLegalRecordInput | null;
	readonly legalNotice?: {
		readonly href?: unknown;
	} | null;
}

export interface FooterLegalRecord {
	readonly number: string;
	readonly href: string;
}

export interface ResolvedFooterLegal {
	readonly enterpriseName: string;
	readonly copyrightNotice: string;
	readonly icp: FooterLegalRecord | null;
	readonly publicSecurity: FooterLegalRecord | null;
	readonly legalNoticeHref: string | null;
}

function cleanText(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

function safeHttpsUrl(value: unknown): string | null {
	const candidate = cleanText(value);
	if (!candidate) return null;
	try {
		const url = new URL(candidate);
		return url.protocol === "https:" ? url.toString() : null;
	} catch {
		return null;
	}
}

function safeSitePath(value: unknown): string | null {
	const candidate = cleanText(value);
	if (!candidate.startsWith("/") || candidate.startsWith("//")) return null;
	if (/[\\\u0000-\u001f\u007f]/.test(candidate)) return null;
	return candidate;
}

function resolveFiling(input: FooterLegalRecordInput | null | undefined): FooterLegalRecord | null {
	const number = cleanText(input?.number);
	const href = safeHttpsUrl(input?.url);
	return number && href ? { number, href } : null;
}

export function resolveFooterLegal(
	input: FooterLegalInput | null | undefined,
	siteTitle: string,
	year: number,
): ResolvedFooterLegal {
	const fallbackEnterpriseName = cleanText(siteTitle);
	const enterpriseName = cleanText(input?.enterpriseName) || fallbackEnterpriseName;
	const explicitCopyright = cleanText(input?.copyrightNotice);
	const copyrightNotice =
		explicitCopyright ||
		(enterpriseName ? `© ${year} ${enterpriseName}` : `© ${year}`);

	return {
		enterpriseName,
		copyrightNotice,
		icp: resolveFiling(input?.icp),
		publicSecurity: resolveFiling(input?.publicSecurity),
		legalNoticeHref: safeSitePath(input?.legalNotice?.href),
	};
}
