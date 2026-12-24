import { getEmDashCollection } from "emdash";
import type { CacheHint } from "../emdash/types.ts";
import type { CmsThemeOverrides } from "../../theme/preferences.ts";
import {
	isDensityKey,
	isMaterialKey,
	isModeKey,
	isMotionKey,
	isShapeKey,
	isSkinKey,
} from "../../theme/tokens.ts";

export interface CmsSiteSettings {
	readonly theme: CmsThemeOverrides;
	readonly contact: {
		readonly phone: string | null;
		readonly email: string | null;
		readonly address: string | null;
		readonly serviceHours: string | null;
		readonly northAmericaWhatsapp: string | null;
		readonly middleEastWhatsapp: string | null;
		readonly telegramUrl: string | null;
		readonly overseasEmail: string | null;
	};
	readonly legal: {
		readonly enterpriseName: string;
		readonly copyrightNotice: string;
		readonly icpNumber: string;
		readonly icpUrl: string;
		readonly publicSecurityNumber: string;
		readonly publicSecurityUrl: string;
		readonly legalNoticeHref: string;
	};
	readonly floating: {
		readonly wechatUrl: string | null;
		readonly wechatQr: { readonly src: string; readonly alt: string } | null;
	};
}

export interface CmsSiteSettingsLoadResult {
	readonly settings: CmsSiteSettings | null;
	readonly cacheHint: CacheHint;
	readonly error?: Error;
}

function asRecord(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function text(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

function textOrNull(value: unknown): string | null {
	const valueText = text(value);
	return valueText.length > 0 ? valueText : null;
}

function stringList(value: unknown): string[] | undefined {
	if (Array.isArray(value)) {
		return value.filter((item): item is string => typeof item === "string");
	}
	if (typeof value === "string" && value.trim().startsWith("[")) {
		try {
			const parsed: unknown = JSON.parse(value);
			if (Array.isArray(parsed)) {
				return parsed.filter((item): item is string => typeof item === "string");
			}
		} catch {
			// A malformed JSON value is ignored, not treated as settings.
		}
	}
	return undefined;
}

function httpsUrl(value: unknown): string | null {
	const candidate = text(value);
	if (!candidate) return null;
	try {
		const parsed = new URL(candidate);
		if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
		return parsed.toString();
	} catch {
		return null;
	}
}

function imageFromValue(value: unknown): { src: string; alt: string } | null {
	let parsed: unknown = value;
	if (typeof value === "string" && value.trim().startsWith("{")) {
		try {
			parsed = JSON.parse(value);
		} catch {
			return null;
		}
	}
	const record = asRecord(parsed);
	const src = text(record.src);
	if (!src) return null;
	if (!src.startsWith("/") || src.startsWith("//")) {
		if (!httpsUrl(src)) return null;
	}
	return { src, alt: text(record.alt) || "企业微信二维码" };
}

function normalizeSettings(data: Record<string, unknown>): CmsSiteSettings {
	const theme: CmsThemeOverrides = {
		...(isSkinKey(data.theme_skin) ? { skin: data.theme_skin } : {}),
		...(isMaterialKey(data.theme_material) ? { material: data.theme_material } : {}),
		...(isModeKey(data.theme_mode) ? { mode: data.theme_mode } : {}),
		...(isShapeKey(data.theme_shape) ? { shape: data.theme_shape } : {}),
		...(isDensityKey(data.theme_density) ? { density: data.theme_density } : {}),
		...(isMotionKey(data.theme_motion) ? { motion: data.theme_motion } : {}),
		...(stringList(data.theme_visitor_controls)
			? { visitorControls: stringList(data.theme_visitor_controls) }
			: {}),
	};
	return {
		theme,
		contact: {
			phone: textOrNull(data.contact_phone),
			email: textOrNull(data.contact_email),
			address: textOrNull(data.contact_address),
			serviceHours: textOrNull(data.contact_service_hours),
			northAmericaWhatsapp: textOrNull(data.contact_whatsapp),
			middleEastWhatsapp: textOrNull(data.contact_middle_east_whatsapp),
			telegramUrl: httpsUrl(data.contact_telegram_url),
			overseasEmail: textOrNull(data.contact_overseas_email),
		},
		legal: {
			enterpriseName: text(data.enterprise_name),
			copyrightNotice: text(data.copyright_notice),
			icpNumber: text(data.icp_number),
			icpUrl: text(data.icp_url),
			publicSecurityNumber: text(data.public_security_number),
			publicSecurityUrl: text(data.public_security_url),
			legalNoticeHref: text(data.legal_notice_href),
		},
		floating: {
			wechatUrl: httpsUrl(data.floating_wechat_url),
			wechatQr: imageFromValue(data.floating_wechat_qr),
		},
	};
}

/**
 * Read the global CMS settings record. The supplemental site-admin seed creates
 * the collection; if it has not been applied yet the site keeps using the
 * build-time theme/brand configuration.
 */
export async function loadCmsSiteSettings(): Promise<CmsSiteSettingsLoadResult> {
	try {
		const result = await getEmDashCollection("site_settings", {
			status: "published",
			limit: 1,
			locale: "zh-cn",
		});
		const entry = result.entries[0];
		if (!entry) {
			return { settings: null, cacheHint: result.cacheHint, ...(result.error ? { error: result.error } : {}) };
		}
		return {
			settings: normalizeSettings(asRecord(entry.data)),
			cacheHint: result.cacheHint,
		};
	} catch (error) {
		return {
			settings: null,
			cacheHint: { tags: [] },
			error: error instanceof Error ? error : new Error(String(error)),
		};
	}
}

/**
 * Merge CMS-managed public contact/legal values into the controlled brand
 * source consumed by resolvePublicSiteProfile(). Empty form fields clear the
 * corresponding public value; static placeholder contact data must not leak
 * back through when an administrator clears a field.
 */
export function buildPublicBrandWithCmsSettings(
	baseBrand: unknown,
	settings: CmsSiteSettings | null,
): unknown {
	if (!settings) return baseBrand;
	const base = asRecord(baseBrand);
	const baseLegal = asRecord(base.legal);
	const baseIcp = asRecord(baseLegal.icp);
	const basePublicSecurity = asRecord(baseLegal.publicSecurity);
	const baseLegalNotice = asRecord(baseLegal.legalNotice);
	return {
		...base,
		contact: {
			phone: settings.contact.phone,
			email: settings.contact.email,
			address: settings.contact.address,
			serviceHours: settings.contact.serviceHours,
		},
		legal: {
			...baseLegal,
			enterpriseName: settings.legal.enterpriseName,
			copyrightNotice: settings.legal.copyrightNotice,
			icp: {
				...baseIcp,
				number: settings.legal.icpNumber,
				url: settings.legal.icpUrl,
			},
			publicSecurity: {
				...basePublicSecurity,
				number: settings.legal.publicSecurityNumber,
				url: settings.legal.publicSecurityUrl,
			},
			legalNotice: {
				...baseLegalNotice,
				href: settings.legal.legalNoticeHref,
			},
		},
	};
}
