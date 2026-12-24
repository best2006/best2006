export type MediaVisibility = "public" | "private";
export type MediaDeliveryChannel = "global" | "china";

export interface MediaDeliveryInput {
	media: { id: string; src?: string; provider?: string; meta?: Record<string, unknown> };
	visibility: MediaVisibility;
	delivery: MediaDeliveryChannel;
}

export interface MediaDeliveryContext {
	/** Media was reviewed and its authorization_scope permits public display. */
	publicApproved?: boolean;
	/** Request is authenticated and authorized to read private evidence. */
	serverAuthorized?: boolean;
	/** Access audit record was written for this private read. */
	auditRecorded?: boolean;
}

/** Vendor/CDN domains live in enterprise media-delivery configuration, never in industry content. */
export interface MediaDeliveryConfig {
	globalBaseUrl?: string;
	chinaBaseUrl?: string;
}

export type MediaDeliveryDenyReason =
	| "private-evidence-requires-server-auth"
	| "public-media-not-approved"
	| "public-cdn-not-configured";

export interface MediaDeliveryDecision {
	deliverable: boolean;
	audience: "public-cdn" | "server-authorized-private" | "denied";
	channel: MediaDeliveryChannel | null;
	cacheControl: "public" | "no-store";
	usePublicCdn: boolean;
	requiresServerAuthorization: boolean;
	auditRequired: boolean;
	publicUrl: string | null;
	denyReason: MediaDeliveryDenyReason | null;
}

function joinBaseUrl(baseUrl: string, mediaId: string): string {
	return `${baseUrl.replace(/\/+$/, "")}/${encodeURIComponent(mediaId)}`;
}

/**
 * Logical MediaDelivery contract.
 *
 * - Only `visibility: "public"` media with explicit public approval and a
 *   configured public CDN domain may be delivered through the R2 Custom Domain
 *   or the China public CDN.
 * - Private evidence never uses the public CDN or `/_emdash/api/media/file`.
 *   It requires an authorized server-side read with `no-store` and an audit
 *   record; vendor domains are never taken from `media.src` in content.
 */
export function resolveMediaDelivery(
	input: MediaDeliveryInput,
	context: MediaDeliveryContext = {},
	config: MediaDeliveryConfig = {},
): MediaDeliveryDecision {
	if (!input.media.id) throw new TypeError("MediaDelivery requires a stable media id");

	if (input.visibility === "private") {
		const allowed = context.serverAuthorized === true && context.auditRecorded === true;
		return {
			deliverable: allowed,
			audience: allowed ? "server-authorized-private" : "denied",
			channel: null,
			cacheControl: "no-store",
			usePublicCdn: false,
			requiresServerAuthorization: true,
			auditRequired: true,
			publicUrl: null,
			denyReason: allowed ? null : "private-evidence-requires-server-auth",
		};
	}

	const baseUrl = input.delivery === "china" ? config.chinaBaseUrl : config.globalBaseUrl;
	if (context.publicApproved !== true) {
		return {
			deliverable: false,
			audience: "denied",
			channel: null,
			cacheControl: "no-store",
			usePublicCdn: false,
			requiresServerAuthorization: false,
			auditRequired: false,
			publicUrl: null,
			denyReason: "public-media-not-approved",
		};
	}
	if (!baseUrl) {
		return {
			deliverable: false,
			audience: "denied",
			channel: null,
			cacheControl: "no-store",
			usePublicCdn: false,
			requiresServerAuthorization: false,
			auditRequired: false,
			publicUrl: null,
			denyReason: "public-cdn-not-configured",
		};
	}

	return {
		deliverable: true,
		audience: "public-cdn",
		channel: input.delivery,
		cacheControl: "public",
		usePublicCdn: true,
		requiresServerAuthorization: false,
		auditRequired: false,
		publicUrl: joinBaseUrl(baseUrl, input.media.id),
		denyReason: null,
	};
}
