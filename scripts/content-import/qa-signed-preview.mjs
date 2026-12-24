#!/usr/bin/env node
/**
 * Reusable QA signed draft-preview e2e verifier for an isolated loopback
 * instance (opt-in dev server with PUBLIC_SIGNED_DRAFT_PREVIEW=1).
 *
 * Security:
 * - loopback URL only with an explicit, non-privileged, non-reserved port;
 *   reserved shared ports 4321/4322/43230 are hard-rejected;
 * - every HTTP request uses redirect:"manual" on the exact same origin/port;
 *   any 3xx response is blocked without following it;
 * - uses the isolated EmDash dev-bypass session and official preview-url
 *   endpoint; never reads previewSecret or .env;
 * - generated _preview tokens and session cookies stay in memory only;
 *   stdout, stderr and the optional report contain no token/query material;
 * - the optional report must be inside an explicitly supplied isolated temp
 *   evidence directory outside the formal project, 06-内容 source,
 *   .cloudflare, .emdash and env/secret files.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createEmDashAdapter } from "./adapter.mjs";
import {
	ImportUsageError,
	assertLocalIsolatedUrl,
	assertSameOriginRequestUrl,
	safeFetchSameOrigin,
} from "./http-guard.mjs";
import { COLLECTION_ORDER, IMPORT_LOCALE } from "./constants.mjs";
import { executeImport } from "./plan.mjs";
import { buildDataset } from "./source.mjs";
import { validateDataset } from "./validate.mjs";

export { assertSameOriginRequestUrl, safeFetchSameOrigin } from "./http-guard.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SOURCE = path.resolve(SCRIPT_DIR, "../../../../06-内容");
const PROJECT_ROOT = path.resolve(SCRIPT_DIR, "../..");
const FIXED_NOTICE = "演示草稿 / AI 示意内容，未经企业核验，禁止公开";
const QA_EXIT = Object.freeze({ PASS: 0, FAIL: 1, USAGE: 2, RUNTIME: 3 });
const VALUE_FLAGS = new Set(["--url", "--source", "--report", "--isolated-port", "--evidence-dir"]);
const BOOLEAN_FLAGS = new Set(["--skip-setup", "--skip-import", "--help", "-h"]);

const HELP_TEXT = `Usage:
  node scripts/content-import/qa-signed-preview.mjs --url http://127.0.0.1:<isolated-port> [--isolated-port <port>] [--source <06-内容>] [--report <file.json> --evidence-dir <isolated-temp-evidence-dir>] [--skip-setup] [--skip-import]

Rules:
  - Target must be an isolated loopback EmDash dev server started with PUBLIC_SIGNED_DRAFT_PREVIEW=1 (default build has no signed draft preview).
  - URL must be loopback (127.0.0.1/localhost/::1) with an explicit non-privileged port; reserved ports 4321, 4322 and 43230 are hard-rejected.
  - --isolated-port <port> optionally asserts the exact allowed isolated port and must match --url.
  - The script calls GET /_emdash/api/setup/dev-bypass (without content=0) unless --skip-setup, then imports the 37 drafts/54 media via the official REST importer unless --skip-import.
  - Every HTTP request uses redirect:"manual" on the exact same origin/port; any 3xx response is blocked and never followed.
  - Real _preview tokens are created only through POST /_emdash/api/content/{collection}/{id}/preview-url using the isolated dev-bypass session.
  - Tokens/cookies are kept in memory only and never printed, persisted to the report, or included in logs.
  - --report requires --evidence-dir outside the formal project and 06-内容 source; .cloudflare/.emdash/.env/.dev.vars paths are rejected.
  - Never use 4321/4322/43230 or shared .cloudflare/state; use an isolated temp copy + independent port.
  - Exit codes: 0 all checks passed; 1 verification failed; 2 usage/guard error; 3 runtime error.
`;

class QaUsageError extends Error {
	constructor(code, message) {
		super(message);
		this.name = "QaUsageError";
		this.code = code;
	}
}

export function parseQaArgs(argv) {
	const options = {
		url: null,
		source: null,
		report: null,
		evidenceDir: null,
		isolatedPort: null,
		skipSetup: false,
		skipImport: false,
		help: false,
	};
	const tokens = [...argv];
	while (tokens.length > 0) {
		const token = tokens.shift();
		const eq = token.indexOf("=");
		const name = eq >= 0 ? token.slice(0, eq) : token;
		const inline = eq >= 0 ? token.slice(eq + 1) : undefined;
		if (VALUE_FLAGS.has(name)) {
			const value = inline !== undefined ? inline : tokens.shift();
			if (value === undefined || value === "" || value.startsWith("--")) {
				throw new QaUsageError("MISSING_FLAG_VALUE", `${name} requires a value`);
			}
			const key =
				name === "--url"
					? "url"
					: name === "--source"
						? "source"
						: name === "--report"
							? "report"
							: name === "--evidence-dir"
								? "evidenceDir"
								: "isolatedPort";
			if (options[key] !== null) throw new QaUsageError("DUPLICATE_FLAG", `${name} was provided more than once`);
			options[key] = value;
			continue;
		}
		if (BOOLEAN_FLAGS.has(name)) {
			if (inline !== undefined) throw new QaUsageError("UNEXPECTED_FLAG_VALUE", `${name} does not take a value`);
			if (name === "--skip-setup") options.skipSetup = true;
			else if (name === "--skip-import") options.skipImport = true;
			else options.help = true;
			continue;
		}
		throw new QaUsageError("UNKNOWN_ARG", `Unsupported option '${token}'`);
	}
	if (options.help) return options;
	if (!options.url) throw new QaUsageError("URL_REQUIRED", "--url http://127.0.0.1:<isolated-port> is required");
	if (options.report && !options.evidenceDir) {
		throw new QaUsageError(
			"EVIDENCE_DIR_REQUIRED",
			"--report requires an explicit --evidence-dir <isolated-temp-evidence-dir> outside the formal project",
		);
	}
	return options;
}

function normalizeContainmentPath(value) {
	const resolved = path.resolve(value);
	return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function isPathInsideOrEqual(parent, child) {
	const relative = path.relative(normalizeContainmentPath(parent), normalizeContainmentPath(child));
	return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function hasForbiddenPathSegments(targetPath, kind) {
	const base = path.basename(targetPath).toLowerCase();
	const segments = targetPath.toLowerCase().split(/[\\/]+/);
	if (
		base === ".env" ||
		base === ".dev.vars" ||
		base.startsWith(".env.") ||
		base.startsWith(".dev.vars.")
	) {
		throw new QaUsageError(
			kind === "evidence" ? "EVIDENCE_DIR_FORBIDDEN" : "REPORT_PATH_FORBIDDEN",
			`${kind === "evidence" ? "Evidence directory" : "Report path"} must not target an env/secret file`,
		);
	}
	if (segments.includes(".cloudflare") || segments.includes(".emdash")) {
		throw new QaUsageError(
			kind === "evidence" ? "EVIDENCE_DIR_FORBIDDEN" : "REPORT_PATH_FORBIDDEN",
			`${kind === "evidence" ? "Evidence directory" : "Report path"} must not be inside .cloudflare/.emdash state directories`,
		);
	}
}

/**
 * Evidence directories must be isolated temp paths outside the formal project
 * and the read-only 06-内容 source tree; report files must be inside the
 * explicitly supplied evidence directory.
 */
