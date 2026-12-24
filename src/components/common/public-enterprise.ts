import type {
	PublicContact,
	PublicSiteProfile,
	PublicSocialAccount,
} from "../../lib/content/public-site-profile.ts";
import {
	resolveFooterLegal,
	type FooterLegalInput,
	type ResolvedFooterLegal,
} from "../navigation/footer-legal.ts";

export interface PublicContactChannel {
	readonly value: string;
	readonly href: string;
}

export interface PublicContactLinks {
	readonly phone: PublicContactChannel | null;
	readonly email: PublicContactChannel | null;
	readonly address: string | null;
	readonly serviceHours: string | null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+?[0-9][0-9().\-\s]{2,39}$/;

function nonEmpty(value: string | null | undefined): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed || null;
}

/**
 * Turn normalized PublicContact fields into only the anchors the templates
 * may render. Empty or malformed values produce no channel, never "#".
 */
export function resolvePublicContactLinks(contact: PublicContact): PublicContactLinks {
	const phoneValue = nonEmpty(contact.phone);
	const emailValue = nonEmpty(contact.email);
	const phoneDigits = phoneValue?.replace(/[^\d+]/g, "") ?? "";
	const phone: PublicContactChannel | null =
		phoneValue && PHONE_RE.test(phoneValue) && /\d/.test(phoneDigits)
			? { value: phoneValue, href: `tel:${phoneDigits}` }
			: null;
	const email: PublicContactChannel | null =
		emailValue && EMAIL_RE.test(emailValue)
			? { value: emailValue, href: `mailto:${emailValue}` }
			: null;
	return {
		phone,
		email,
		address: nonEmpty(contact.address),
		serviceHours: nonEmpty(contact.serviceHours),
	};
}

/**
 * Combine normalized native EmDash social links and controlled official
 * accounts. Only HTTPS URLs without credentials are renderable; duplicates
 * across the two sources are suppressed.
 */
export function listPublicSocialAccounts(
	social: PublicSiteProfile["social"],
): readonly PublicSocialAccount[] {
	const seen = new Set<string>();
	const accounts: PublicSocialAccount[] = [];
	for (const candidate of [...social.native, ...social.accounts]) {
		if (!candidate || typeof candidate.url !== "string" || typeof candidate.label !== "string") continue;
		const label = candidate.label.trim();
		if (!label) continue;
		let parsed: URL;
		try {
			parsed = new URL(candidate.url);
		} catch {
			continue;
		}
		if (parsed.protocol !== "https:" || parsed.username || parsed.password) continue;
		const url = parsed.toString();
		const platform = typeof candidate.platform === "string" ? candidate.platform.trim() : "";
		const key = `${platform}\u0000${url}`;
		if (seen.has(key)) continue;
		seen.add(key);
		accounts.push({ platform, label, url });
	}
	return accounts;
}

/**
 * Feed the normalized public profile through the existing footer-legal safety
 * and fallback rules. Filing records already require both a number and HTTPS
 * query URL in the backend profile helper.
 */
export function resolveEnterpriseFooterLegal(
	profile: Pick<PublicSiteProfile, "enterpriseName" | "copyrightNotice" | "legal">,
	siteTitle: string,
	year: number,
): ResolvedFooterLegal {
	const legal: FooterLegalInput = {
		enterpriseName: profile.enterpriseName ?? "",
		copyrightNotice: profile.copyrightNotice ?? "",
		icp: profile.legal.icp
			? { number: profile.legal.icp.number, url: profile.legal.icp.href }
			: null,
		publicSecurity: profile.legal.publicSecurity
			? { number: profile.legal.publicSecurity.number, url: profile.legal.publicSecurity.href }
			: null,
		legalNotice: profile.legal.legalNoticeHref
			? { href: profile.legal.legalNoticeHref }
			: null,
	};
	return resolveFooterLegal(legal, siteTitle, year);
}

export function hasPublicCopyrightIdentity(
	profile: Pick<PublicSiteProfile, "copyrightNotice">,
	legal: Pick<ResolvedFooterLegal, "enterpriseName">,
	siteTitle: string,
): boolean {
	return Boolean(profile.copyrightNotice || legal.enterpriseName || siteTitle.trim());
}

/**
 * Compose the document title with the normalized public title separator while
 * avoiding a duplicated site suffix.
 */
export function composePublicDocumentTitle(
	title: string,
	siteTitle: string,
	titleSeparator: string,
): string {
	const pageTitle = title.trim();
	const siteName = siteTitle.trim();
	if (!pageTitle) return siteName;
	if (!siteName || pageTitle === siteName) return pageTitle;
	const separator = titleSeparator.trim() ? titleSeparator : " | ";
	const knownSeparators = [...new Set([separator, " | ", " — "])];
	if (knownSeparators.some((candidate) => pageTitle.endsWith(`${candidate}${siteName}`))) {
		return pageTitle;
	}
	return `${pageTitle}${separator}${siteName}`;
}
