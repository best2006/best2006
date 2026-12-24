import {
	ImportUsageError,
	assertLocalIsolatedUrl,
	isReservedLocalPort,
	RESERVED_LOCAL_PORTS,
	assertSameOriginRequestUrl,
	safeFetchSameOrigin,
} from "./http-guard.mjs";
import { IMPORT_LOCALE } from "./constants.mjs";

export {
	ImportUsageError,
	RESERVED_LOCAL_PORTS,
	isReservedLocalPort,
	assertLocalIsolatedUrl,
	assertSameOriginRequestUrl,
	safeFetchSameOrigin,
};

function enc(value) {
	return encodeURIComponent(String(value));
}

function parseJsonSafe(text) {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

/**
 * Official EmDash REST adapter (no publish/schedule/delete/restore/seed/DB
 * methods). Every HTTP request goes through the shared `safeFetchSameOrigin`
 * guard: loopback + explicit non-reserved isolated port, same origin/port/
 * scheme, redirect:"manual", any 3xx rejected without following, and no
 * credentials/query material in error messages.
 */
export function createEmDashAdapter({ baseUrl, token, isolatedPort, allowedPorts } = {}) {
	const guardOptions = {
		...(isolatedPort !== undefined && isolatedPort !== null ? { isolatedPort } : {}),
		...(allowedPorts !== undefined ? { allowedPorts } : {}),
	};
	const url = assertLocalIsolatedUrl(baseUrl, guardOptions);
	const cleanBaseUrl = url.origin;
	let sessionCookie = null;
	let authPromise = null;

	async function ensureSession() {
		if (token || sessionCookie) return;
		if (!authPromise) {
			authPromise = (async () => {
				const response = await safeFetchSameOrigin("/_emdash/api/auth/dev-bypass", {
					baseUrl: cleanBaseUrl,
					...guardOptions,
					method: "GET",
				});
				const setCookie = response.headers.get("set-cookie");
				await response.text().catch(() => {});
				if (!response.ok) {
					throw new ImportUsageError(
						"AUTH_UNAVAILABLE",
						`Isolated dev-bypass authentication failed (HTTP ${response.status})`,
					);
				}
				const match = setCookie ? setCookie.match(/^([^;]+)/) : null;
				if (match) sessionCookie = match[1];
			})().finally(() => {
				authPromise = null;
			});
		}
		await authPromise;
	}

	function authHeaders(contentType) {
		return {
			Accept: "application/json",
			...(token ? { Authorization: `Bearer ${token}` } : {}),
			...(sessionCookie ? { cookie: sessionCookie } : {}),
			...(contentType ? { "Content-Type": contentType } : {}),
		};
	}

	function mutationHeaders(contentType) {
		return {
			...authHeaders(contentType),
			"X-EmDash-Request": "1",
			Origin: cleanBaseUrl,
		};
	}

	async function request(method, apiPath, { body, formData } = {}) {
		await ensureSession();
		const upperMethod = method.toUpperCase();
		const init = { method: upperMethod };
		if (upperMethod !== "GET" && upperMethod !== "HEAD") {
			init.headers = formData ? mutationHeaders(undefined) : mutationHeaders("application/json");
		} else {
			init.headers = authHeaders(undefined);
		}
		if (formData) init.body = formData;
		else if (body !== undefined) init.body = JSON.stringify(body);

		const response = await safeFetchSameOrigin("/_emdash/api" + apiPath, {
			baseUrl: cleanBaseUrl,
			...guardOptions,
			...init,
		});
		const text = await response.text();
		const json = parseJsonSafe(text);
		if (!response.ok) {
			const code = typeof json?.error?.code === "string" ? json.error.code : "UNKNOWN_ERROR";
			const message = typeof json?.error?.message === "string" ? json.error.message : `HTTP ${response.status}`;
			throw new ImportUsageError(code, message.slice(0, 500));
		}
		return json?.data;
	}

	async function getRawEntry(collection, id) {
		const data = await request(
			"GET",
			`/content/${enc(collection)}/${enc(id)}?locale=${enc(IMPORT_LOCALE)}`,
		);
		const item = data?.item ?? null;
		if (!item) {
			throw new ImportUsageError("NOT_FOUND", `Content item not found: ${collection}/${id}`);
		}
		const rev =
			typeof data?._rev === "string"
				? data._rev
				: typeof item._rev === "string"
					? item._rev
					: null;
		return {
			item: rev && typeof item._rev !== "string" ? { ...item, _rev: rev } : item,
			rev,
		};
	}

	return {
		baseUrl: cleanBaseUrl,

		async listCollection(collection, { locale = IMPORT_LOCALE, status = "all" } = {}) {
			const items = [];
			let cursor;
			do {
				const query = new URLSearchParams({ status, locale, limit: "100" });
				if (cursor) query.set("cursor", cursor);
				const data = await request("GET", `/content/${enc(collection)}?${query.toString()}`);
				items.push(...(data?.items ?? []));
				cursor = data?.nextCursor ?? undefined;
			} while (cursor);

			// Trashed entries are excluded from the normal list; read them from the
			// official trash endpoint so a trashed stable-key slug is a conflict,
			// never restored or overwritten.
			let trashCursor;
			do {
				const query = new URLSearchParams({ locale, limit: "100" });
				if (trashCursor) query.set("cursor", trashCursor);
				const page = await request("GET", `/content/${enc(collection)}/trash?${query.toString()}`);
				for (const item of page?.items ?? []) {
					items.push({
						...item,
						deletedAt: item?.deletedAt ?? item?.deleted_at ?? "trashed",
						trashed: true,
					});
				}
				trashCursor = page?.nextCursor ?? undefined;
			} while (trashCursor);
			return items;
		},

		async getEntry(collection, id) {
			return getRawEntry(collection, id);
		},

		async getEntryTaxonomies(collection, id, taxonomy) {
			const data = await request(
				"GET",
				`/content/${enc(collection)}/${enc(id)}/terms/${enc(taxonomy)}`,
			);
			return Array.isArray(data?.terms)
				? data.terms.map((term) => term?.slug).filter((slug) => typeof slug === "string")
				: [];
		},

		async listMedia() {
			const items = [];
			let cursor;
			do {
				const query = new URLSearchParams({ limit: "100" });
				if (cursor) query.set("cursor", cursor);
				const page = await request("GET", `/media?${query.toString()}`);
				items.push(...(page?.items ?? []));
				cursor = page?.nextCursor ?? undefined;
			} while (cursor);
			return items;
		},

		async uploadMedia(mediaRecord, bytes) {
			await ensureSession();
			const formData = new FormData();
			formData.append(
				"file",
				new Blob([new Uint8Array(bytes)], { type: mediaRecord.mimeType }),
				mediaRecord.filename,
			);
			if (mediaRecord.alt) formData.append("alt", mediaRecord.alt);
			if (mediaRecord.caption) formData.append("caption", mediaRecord.caption);
			const data = await request("POST", "/media", { formData });
			if (!data?.item) throw new ImportUsageError("MEDIA_UPLOAD_FAILED", "Media upload returned no item");
			return data.item;
		},

		async createDraft({ collection, slug, locale = IMPORT_LOCALE, data, taxonomies }) {
			const input = {
				data,
				slug,
				status: "draft",
				locale,
				...(taxonomies && Object.keys(taxonomies).length > 0 ? { taxonomies } : {}),
			};
			const response = await request("POST", `/content/${enc(collection)}`, { body: input });
			const created = response?.item;
			if (!created) throw new ImportUsageError("CREATE_FAILED", "Create draft returned no item");
			const fetched = await getRawEntry(collection, created.id ?? slug);
			return { id: fetched.item?.id ?? created.id, rev: fetched.rev };
		},

		async updateDraft({ collection, id, slug, locale = IMPORT_LOCALE, data, rev }) {
			const response = await request(
				"PUT",
				`/content/${enc(collection)}/${enc(id)}?locale=${enc(locale)}`,
				{
					body: {
						data,
						slug,
						status: "draft",
						...(rev ? { _rev: rev } : {}),
					},
				},
			);
			const item = response?.item;
			let nextRev =
				typeof response?._rev === "string"
					? response._rev
					: typeof item?._rev === "string"
						? item._rev
						: null;
			if (!nextRev) {
				const fetched = await getRawEntry(collection, id);
				nextRev = fetched.rev;
			}
			return { rev: nextRev };
		},

		async putTaxonomies({ collection, id, taxonomies, rev }) {
			const data = await request(
				"PUT",
				`/content/${enc(collection)}/${enc(id)}?locale=${enc(IMPORT_LOCALE)}`,
				{
					body: {
						taxonomies,
						...(rev ? { _rev: rev } : {}),
					},
				},
			);
			const nextRev = data?._rev ?? data?.item?._rev ?? (await getRawEntry(collection, id)).rev;
			return { rev: nextRev };
		},

		async putReferences({ collection, id, references, rev }) {
			const data = await request(
				"PUT",
				`/content/${enc(collection)}/${enc(id)}?locale=${enc(IMPORT_LOCALE)}`,
				{
					body: {
						references,
						...(rev ? { _rev: rev } : {}),
					},
				},
			);
			const nextRev = data?._rev ?? data?.item?._rev ?? (await getRawEntry(collection, id)).rev;
			return { rev: nextRev };
		},
	};
}

const WRITE_METHODS = [
	"uploadMedia",
	"createDraft",
	"updateDraft",
	"putTaxonomies",
	"putReferences",
];

/** Defensive wrapper so a dry-run can never call a write method. */
export function asReadOnlyAdapter(adapter) {
	if (!adapter) return adapter;
	const wrapped = {};
	for (const key of ["baseUrl", "listCollection", "getEntry", "getEntryTaxonomies", "listMedia"]) {
		if (key in adapter) {
			const value = adapter[key];
			wrapped[key] = typeof value === "function" ? (...args) => value.apply(adapter, args) : value;
		}
	}
	for (const method of WRITE_METHODS) {
		wrapped[method] = async () => {
			throw new Error(`DRY_RUN_WRITE_FORBIDDEN: write method '${method}' called during dry-run`);
		};
	}
	return wrapped;
}