export function resolveQaEvidencePaths(options, sourceRoot, projectRoot = PROJECT_ROOT) {
	const reportArg = options.report ?? null;
	const evidenceDirArg = options.evidenceDir ?? null;
	if (!reportArg && !evidenceDirArg) return { evidenceDir: null, reportPath: null };
	if (reportArg && !evidenceDirArg) {
		throw new QaUsageError(
			"EVIDENCE_DIR_REQUIRED",
			"--report requires an explicit --evidence-dir <isolated-temp-evidence-dir> outside the formal project",
		);
	}
	const evidenceDir = path.resolve(evidenceDirArg);
	hasForbiddenPathSegments(evidenceDir, "evidence");
	if (path.dirname(evidenceDir) === evidenceDir) {
		throw new QaUsageError("EVIDENCE_DIR_FORBIDDEN", "Evidence directory must not be a filesystem root");
	}
	if (isPathInsideOrEqual(projectRoot, evidenceDir)) {
		throw new QaUsageError("EVIDENCE_DIR_FORBIDDEN", "Evidence directory must not be inside the formal project tree");
	}
	if (isPathInsideOrEqual(sourceRoot, evidenceDir)) {
		throw new QaUsageError("EVIDENCE_DIR_FORBIDDEN", "Evidence directory must not be inside the read-only 06-内容 source tree");
	}
	if (isPathInsideOrEqual(evidenceDir, projectRoot) || isPathInsideOrEqual(evidenceDir, sourceRoot)) {
		throw new QaUsageError("EVIDENCE_DIR_FORBIDDEN", "Evidence directory must not contain the formal project or source tree");
	}
	if (fs.existsSync(evidenceDir) && !fs.statSync(evidenceDir).isDirectory()) {
		throw new QaUsageError("EVIDENCE_DIR_FORBIDDEN", "Evidence directory path exists and is not a directory");
	}
	if (!reportArg) return { evidenceDir, reportPath: null };
	const reportPath = path.resolve(reportArg);
	hasForbiddenPathSegments(reportPath, "report");
	if (fs.existsSync(reportPath) && fs.statSync(reportPath).isDirectory()) {
		throw new QaUsageError("REPORT_PATH_INVALID", "Report path must be a file path, not a directory");
	}
	if (isPathInsideOrEqual(sourceRoot, reportPath)) {
		throw new QaUsageError("REPORT_PATH_IN_SOURCE", "Report path must not be inside the read-only 06-内容 source tree");
	}
	if (isPathInsideOrEqual(projectRoot, reportPath)) {
		throw new QaUsageError("REPORT_PATH_IN_PROJECT", "Report path must not be inside the formal project tree");
	}
	if (!isPathInsideOrEqual(evidenceDir, reportPath)) {
		throw new QaUsageError(
			"REPORT_OUTSIDE_EVIDENCE_DIR",
			"Report path must be inside the explicitly supplied isolated evidence directory",
		);
	}
	return { evidenceDir, reportPath };
}

