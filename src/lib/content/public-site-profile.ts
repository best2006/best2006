import {
	getSiteSettingsWithCacheHint,
	type CacheHint,
	type SeoSettings,
	type SiteSettings,
} from "emdash";

import brandConfigJson from "../../../site-config/brand.json" with { type: "json" };
import seoConfigJson from "../../../site-config/seo.json" with { type: "json" };
import socialConfigJson from "../../../site-config/social-accounts.json" with { type: "json" };
import { buildPublicBrandWithCmsSettings, type CmsSiteSettings } from "./cms-site-settings.ts";

/**
 * Whitelisted public site profile for the Commercial Theme shell.
 *
 * Native EmDash SiteSettings remain authoritative for title/tagline/url/logo/
 * favicon/SEO/social. Enterprise contact, filing and legal fields not present
 * in native SiteSettings are read from the controlled public `site-config`
 * files, sanitized here and never echoed as raw objects. No secret, API token,
 * analytics identifier or unverified enterprise fact is part of this shape.
 */
export type PublicSocialPlatform =
	| "wechat"
	| "weibo"
	| "douyin"
	| "xiaohongshu"
	| "bilibili"
	| "toutiao"
	| "linkedin"
	| "youtube"
	| "facebook"
	| "instagram"
	| "x";

export interface PublicFilingRecord {
	readonly number: string;
	readonly href: string;
}

export interface PublicSocialAccount {
	readonly platform: string;
	readonly label: string;
	readonly url: string;
}

export interface PublicContact {
	readonly phone: string | null;
	readonly email: string | null;
	readonly address: string | null;
	readonly serviceHours: string | null;
}

export interface PublicLegalInfo {
	readonly icp: PublicFilingRecord | null;
	readonly publicSecurity: PublicFilingRecord | null;
	readonly legalNoticeHref: string | null;
}

export interface PublicSeoSettings {
	readonly titleSeparator: string;
	readonly googleVerification: string | null;
	readonly bingVerification: string | null;
	readonly robotsTxt: string | null;
	readonly disallowAiTraining: boolean;
	readonly defaultOgImage: { readonly mediaId: string; readonly url: string; readonly alt?: string } | null;
}

export interface PublicSiteProfile {
	readonly title: string;
	readonly tagline: string;
	readonly siteUrl: string | null;
	readonly enterpriseName: string | null;
	readonly copyrightNotice: string | null;
	readonly logo: {
		readonly id: string;
		readonly src: string;
		readonly alt?: string;
		readonly width?: number;
		readonly height?: number;
	} | null;
	readonly faviconUrl: string | null;
	readonly contact: PublicContact;
	readonly legal: PublicLegalInfo;
	readonly social: {
		/** Official account links from site-config/social-accounts.json (https only, platform allow-list). */
		readonly accounts: readonly PublicSocialAccount[];
		/** Native EmDash SiteSettings.social links that are valid https URLs. */
		readonly native: readonly PublicSocialAccount[];
	};
	readonly seo: PublicSeoSettings;
}

export interface PublicSiteProfileLoadResult {
	readonly data: PublicSiteProfile;
	readonly cacheHint: CacheHint;
}

const CONTROL_RE = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+?[0-9][0-9().\-\s]{2,39}$/;
const SOCIAL_PLATFORMS: readonly PublicSocialPlatform[] = [
	"wechat",
	"weibo",
	"douyin",
	"xiaohongshu",
	"bilibili",
	"toutiao",
	"linkedin",
	"youtube",
	"facebook",
	"instagram",
	"x",
];
const NATIVE_SOCIAL_KEYS = ["twitter", "github", "facebook", "instagram", "linkedin", "youtube"] as const;
const SOCIAL_PLATFORM_SET = new Set<string>(SOCIAL_PLATFORMS);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanText(value: unknown, maxLength: number): string | null {
	if (typeof value !== "string") return null;
	if (CONTROL_RE.test(value)) return null;
	const trimmed = value.trim();
	if (!trimmed || trimmed.length > maxLength) return null;
	return trimmed;
}

/** Public URL for site metadata/media: http(s) only, or a same-origin absolute path. */
function publicUrl(value: unknown, maxLength = 500): string | null {
	const candidate = cleanText(value, maxLength);
	if (!candidate) return null;
	if (candidate.startsWith("/") && !candidate.startsWith("//")) return candidate;
	try {
		const parsed = new URL(candidate);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
		if (parsed.username || parsed.password) return null;
		return parsed.toString();
	} catch {
		return null;
	}
}

