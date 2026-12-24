/**
 * Shared URL / HTTP guards for every importer and QA verifier request.
 *
 * - Only explicitly selected non-privileged, non-reserved loopback ports are
 *   allowed (127.0.0.1 / localhost / ::1; ports 1024-65535; 4321, 4322 and
 *   43230 are hard-rejected).
 * - Every request uses redirect:"manual"; any 3xx response is rejected
 *   without following it, so tokens/cookies/payloads are never replayed to
 *   another hop, port, origin or downgraded scheme.
 */
export class ImportUsageError extends Error {
	constructor(code, message) {
		super(message);
		this.name = "ImportUsageError";
		this.code = code;
	}
}

const LOCAL_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
export const RESERVED_LOCAL_PORTS = Object.freeze([4321, 4322, 43230]);
const RESERVED_LOCAL_PORT_SET = new Set(RESERVED_LOCAL_PORTS);
const MIN_ISOLATED_PORT = 1024;

export function isReservedLocalPort(port) {
	return RESERVED_LOCAL_PORT_SET.has(Number(port));
}

function normalizePortOption(value, code, label) {
	const port = Number(value);
	if (!Number.isInteger(port) || port < MIN_ISOLATED_PORT || port > 65535) {
		throw new ImportUsageError(code, `${label} must be an integer between ${MIN_ISOLATED_PORT} and 65535`);
	}
	if (RESERVED_LOCAL_PORT_SET.has(port)) {
		throw new ImportUsageError(
			"RESERVED_PORT_FORBIDDEN",
			`Port ${port} is reserved for shared/default/QA services (${RESERVED_LOCAL_PORTS.join(", ")}) and is forbidden`,
		);
	}
	return port;
}

/**
 * Only explicitly singled-out, non-reserved loopback instances are allowed.
 * Credentials in the URL, non-loopback hosts, non-root base paths, missing or
 * implicit ports, privileged ports, and the reserved shared ports
 * 4321/4322/43230 are rejected before any request is sent. There is
 * intentionally no remote override flag.
 *
 * Callers may additionally pass `isolatedPort` (must match the URL port) or
 * `allowedPorts` (explicit allowlist) for stricter per-invocation binding.
 */
export function assertLocalIsolatedUrl(rawUrl, options = {}) {
	if (typeof rawUrl !== "string" || rawUrl.trim() === "") {
		throw new ImportUsageError("URL_REQUIRED", "An isolated local --url is required for CMS checks or --apply");
	}
	let url;
	try {
		url = new URL(rawUrl.trim());
	} catch {
		throw new ImportUsageError("INVALID_URL", "--url must be a valid http(s) URL");
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new ImportUsageError("INVALID_URL", "--url must use http or https");
	}
	if (url.username || url.password) {
		throw new ImportUsageError("URL_CREDENTIALS_FORBIDDEN", "--url must not contain embedded credentials");
	}
	const hostname = url.hostname.toLowerCase();
	if (!LOCAL_HOSTNAMES.has(hostname)) {
		throw new ImportUsageError(
			"NON_LOCAL_URL",
			"Only isolated loopback instances (127.0.0.1/localhost) are allowed; remote URLs are rejected",
		);
	}
	if (url.pathname !== "/" && url.pathname !== "") {
		throw new ImportUsageError("URL_PATH_FORBIDDEN", "--url must point to the site root without a path");
	}
	if (url.search || url.hash) {
		throw new ImportUsageError("URL_QUERY_FORBIDDEN", "--url must not contain a query string or hash");
	}
	if (!url.port) {
		throw new ImportUsageError(
			"EXPLICIT_ISOLATED_PORT_REQUIRED",
			"--url must include an explicit non-reserved isolated port (e.g. http://127.0.0.1:43212)",
		);
	}
	const port = Number(url.port);
	if (!Number.isInteger(port) || port < MIN_ISOLATED_PORT || port > 65535) {
		throw new ImportUsageError(
			"ISOLATED_PORT_INVALID",
			`Isolated port must be an integer between ${MIN_ISOLATED_PORT} and 65535`,
		);
	}
	if (RESERVED_LOCAL_PORT_SET.has(port)) {
		throw new ImportUsageError(
			"RESERVED_PORT_FORBIDDEN",
			`Port ${port} is reserved for shared/default/QA services (${RESERVED_LOCAL_PORTS.join(", ")}) and is forbidden`,
		);
	}
	if (options.isolatedPort !== undefined && options.isolatedPort !== null) {
		const expectedPort = normalizePortOption(options.isolatedPort, "ISOLATED_PORT_INVALID", "--isolated-port");
		if (expectedPort !== port) {
			throw new ImportUsageError(
				"ISOLATED_PORT_MISMATCH",
				`--url port ${port} does not match the explicit isolated port ${expectedPort}`,
			);
		}
	}
	if (options.allowedPorts !== undefined) {
		if (!Array.isArray(options.allowedPorts) || options.allowedPorts.length === 0) {
			throw new ImportUsageError("ISOLATED_PORT_INVALID", "allowedPorts must be a non-empty array");
		}
		const allowed = options.allowedPorts.map((value) => normalizePortOption(value, "ISOLATED_PORT_INVALID", "allowedPorts"));
		if (!allowed.includes(port)) {
			throw new ImportUsageError("PORT_NOT_ALLOWED", `Port ${port} is not in the explicit isolated port allowlist`);
		}
	}
	return url;
}

/**
 * Resolve a request URL against the validated isolated base and require the
 * exact same scheme, host and port with no embedded credentials.
 */
export function assertSameOriginRequestUrl(urlOrPath, baseUrl, options = {}) {
	const base = assertLocalIsolatedUrl(baseUrl, options);
	let target;
	try {
		target = urlOrPath instanceof URL ? new URL(urlOrPath.href) : new URL(String(urlOrPath), base.origin);
	} catch {
		throw new ImportUsageError("REQUEST_URL_INVALID", "Request URL is invalid");
	}
	if (target.username || target.password) {
		throw new ImportUsageError("REQUEST_CREDENTIALS_FORBIDDEN", "Request URL must not contain embedded credentials");
	}
	if (
		target.protocol !== base.protocol ||
		target.hostname.toLowerCase() !== base.hostname.toLowerCase() ||
		target.port !== base.port
	) {
		throw new ImportUsageError(
			"CROSS_ORIGIN_REQUEST_FORBIDDEN",
			"Request URL must stay on the exact same isolated origin, scheme and port",
		);
	}
	return target;
}

/**
 * Single hardened fetch wrapper for all importer/verifier requests:
 * redirect is always "manual" and any 3xx response is rejected without
 * following it, so tokens, cookies or API payloads are never replayed to
 * another hop or port. Errors never include the request URL or query string.
 */
export async function safeFetchSameOrigin(urlOrPath, options = {}) {
	const { baseUrl, isolatedPort, allowedPorts, ...init } = options;
	const target = assertSameOriginRequestUrl(urlOrPath, baseUrl, {
		...(isolatedPort !== undefined && isolatedPort !== null ? { isolatedPort } : {}),
		...(allowedPorts !== undefined ? { allowedPorts } : {}),
	});
	const response = await fetch(target, { ...init, redirect: "manual" });
	if (response.status >= 300 && response.status < 400) {
		await response.body?.cancel?.().catch(() => {});
		throw new ImportUsageError(
			"REDIRECT_BLOCKED",
			`Redirect response (HTTP ${response.status}) blocked; redirects are never followed`,
		);
	}
	return response;
}