function createRedactor() {
	const secrets = [];
	return {
		add(value) {
			if (typeof value === "string" && value.length >= 4) secrets.push(value);
		},
		redact(text) {
			let result = String(text ?? "");
			result = result.replace(/([?&]_preview=)[^&\s"'<>]+/g, "$1[REDACTED]");
			result = result.replace(/(_preview["']?\s*[:=]\s*["']?)[^&"'\s,}]+/g, "$1[REDACTED]");
			for (const secret of secrets) {
				if (secret) result = result.split(secret).join("[REDACTED]");
			}
			return result;
		},
	};
}

function headerIncludes(res, name, needle) {
	return (res.headers.get(name) || "").toLowerCase().includes(needle);
}

/**
 * Tamper a real preview token by flipping a significant bit in the first
 * signature byte (base64url prefix, never the trailing padding-only bits) and
 * assert the decoded signature bytes actually differ. This avoids the former
 * ~1/16 false-failure case where changing a trailing "A" altered only unused
 * base64url padding bits and left the verified signature bytes identical.
 */
export function tamperPreviewToken(token) {
	if (typeof token !== "string") {
		throw new ImportUsageError("TOKEN_MALFORMED", "Preview token must be a string");
	}
	const dot = token.indexOf(".");
	if (dot <= 0 || dot !== token.lastIndexOf(".") || dot === token.length - 1) {
		throw new ImportUsageError("TOKEN_MALFORMED", "Preview token must have payload.signature format");
	}
	const payload = token.slice(0, dot);
	const signature = token.slice(dot + 1);
	let originalBytes;
	try {
		originalBytes = Buffer.from(signature, "base64url");
	} catch {
		throw new ImportUsageError("TOKEN_MALFORMED", "Preview token signature is not valid base64url");
	}
	if (originalBytes.length === 0) {
		throw new ImportUsageError("TOKEN_MALFORMED", "Preview token signature is empty");
	}
	const tamperedBytes = Buffer.from(originalBytes);
	// Flip the low bit of the first signature byte; this is carried by the
	// leading base64url character and is never a padding-only bit.
	tamperedBytes[0] ^= 0x01;
	const tamperedSignature = tamperedBytes.toString("base64url");
	const originalDecoded = Buffer.from(signature, "base64url");
	const tamperedDecoded = Buffer.from(tamperedSignature, "base64url");
	if (tamperedDecoded.equals(originalDecoded)) {
		throw new Error("TOKEN_TAMPER_FAILED: tampered signature decodes to identical bytes");
	}
	if (tamperedSignature === signature) {
		throw new Error("TOKEN_TAMPER_FAILED: tampered signature string is unchanged");
	}
	const tamperedToken = `${payload}.${tamperedSignature}`;
	if (tamperedToken === token) {
		throw new Error("TOKEN_TAMPER_FAILED: tampered token is unchanged");
	}
	return tamperedToken;
}

export async function runQaSignedPreview(argv, deps = {}) {
	const stdout = deps.stdout ?? ((text) => process.stdout.write(text));
	const stderr = deps.stderr ?? ((text) => process.stderr.write(text));
	const now = deps.now ?? (() => Date.now());
	const redactor = createRedactor();
	let options;
	let validatedUrl = null;
	try {
		options = parseQaArgs(argv);
		if (!options.help) {
			validatedUrl = assertLocalIsolatedUrl(options.url, {
				...(options.isolatedPort !== null ? { isolatedPort: options.isolatedPort } : {}),
			});
		}
	} catch (error) {
		if (error instanceof QaUsageError || error instanceof ImportUsageError) {
			stderr(`Error [${error.code}]: ${error.message}\n`);
			return QA_EXIT.USAGE;
		}
		throw error;
	}
	if (options.help) {
		stdout(HELP_TEXT);
		return QA_EXIT.PASS;
	}

	const sourceRoot = path.resolve(options.source ?? DEFAULT_SOURCE);
	const isolatedPort = options.isolatedPort !== null ? options.isolatedPort : undefined;
	const baseUrl = validatedUrl.origin;
	let reportPath = null;
	try {
		reportPath = resolveQaEvidencePaths(options, sourceRoot, PROJECT_ROOT).reportPath;
	} catch (error) {
		if (error instanceof QaUsageError || error instanceof ImportUsageError) {
			stderr(`Error [${error.code}]: ${error.message}\n`);
			return QA_EXIT.USAGE;
		}
		throw error;
	}

	const startedAt = new Date(now()).toISOString();
	let dataset;
	try {
		dataset = buildDataset(sourceRoot);
	} catch (error) {
		stderr(`Error [SOURCE_INVALID]: ${redactor.redact(error instanceof Error ? error.message : String(error))}\n`);
		return QA_EXIT.FAIL;
	}
	const validation = validateDataset(dataset);
	if (!validation.ok) {
		stderr(`Error [VALIDATION_FAILED]: ${validation.errors.length} validation error(s)\n`);
		return QA_EXIT.FAIL;
	}
	const expectedDraftCount = COLLECTION_ORDER.reduce(
		(sum, collection) => sum + dataset.drafts[collection].length,
		0,
	);

	let cookie = "";
	const inMemorySecrets = [];
	const authHeaders = () => ({
		cookie,
		"Content-Type": "application/json",
		"X-EmDash-Request": "1",
		Origin: baseUrl,
	});

	async function api(method, apiPath, body) {
		const res = await safeFetchSameOrigin("/_emdash/api" + apiPath, {
			baseUrl,
			isolatedPort,
			method,
			headers: authHeaders(),
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const text = await res.text();
		let json = null;
		try {
			json = JSON.parse(text);
		} catch {}
		return { status: res.status, json, text };
	}

	async function fetchAnonymous(urlOrPath) {
		const res = await safeFetchSameOrigin(urlOrPath, {
			baseUrl,
			isolatedPort,
			method: "GET",
		});
		const text = await res.text();
		return { res, text };
	}

	async function listCollection(collection) {
		const items = [];
		let cursor;
		do {
			const q = new URLSearchParams({ status: "all", locale: IMPORT_LOCALE, limit: "100" });
			if (cursor) q.set("cursor", cursor);
			const r = await api("GET", "/content/" + collection + "?" + q.toString());
			if (r.status !== 200) throw new Error(`content list failed for ${collection} (HTTP ${r.status})`);
			items.push(...(r.json?.data?.items ?? []));
			cursor = r.json?.data?.nextCursor || undefined;
		} while (cursor);
		return items;
	}

	async function listMedia() {
		const items = [];
		let cursor;
		do {
			const q = new URLSearchParams({ limit: "100" });
			if (cursor) q.set("cursor", cursor);
			const r = await api("GET", "/media?" + q.toString());
			if (r.status !== 200) throw new Error(`media list failed (HTTP ${r.status})`);
			items.push(...(r.json?.data?.items ?? []));
			cursor = r.json?.data?.nextCursor || undefined;
		} while (cursor);
		return items;
	}

	async function createPreviewUrl(collection, entryId, expiresIn = "1h") {
		const r = await api("POST", `/content/${encodeURIComponent(collection)}/${encodeURIComponent(entryId)}/preview-url`, { expiresIn });
		if (r.status !== 200 || typeof r.json?.data?.url !== "string") {
			throw new Error(`official preview-url failed for ${collection} (HTTP ${r.status})`);
		}
		const url = assertSameOriginRequestUrl(r.json.data.url, baseUrl, {
			...(isolatedPort !== undefined ? { isolatedPort } : {}),
		});
		const token = url.searchParams.get("_preview");
		if (!token) throw new Error(`official preview-url returned no signed token for ${collection}`);
		inMemorySecrets.push(token);
		redactor.add(token);
		return { url, token };
	}

	const results = {
		schemaVersion: 1,
		tool: "qa-signed-preview",
		startedAt,
		baseUrl,
		sourceRoot,
		optInRequirement: "isolated dev server started with PUBLIC_SIGNED_DRAFT_PREVIEW=1 (default build has no signed draft preview)",
		steps: {},
		importSummary: null,
		counts: { drafts: 0, anonymousDetailRoutes: 0, signedPreviewEntries: 0 },
		previewCases: [],
		misuse: {},
		anonymous: {},
		notes: {
			governanceAndEnterpriseEvidence:
				"AI/demo public_approved save guard, publish/schedule rejection (including unit coverage with human_review_approved+evidence), and synthetic enterprise_authored publish/unpublish/cache invalidation are covered by existing A1 evidence (runtime-verification.json) and tests.",
			buildSeparationEvidence:
				"Default (no env) and opt-in (PUBLIC_SIGNED_DRAFT_PREVIEW=1) builds are verified separately per A1 manual §8.1 step 9 and evidence build-default-check.json / build-opt-in-check.json.",
		},
	};

	let failed = false;
	let failureMessage = "";
	try {
		if (!options.skipSetup) {
			const setup = await safeFetchSameOrigin("/_emdash/api/setup/dev-bypass", {
				baseUrl,
				isolatedPort,
				method: "GET",
			});
			await setup.text();
			results.steps.setupStatus = setup.status;
			if (setup.status !== 200) throw new Error(`setup dev-bypass failed (HTTP ${setup.status})`);
		}

		if (!options.skipImport) {
			const adapter = createEmDashAdapter({
				baseUrl,
				...(isolatedPort !== undefined ? { isolatedPort } : {}),
			});
			const execution = await executeImport({ dataset, pilot: false, adapter, mode: "apply" });
			if (!execution.validation.ok) throw new Error("import validation failed");
			if (execution.applySummary.aborted) throw new Error(`import aborted: ${execution.applySummary.abortReason ?? "unknown"}`);
			if (execution.applySummary.errors > 0) throw new Error("import finished with runtime errors");
			const summary = execution.applySummary;
			results.importSummary = {
				applied: summary.applied,
				created: summary.created,
				updated: summary.updated,
				skipped: summary.skipped,
				conflicts: summary.conflicts,
				mediaUploaded: summary.mediaUploaded,
				mediaReused: summary.mediaReused,
				referencesUpdated: summary.referencesUpdated,
				errors: summary.errors,
			};
		}

		const auth = await safeFetchSameOrigin("/_emdash/api/auth/dev-bypass", {
			baseUrl,
			isolatedPort,
			method: "GET",
		});
		cookie = (auth.headers.get("set-cookie") || "").split(";")[0];
		if (!cookie) throw new Error("isolated dev-bypass session cookie unavailable");
		redactor.add(cookie);
		results.steps.authenticated = true;

		const itemsByKey = new Map();
		for (const collection of COLLECTION_ORDER) {
			const items = await listCollection(collection);
			for (const item of items) itemsByKey.set(`${collection}:${item.slug}`, item);
		}
		const drafts = [];
		for (const collection of COLLECTION_ORDER) {
			for (const draft of dataset.drafts[collection]) {
				const item = itemsByKey.get(`${collection}:${draft.slug}`);
				if (!item) throw new Error(`imported draft missing in CMS: ${collection}/${draft.slug}`);
				drafts.push({ collection, slug: draft.slug, title: draft.title, contentOrigin: draft.data.content_origin, originLabel: draft.data.content_origin === "demo_draft" ? "DEMO 示例草稿" : "AI 辅助草稿", id: item.id });
			}
		}
		results.counts.drafts = drafts.length;

		// Warm up the isolated dev route once so Vite's first cold compile does
		// not race response headers on the first measured preview request.
		const warmUp = await createPreviewUrl(drafts[0].collection, drafts[0].id, "1h");
		const warmRes = await fetchAnonymous(warmUp.url.toString());
		results.steps.warmUpPreviewStatus = warmRes.res.status;

		// 1) Signed preview for every draft (token kept in memory only).
		for (const draft of drafts) {
			const { url } = await createPreviewUrl(draft.collection, draft.id, "1h");
			const { res, text } = await fetchAnonymous(url.toString());
			const caseResult = {
				collection: draft.collection,
				slug: draft.slug,
				previewHttpStatus: res.status,
				noticePresent: text.includes(FIXED_NOTICE),
				signedDraftNoticeMarker: text.includes("data-signed-draft-notice"),
				originShown: text.includes(draft.contentOrigin) && text.includes(draft.originLabel),
				titlePresent: text.includes(draft.title),
				metaRobotsNoindex: text.includes('name="robots" content="noindex, nofollow"'),
				noJsonLd: !/application\/ld\+json/i.test(text),
				cacheControlPrivateNoStore:
					headerIncludes(res, "cache-control", "private") &&
					headerIncludes(res, "cache-control", "no-store"),
				xRobotsTagNoindex: headerIncludes(res, "x-robots-tag", "noindex"),
				cacheControl: res.headers.get("cache-control"),
				xRobotsTag: res.headers.get("x-robots-tag"),
			};
			const afterPath = `/${draft.collection}/${draft.slug}/`;
			const after = await fetchAnonymous(afterPath);
			caseResult.anonymousAfterPreviewStatus = after.res.status;
			caseResult.anonymousAfterPreviewHasNotice = after.text.includes(FIXED_NOTICE);
			results.previewCases.push(caseResult);
		}
		results.counts.signedPreviewEntries = results.previewCases.length;

		// 2) Anonymous visibility across all 37 drafts x zh-cn/en detail routes.
		const detailRoutes = [];
		const anonymousLeaks = [];
		for (const draft of drafts) {
			for (const prefix of ["", "/en"]) {
				const urlPath = `${prefix}/${draft.collection}/${draft.slug}/`;
				const { res, text } = await fetchAnonymous(urlPath);
				const leak = res.status === 200 || text.includes(FIXED_NOTICE) || text.includes(draft.title);
				detailRoutes.push({ collection: draft.collection, slug: draft.slug, locale: prefix === "" ? "zh-cn" : "en", status: res.status });
				if (res.status !== 404 || leak) anonymousLeaks.push({ urlPath, status: res.status, leak });
			}
		}
		results.counts.anonymousDetailRoutes = detailRoutes.length;
		results.anonymous.detailRoutes = {
			total: detailRoutes.length,
			all404: detailRoutes.every((route) => route.status === 404),
			leaks: anonymousLeaks,
			non404: detailRoutes.filter((route) => route.status !== 404),
		};

		// 3) Lists / sitemaps / search / anonymous CMS API.
		const listChecks = {};
		const listHtmlByCollection = {};
		for (const collection of COLLECTION_ORDER) {
			const { res, text } = await fetchAnonymous(`/${collection}/`);
			listHtmlByCollection[collection] = text;
			const slugs = drafts.filter((draft) => draft.collection === collection).map((draft) => draft.slug);
			const leakedSlugs = slugs.filter((slug) => text.includes(`/${collection}/${slug}`) || text.includes(`"${slug}"`));
			listChecks[collection] = { status: res.status, leakedSlugs };
		}
		const sitemapPaths = ["/sitemap.xml", "/sitemap-products.xml", "/sitemap-knowledge.xml", "/sitemap-cases.xml", "/sitemap-solutions.xml", "/sitemap-services.xml"];
		const sitemapChecks = {};
		const sitemapTexts = [];
		for (const sitemapPath of sitemapPaths) {
			const { res, text } = await fetchAnonymous(sitemapPath);
			sitemapTexts.push(text);
			const leakedSlugs = drafts
				.filter((draft) => text.includes(`/${draft.collection}/${draft.slug}`) || text.includes(`>${draft.slug}<`))
				.map((draft) => `${draft.collection}/${draft.slug}`);
			sitemapChecks[sitemapPath] = { status: res.status, leakedSlugs };
		}
		const searchApi = await fetchAnonymous("/_emdash/api/search?q=" + encodeURIComponent("铝方通"));
		const searchPage = await fetchAnonymous("/search/?q=" + encodeURIComponent("铝方通"));
		const anonymousCms = await safeFetchSameOrigin("/_emdash/api/content/products?status=all&locale=zh-cn", {
			baseUrl,
			isolatedPort,
			method: "GET",
		});
		const anonymousCmsText = await anonymousCms.text();
		results.anonymous.lists = listChecks;
		results.anonymous.sitemaps = sitemapChecks;
		results.anonymous.search = {
			emdashSearchApiStatus: searchApi.res.status,
			emdashSearchApiContainsDraft: searchApi.text.includes("铝方通与铝格栅") || searchApi.text.includes("ceiling-baffle-vs-grille"),
			searchPageStatus: searchPage.res.status,
			searchPageContainsDraft: searchPage.text.includes("铝方通与铝格栅") || searchPage.text.includes("ceiling-baffle-vs-grille"),
		};
		results.anonymous.cmsContentApiStatus = anonymousCms.status;
		results.anonymous.cmsContentApiContainsDraft = anonymousCmsText.includes("aluminum-baffle-ceiling");
		results.anonymous.invalidPreview = {};
		for (const [name, tokenValue] of [
			["invalid", "invalid"],
			["jwtLikeInvalid", "eyJhbGciOiJIUzI1NiJ9.invalid.signature"],
		]) {
			const { res, text } = await fetchAnonymous(`/products/aluminum-baffle-ceiling/?_preview=${encodeURIComponent(tokenValue)}`);
			results.anonymous.invalidPreview[name] = { status: res.status, noticePresent: text.includes(FIXED_NOTICE) };
		}

		// 4) Draft media key leak probe.
		const media = await listMedia();
		const draftOnlyMedia =
			media.find((item) => item.filename === "aluminum-baffle-ceiling-detail-02.jpg") ??
			media.find((item) => /-detail-0[12]\.jpg$/.test(item.filename ?? ""));
		const draftMediaUrl = draftOnlyMedia?.url ?? "";
		const draftMediaStorageKey = draftOnlyMedia?.storageKey ?? "";
		const sitemapAllText = sitemapTexts.join("\n");
		const productsListHtml = listHtmlByCollection.products ?? "";
		const draftDetail404 = await fetchAnonymous("/products/aluminum-baffle-ceiling/");
		results.anonymous.mediaLeak = {
			draftOnlyMediaFilename: draftOnlyMedia?.filename ?? null,
			listHtmlContainsDraftMediaUrl: draftMediaUrl ? productsListHtml.includes(draftMediaUrl) : null,
			listHtmlContainsDraftMediaKey: draftMediaStorageKey ? productsListHtml.includes(draftMediaStorageKey) : null,
			listHtmlContainsDraftMediaFilename: draftOnlyMedia ? productsListHtml.includes(draftOnlyMedia.filename) : null,
			sitemapContainsDraftMediaUrl: draftMediaUrl ? sitemapAllText.includes(draftMediaUrl) : null,
			anonymousDraftDetailStatus: draftDetail404.res.status,
			anonymousDraftDetailContainsDraftMediaUrl: draftMediaUrl ? draftDetail404.text.includes(draftMediaUrl) : null,
		};

		// 5) Misuse / negative token cases using P01/C01/P02 entries.
		const p01 = drafts.find((draft) => draft.collection === "products" && draft.slug === "aluminum-baffle-ceiling");
		const p02 = drafts.find((draft) => draft.collection === "products" && draft.slug === "aluminum-grille-system");
		const c01 = drafts.find((draft) => draft.collection === "cases" && draft.slug === "commercial-complex-facade-signage");
		if (!p01 || !p02 || !c01) throw new Error("expected pilot slugs are missing from imported drafts");
		const p01Preview = await createPreviewUrl("products", p01.id, "1h");
		const enc = (value) => encodeURIComponent(value);

		async function checkMisuse(label, urlPath, titles) {
			const { res, text } = await fetchAnonymous(urlPath);
			return {
				label,
				httpStatus: res.status,
				noticePresent: text.includes(FIXED_NOTICE),
				containsDraftTitle: titles.some((title) => text.includes(title)),
			};
		}
		const tamperedToken = tamperPreviewToken(p01Preview.token);
		results.misuse = {
			anonymousProduct: await checkMisuse("anonymous product draft", `/products/${p01.slug}/`, [p01.title]),
			anonymousCase: await checkMisuse("anonymous case draft", `/cases/${c01.slug}/`, [c01.title]),
			tokenWrongCollection: await checkMisuse(
				"product token used on case slug",
				`/cases/${c01.slug}/?_preview=${enc(p01Preview.token)}`,
				[p01.title, c01.title],
			),
			tokenWrongSlugSameCollection: await checkMisuse(
				"product P01 token used on product P02 slug",
				`/products/${p02.slug}/?_preview=${enc(p01Preview.token)}`,
				[p01.title, p02.title],
			),
			malformedToken: await checkMisuse("malformed preview token", `/products/${p01.slug}/?_preview=not-a-valid-token`, [p01.title]),
			tamperedToken: await checkMisuse("tampered preview token", `/products/${p01.slug}/?_preview=${enc(tamperedToken)}`, [p01.title]),
		};
		const shortPreview = await createPreviewUrl("products", p01.id, 1);
		await new Promise((resolve) => setTimeout(resolve, 2400));
		const expiredProbe = await fetchAnonymous(shortPreview.url.toString());
		results.misuse.expiredToken = {
			label: "expired preview token (expiresIn=1s, waited >2.4s)",
			httpStatus: expiredProbe.res.status,
			noticePresent: expiredProbe.text.includes(FIXED_NOTICE),
			containsDraftTitle: expiredProbe.text.includes(p01.title),
		};
	} catch (error) {
		failed = true;
		failureMessage = redactor.redact(error instanceof Error ? error.message : String(error));
	}

	const failures = [];
	if (failed) failures.push(failureMessage || "runtime failure");
	for (const c of results.previewCases) {
		for (const key of [
			"noticePresent",
			"signedDraftNoticeMarker",
			"originShown",
			"titlePresent",
			"metaRobotsNoindex",
			"noJsonLd",
			"cacheControlPrivateNoStore",
			"xRobotsTagNoindex",
		]) {
			if (!c[key]) failures.push(`${c.collection}/${c.slug}: ${key}`);
		}
		if (c.previewHttpStatus !== 200) failures.push(`${c.collection}/${c.slug}: previewHttpStatus=${c.previewHttpStatus}`);
		if (c.anonymousAfterPreviewStatus !== 404) failures.push(`${c.collection}/${c.slug}: anonymousAfterPreviewStatus=${c.anonymousAfterPreviewStatus}`);
		if (c.anonymousAfterPreviewHasNotice) failures.push(`${c.collection}/${c.slug}: anonymousAfterPreviewHasNotice`);
	}
	if (results.previewCases.length !== expectedDraftCount) failures.push(`previewCases=${results.previewCases.length}`);
	if (results.anonymous.detailRoutes && !results.anonymous.detailRoutes.all404) failures.push("anonymous detail routes not all 404");
	if (results.anonymous.detailRoutes && results.anonymous.detailRoutes.leaks.length > 0) failures.push("anonymous detail leaks");
	for (const [collection, check] of Object.entries(results.anonymous.lists ?? {})) {
		if (check.status !== 200) failures.push(`list ${collection}: status=${check.status}`);
		if (check.leakedSlugs.length > 0) failures.push(`list ${collection}: leaked ${check.leakedSlugs.join(",")}`);
	}
	for (const [sitemapPath, check] of Object.entries(results.anonymous.sitemaps ?? {})) {
		// The main sitemap index must always be 200. Per-collection sitemaps may
		// return 404 with an empty-collection XML comment when no entry of that
		// collection is published (all isolated drafts are still unpublished).
		if (sitemapPath === "/sitemap.xml") {
			if (check.status !== 200) failures.push(`sitemap ${sitemapPath}: status=${check.status}`);
		} else if (check.status !== 200 && check.status !== 404) {
			failures.push(`sitemap ${sitemapPath}: status=${check.status}`);
		}
		if (check.leakedSlugs.length > 0) failures.push(`sitemap ${sitemapPath}: leaked ${check.leakedSlugs.join(",")}`);
	}
	if (results.anonymous.search?.emdashSearchApiContainsDraft) failures.push("emdash search API contains draft");
	if (results.anonymous.search?.searchPageContainsDraft) failures.push("search page contains draft");
	if (results.anonymous.cmsContentApiStatus !== 401) failures.push(`anonymous CMS API status=${results.anonymous.cmsContentApiStatus}`);
	if (results.anonymous.cmsContentApiContainsDraft) failures.push("anonymous CMS API contains draft");
	for (const [name, check] of Object.entries(results.anonymous.invalidPreview ?? {})) {
		if (check.status !== 404 || check.noticePresent) failures.push(`invalid preview ${name}`);
	}
	for (const key of ["listHtmlContainsDraftMediaUrl", "listHtmlContainsDraftMediaKey", "listHtmlContainsDraftMediaFilename", "sitemapContainsDraftMediaUrl", "anonymousDraftDetailContainsDraftMediaUrl"]) {
		if (results.anonymous.mediaLeak?.[key] === true) failures.push(`media leak ${key}`);
	}
	if (results.anonymous.mediaLeak?.anonymousDraftDetailStatus !== 404) failures.push("anonymous draft detail (media probe) not 404");
	for (const [name, probe] of Object.entries(results.misuse)) {
		if (probe.httpStatus !== 404) failures.push(`misuse ${name}: status=${probe.httpStatus}`);
		if (probe.noticePresent) failures.push(`misuse ${name}: noticePresent`);
		if (probe.containsDraftTitle) failures.push(`misuse ${name}: containsDraftTitle`);
	}

	results.finishedAt = new Date(now()).toISOString();
	results.summary = {
		drafts: expectedDraftCount,
		anonymousDetailRoutes: results.counts.anonymousDetailRoutes,
		anonymousDetailAll404: results.anonymous.detailRoutes?.all404 === true,
		signedPreview200Count: results.previewCases.filter((c) => c.previewHttpStatus === 200).length,
		noticePresentCount: results.previewCases.filter((c) => c.noticePresent).length,
		originShownCount: results.previewCases.filter((c) => c.originShown).length,
		titlePresentCount: results.previewCases.filter((c) => c.titlePresent).length,
		metaRobotsNoindexCount: results.previewCases.filter((c) => c.metaRobotsNoindex).length,
		noJsonLdCount: results.previewCases.filter((c) => c.noJsonLd).length,
		cacheControlPrivateNoStoreCount: results.previewCases.filter((c) => c.cacheControlPrivateNoStore).length,
		xRobotsTagNoindexCount: results.previewCases.filter((c) => c.xRobotsTagNoindex).length,
		anonymousAfterPreview404Count: results.previewCases.filter((c) => c.anonymousAfterPreviewStatus === 404).length,
		misuseAll404: Object.keys(results.misuse).length > 0 && Object.values(results.misuse).every((probe) => probe.httpStatus === 404 && !probe.noticePresent && !probe.containsDraftTitle),
		failures,
		allPassed: failures.length === 0 && !failed,
	};

	const serialized = JSON.stringify(results, null, 2) + "\n";
	if (
		serialized.includes("_preview=") ||
		inMemorySecrets.some((secret) => secret && serialized.includes(secret)) ||
		(cookie && serialized.includes(cookie))
	) {
		stderr("Error [REPORT_REDACTION_FAILED]: refusing to write token or cookie material\n");
		return QA_EXIT.RUNTIME;
	}
	if (reportPath) {
		try {
			fs.mkdirSync(path.dirname(reportPath), { recursive: true });
			fs.writeFileSync(reportPath, serialized, "utf8");
		} catch (error) {
			stderr(`Error [REPORT_WRITE_FAILED]: ${redactor.redact(error instanceof Error ? error.message : String(error))}\n`);
			return QA_EXIT.RUNTIME;
		}
	}
	stdout(redactor.redact(JSON.stringify(results.summary, null, 2) + "\n"));
	return results.summary.allPassed ? QA_EXIT.PASS : QA_EXIT.FAIL;
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath === path.resolve(fileURLToPath(import.meta.url))) {
	runQaSignedPreview(process.argv.slice(2))
		.then((code) => {
			process.exitCode = code;
		})
		.catch((error) => {
			process.stderr.write(`Fatal error: ${error instanceof Error ? error.message : String(error)}\n`);
			process.exitCode = QA_EXIT.RUNTIME;
		});
}