/** External filing / social query links must be HTTPS. */
function httpsUrl(value: unknown, maxLength = 500): string | null {
	const candidate = cleanText(value, maxLength);
	if (!candidate) return null;
	try {
		const parsed = new URL(candidate);
		if (parsed.protocol !== "https:") return null;
		if (parsed.username || parsed.password) return null;
		return parsed.toString();
	} catch {
		return null;
	}
}

/** Legal notice links are site-relative paths only. */
function safeSitePath(value: unknown): string | null {
	const candidate = cleanText(value, 300);
	if (!candidate) return null;
	if (!candidate.startsWith("/") || candidate.startsWith("//")) return null;
	if (/[\\]/.test(candidate)) return null;
	return candidate;
}

function resolveFiling(input: unknown): PublicFilingRecord | null {
	if (!isRecord(input)) return null;
	const number = cleanText(input.number, 120);
	const href = httpsUrl(input.url);
	return number && href ? { number, href } : null;
}

function safeEmail(value: unknown): string | null {
	const candidate = cleanText(value, 254);
	if (!candidate || !EMAIL_RE.test(candidate)) return null;
	return candidate;
}

function safePhone(value: unknown): string | null {
	const candidate = cleanText(value, 40);
	if (!candidate || !PHONE_RE.test(candidate)) return null;
	const digits = candidate.replace(/\D/g, "");
	return digits.length >= 6 && digits.length <= 20 ? candidate : null;
}

interface NormalizedMediaRef {
	readonly mediaId: string;
	readonly url: string;
	readonly alt?: string;
	readonly width?: number;
	readonly height?: number;
}

function mediaFromReference(value: unknown): NormalizedMediaRef | null {
	if (!isRecord(value)) return null;
	const mediaId = cleanText(value.mediaId, 120);
	const url = publicUrl(value.url);
	if (!mediaId || !url) return null;
	return {
		mediaId,
		url,
		...(typeof value.alt === "string" ? { alt: value.alt } : {}),
		...(typeof value.width === "number" && Number.isFinite(value.width) ? { width: value.width } : {}),
		...(typeof value.height === "number" && Number.isFinite(value.height) ? { height: value.height } : {}),
	};
}

function resolveSocialAccounts(socialSource: unknown): PublicSocialAccount[] {
	const config = (socialSource ?? socialConfigJson) as {
		readonly allowedPlatforms?: unknown;
		readonly accounts?: unknown;
	};
	const configured = new Set(
		Array.isArray(config.allowedPlatforms)
			? config.allowedPlatforms.filter((platform): platform is string => typeof platform === "string")
			: [],
	);
	const allowed = new Set<string>(SOCIAL_PLATFORMS.filter((platform) => configured.has(platform)));
	const seen = new Set<string>();
	const accounts: PublicSocialAccount[] = [];
	if (!Array.isArray(config.accounts)) return accounts;
	for (const entry of config.accounts) {
		if (!isRecord(entry)) continue;
		if (typeof entry.platform !== "string" || !allowed.has(entry.platform)) continue;
		const label = cleanText(entry.label, 80);
		const url = httpsUrl(entry.url);
		if (!label || !url) continue;
		const key = `${entry.platform}\u0000${url}`;
		if (seen.has(key)) continue;
		seen.add(key);
		accounts.push({ platform: entry.platform, label, url });
	}
	return accounts;
}

function resolveNativeSocial(settings: Partial<SiteSettings>): PublicSocialAccount[] {
	if (!isRecord(settings.social)) return [];
	const social = settings.social as Record<string, unknown>;
	const accounts: PublicSocialAccount[] = [];
	for (const platform of NATIVE_SOCIAL_KEYS) {
		const url = httpsUrl(social[platform]);
		if (!url) continue;
		accounts.push({
			platform: platform === "twitter" ? "x" : platform,
			label: platform === "twitter" ? "X" : platform.charAt(0).toUpperCase() + platform.slice(1),
			url,
		});
	}
	return accounts;
}

function cleanTitleSeparator(value: unknown): string | null {
	if (typeof value !== "string") return null;
	if (CONTROL_RE.test(value)) return null;
	const trimmed = value.trim();
	if (!trimmed || value.length > 16) return null;
	return value;
}

function resolveSeo(seoInput: SeoSettings | undefined, seoSource: unknown): PublicSeoSettings {
	const seo = isRecord(seoInput) ? (seoInput as Record<string, unknown>) : {};
	const defaults = (seoSource ?? seoConfigJson) as { readonly titleSeparator?: unknown };
	const titleSeparator =
		cleanTitleSeparator(seo.titleSeparator) ?? cleanTitleSeparator(defaults.titleSeparator) ?? " | ";
	const defaultOg = mediaFromReference(seo.defaultOgImage);
	return {
		titleSeparator,
		googleVerification: cleanText(seo.googleVerification, 300),
		bingVerification: cleanText(seo.bingVerification, 300),
		robotsTxt: typeof seo.robotsTxt === "string" && seo.robotsTxt.trim()
			? seo.robotsTxt.trim().slice(0, 20000)
			: null,
		disallowAiTraining: seo.disallowAiTraining === true,
		defaultOgImage: defaultOg
			? {
					mediaId: defaultOg.mediaId,
					url: defaultOg.url,
					...(defaultOg.alt !== undefined ? { alt: defaultOg.alt } : {}),
				}
			: null,
	};
}

/**
 * Pure whitelist/normalization from native EmDash SiteSettings + controlled
 * site-config public fields. Empty, blank, malformed or unsafe values resolve
 * to `null`/empty arrays; placeholder or fabricated facts are never generated.
 */
export interface PublicSiteProfileSources {
	/** Test/override hook; production defaults to site-config/brand.json. */
	readonly brand?: unknown;
	/** Test/override hook; production defaults to site-config/social-accounts.json. */
	readonly social?: unknown;
	/** Test/override hook; production defaults to site-config/seo.json. */
	readonly seo?: unknown;
}

export function resolvePublicSiteProfile(
	settingsInput: Partial<SiteSettings> | null | undefined,
	sources: PublicSiteProfileSources = {},
): PublicSiteProfile {
	const settings = isRecord(settingsInput) ? (settingsInput as Partial<SiteSettings>) : {};
	const brand = (sources.brand ?? brandConfigJson) as {
		readonly name?: unknown;
		readonly tagline?: unknown;
		readonly contact?: unknown;
		readonly legal?: unknown;
	};
	const contactInput = isRecord(brand.contact) ? brand.contact : {};
	const legalInput = isRecord(brand.legal) ? brand.legal : {};
	const logoRef = settings.logo ? mediaFromReference(settings.logo) : null;
	const faviconRef = settings.favicon ? mediaFromReference(settings.favicon) : null;
	return {
		title: cleanText(settings.title, 160) ?? cleanText(brand.name, 160) ?? "Site",
		tagline: cleanText(settings.tagline, 500) ?? cleanText(brand.tagline, 500) ?? "",
		siteUrl: publicUrl(settings.url)?.replace(/\/+$/, "") ?? null,
		enterpriseName: cleanText(legalInput.enterpriseName, 200),
		copyrightNotice: cleanText(legalInput.copyrightNotice, 300),
		logo: logoRef
			? {
					id: logoRef.mediaId,
					src: logoRef.url,
					...(logoRef.alt !== undefined ? { alt: logoRef.alt } : {}),
					...(logoRef.width !== undefined ? { width: logoRef.width } : {}),
					...(logoRef.height !== undefined ? { height: logoRef.height } : {}),
				}
			: null,
		faviconUrl: faviconRef?.url ?? null,
		contact: {
			phone: safePhone(contactInput.phone),
			email: safeEmail(contactInput.email),
			address: cleanText(contactInput.address, 300),
			serviceHours: cleanText(contactInput.serviceHours, 200),
		},
		legal: {
			icp: resolveFiling(legalInput.icp),
			publicSecurity: resolveFiling(legalInput.publicSecurity),
			legalNoticeHref: safeSitePath(
				isRecord(legalInput.legalNotice) ? legalInput.legalNotice.href : null,
			),
		},
		social: {
			accounts: resolveSocialAccounts(sources.social),
			native: resolveNativeSocial(settings),
		},
		seo: resolveSeo(settings.seo, sources.seo),
	};
}

/**
 * Load native site settings with their EmDash `emdash:settings` cache hint and
 * resolve the whitelisted public profile. Admin SiteSettings writes invalidate
 * the `emdash:settings` tag via EmDash's own route; contact/legal/social values
 * that come from site-config files are build-time inputs and require a rebuild
 * to change (never silently refreshed from a request parameter or URL).
 */
export async function loadPublicSiteProfileWithCacheHint(
	loader: typeof getSiteSettingsWithCacheHint = getSiteSettingsWithCacheHint,
	options: { readonly cmsSettings?: CmsSiteSettings | null } = {},
): Promise<PublicSiteProfileLoadResult> {
	const result = await loader();
	const brand = options.cmsSettings
		? buildPublicBrandWithCmsSettings(brandConfigJson, options.cmsSettings)
		: brandConfigJson;
	return {
		data: resolvePublicSiteProfile(result.data, { brand }),
		cacheHint: result.cacheHint,
	};
}

export const PUBLIC_SITE_PROFILE_SOCIAL_PLATFORMS = SOCIAL_PLATFORMS;
export const PUBLIC_SITE_PROFILE_SOCIAL_PLATFORM_SET = SOCIAL_PLATFORM_SET;
