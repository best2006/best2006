import { addError, isRecord } from "./common.mjs";

export const REQUIRED_RESERVED_ROUTES = Object.freeze([
	"/",
	"/posts/",
	"/posts/[slug]",
	"/category/[slug]",
	"/tag/[slug]",
	"/[slug]",
	"/search",
	"/404",
	"/sitemap.xml",
	"/robots.txt",
	"/api/inquiry",
	"/_emdash/*",
	"/_emdash/api/*",
]);

export const REQUIRED_FORBIDDEN_PATTERNS = Object.freeze([
	"/projects",
	"/projects/[slug]",
	"/projects/*",
	"/[[...slug]]",
	"/[slug]",
]);

const STATIC_SEGMENT_PATTERN = /^[a-z][a-z0-9-]*$/;
const DYNAMIC_SEGMENT_PATTERN = /^\[([a-z][a-z0-9_]*)\]$/;
const CATCH_ALL_SEGMENT_PATTERN = /^\[\[?\.\.\.[a-z][a-z0-9_]*\]\]?$/i;
const RAW_CATCH_ALL_PATTERN = /^\/\[\[?\.\.\./;
const WILDCARD_SUFFIX = "/*";

export function normalizeRoutePattern(route, options = {}) {
	const allowWildcard = options.allowWildcard === true;
	if (typeof route !== "string" || route.length === 0) {
		return { ok: false, message: "route must be a non-empty string" };
	}
	if (!route.startsWith("/")) {
		return { ok: false, message: "route must start with '/'" };
	}
	if (/[\u0000-\u001f\u007f?#\\]/.test(route)) {
		return { ok: false, message: "route contains a forbidden query, fragment, control, or backslash character" };
	}
	if (route.includes("//")) {
		return { ok: false, message: "route must not contain empty path segments" };
	}
	if (route === "/") return { ok: true, route, segments: [] };

	let normalized = route;
	if (normalized.endsWith("/")) normalized = normalized.slice(0, -1);
	if (normalized.length === 0) normalized = "/";
	const rawSegments = normalized === "/" ? [] : normalized.slice(1).split("/");
	if (rawSegments.some((segment) => segment === "." || segment === "..")) {
		return { ok: false, message: "route must not contain dot segments" };
	}
	if (
		allowWildcard &&
		rawSegments.length > 0 &&
		rawSegments.at(-1) === "*"
	) {
		return { ok: true, route: normalized, segments: rawSegments };
	}
	if (route.endsWith("//")) {
		return { ok: false, message: "route must not end with multiple slashes" };
	}
	return { ok: true, route: normalized, segments: rawSegments };
}

export function routeSignature(route, options = {}) {
	const normalized = normalizeRoutePattern(route, options);
	if (!normalized.ok) return null;
	return normalized.segments
		.map((segment) => {
			if (segment === "*") return "*";
			if (CATCH_ALL_SEGMENT_PATTERN.test(segment)) return "CATCH_ALL";
			if (DYNAMIC_SEGMENT_PATTERN.test(segment)) return "DYNAMIC";
			return `STATIC:${segment.toLowerCase()}`;
		})
		.join("/");
}

function isProjectsRoute(route) {
	return route === "/projects" || route.startsWith("/projects/");
}

function reservedRouteMatches(route, reserved) {
	if (reserved.endsWith(WILDCARD_SUFFIX)) {
		const prefix = reserved.slice(0, -1);
		return route === prefix.slice(0, -1) || route.startsWith(prefix);
	}
	const routeSig = routeSignature(route);
	const reservedSig = routeSignature(reserved, { allowWildcard: true });
	return routeSig !== null && routeSig === reservedSig;
}

export function evaluateRouteAgainstPolicy(route, reservedRoutes = REQUIRED_RESERVED_ROUTES) {
	const checked = checkExplicitRoute(route);
	if (!checked.ok) {
		return {
			ok: false,
			route: route,
			canonicalRoute: null,
			code: checked.code,
			message: checked.message,
			reservedMatch: null,
		};
	}
	const reserved = reservedRoutes.map((candidate) => ({
		raw: candidate,
		normalized: normalizeRoutePattern(candidate, { allowWildcard: true }),
	}));
	const conflict = reserved.find((candidate) => {
		if (!candidate.normalized.ok) return false;
		if (candidate.normalized.route.endsWith(WILDCARD_SUFFIX)) {
			return reservedRouteMatches(checked.route, candidate.normalized.route);
		}
		return routePatternsConflict(checked.route, candidate.normalized.route);
	});
	if (conflict) {
		return {
			ok: false,
			route: route,
			canonicalRoute: checked.route,
			code: "RESERVED_ROUTE_CONFLICT",
			message: `route "${checked.route}" conflicts with reserved route "${conflict.normalized.route}"`,
			reservedMatch: conflict.raw,
		};
	}
	return {
		ok: true,
		route,
		canonicalRoute: checked.route,
		code: null,
		message: null,
		reservedMatch: null,
	};
}

export function checkExplicitRoute(route, options = {}) {
	const normalized = normalizeRoutePattern(route);
	if (!normalized.ok) {
		return { ok: false, code: "INVALID_ROUTE", message: normalized.message };
	}
	const { route: canonical, segments } = normalized;
	if (isProjectsRoute(canonical)) {
		return {
			ok: false,
			code: "PROJECT_ROUTE_FORBIDDEN",
			message: "Project content is internal-only and must never have a public route",
		};
	}
	if (RAW_CATCH_ALL_PATTERN.test(canonical) || segments.some((segment) => CATCH_ALL_SEGMENT_PATTERN.test(segment))) {
		return {
			ok: false,
			code: "CATCH_ALL_FORBIDDEN",
			message: "catch-all route segments are forbidden",
		};
	}
	if (canonical === "/[slug]") {
		return {
			ok: false,
			code: "ROOT_DYNAMIC_ROUTE_FORBIDDEN",
			message: "/[slug] is reserved for the Starter static page route and must not be occupied",
		};
	}
	for (let index = 0; index < segments.length; index += 1) {
		const segment = segments[index];
		if (DYNAMIC_SEGMENT_PATTERN.test(segment)) {
			if (segment !== "[slug]" || index !== segments.length - 1) {
				return {
					ok: false,
					code: "DYNAMIC_SEGMENT_NOT_ALLOWED",
					message: `only a trailing [slug] segment is allowed; found "${segment}"`,
				};
			}
			continue;
		}
		if (!STATIC_SEGMENT_PATTERN.test(segment)) {
			return {
				ok: false,
				code: "INVALID_ROUTE_SEGMENT",
				message: `invalid static route segment "${segment}"`,
			};
		}
	}
	return { ok: true, route: canonical, segments };
}

function routePatternsConflict(left, right) {
	const leftNormalized = normalizeRoutePattern(left);
	const rightNormalized = normalizeRoutePattern(right);
	if (!leftNormalized.ok || !rightNormalized.ok) return false;
	const leftSegments = leftNormalized.segments;
	const rightSegments = rightNormalized.segments;
	const catchAllIndex = (segments) =>
		segments.findIndex((segment) => CATCH_ALL_SEGMENT_PATTERN.test(segment));
	const leftCatchAll = catchAllIndex(leftSegments);
	const rightCatchAll = catchAllIndex(rightSegments);
	if (leftCatchAll !== -1 || rightCatchAll !== -1) {
		const limit =
			leftCatchAll === -1
				? rightCatchAll
				: rightCatchAll === -1
					? leftCatchAll
					: Math.min(leftCatchAll, rightCatchAll);
		for (let index = 0; index < limit; index += 1) {
			const leftSegment = leftSegments[index] ?? "";
			const rightSegment = rightSegments[index] ?? "";
			const leftDynamic =
				DYNAMIC_SEGMENT_PATTERN.test(leftSegment) || CATCH_ALL_SEGMENT_PATTERN.test(leftSegment);
			const rightDynamic =
				DYNAMIC_SEGMENT_PATTERN.test(rightSegment) || CATCH_ALL_SEGMENT_PATTERN.test(rightSegment);
			if (leftDynamic || rightDynamic) continue;
			if (leftSegment.toLowerCase() !== rightSegment.toLowerCase()) return false;
		}
		return true;
	}
	if (leftSegments.length !== rightSegments.length) return false;
	for (let index = 0; index < leftSegments.length; index += 1) {
		const leftDynamic = DYNAMIC_SEGMENT_PATTERN.test(leftSegments[index]);
		const rightDynamic = DYNAMIC_SEGMENT_PATTERN.test(rightSegments[index]);
		if (leftDynamic !== rightDynamic) return false;
		if (leftDynamic) continue;
		if (leftSegments[index].toLowerCase() !== rightSegments[index].toLowerCase()) return false;
	}
	return true;
}

export function validateRoutePolicy(routeMapping, issues, pathPrefix = "mappings/routes.json") {
	const reserved = Array.isArray(routeMapping?.reservedSystemRoutes)
		? routeMapping.reservedSystemRoutes
		: [];
	const forbidden = Array.isArray(routeMapping?.forbiddenRoutePatterns)
		? routeMapping.forbiddenRoutePatterns
		: [];

	const reservedNorm = reserved
		.map((route) => normalizeRoutePattern(route, { allowWildcard: true }))
		.filter((entry) => entry.ok)
		.map((entry) => entry.route);
	for (const required of REQUIRED_RESERVED_ROUTES) {
		const normalizedRequired = normalizeRoutePattern(required, { allowWildcard: true });
		const requiredRoute = normalizedRequired.ok ? normalizedRequired.route : required;
		if (!reservedNorm.includes(requiredRoute)) {
			addError(
				issues,
				"RESERVED_ROUTE_MISSING",
				`${pathPrefix}.reservedSystemRoutes`,
				`required Starter/system reserved route "${required}" is missing`,
			);
		}
	}

	const forbiddenPatterns = forbidden
		.filter((entry) => isRecord(entry) && typeof entry.pattern === "string")
		.map((entry) => entry.pattern);
	for (const required of REQUIRED_FORBIDDEN_PATTERNS) {
		if (!forbiddenPatterns.includes(required)) {
			addError(
				issues,
				"FORBIDDEN_ROUTE_PATTERN_MISSING",
				`${pathPrefix}.forbiddenRoutePatterns`,
				`required forbidden route pattern "${required}" is missing`,
			);
		}
	}
	if (forbidden.some((entry) => !isRecord(entry) || typeof entry.reason !== "string" || entry.reason.length === 0)) {
		addError(
			issues,
			"FORBIDDEN_ROUTE_REASON_MISSING",
			`${pathPrefix}.forbiddenRoutePatterns`,
			"every forbidden route pattern must include a non-empty reason",
		);
	}
	if (!Array.isArray(routeMapping?.contentCenterRoutes)) {
		addError(
			issues,
			"CONTENT_CENTER_ROUTES_MISSING",
			`${pathPrefix}.contentCenterRoutes`,
			"contentCenterRoutes must be an array",
		);
	}
	const projectRoutes = routeMapping?.projectRoutes;
	if (!Array.isArray(projectRoutes) || projectRoutes.length !== 0) {
		addError(
			issues,
			"PROJECT_ROUTES_FORBIDDEN",
			`${pathPrefix}.projectRoutes`,
			"projectRoutes must be an empty array",
		);
	}
	return { reserved: reservedNorm, forbidden: forbiddenPatterns };
}

export function validateGeneratedRoutes(entries, reservedRoutes, issues, options = {}) {
	const reserved = reservedRoutes.map((route) =>
		normalizeRoutePattern(route, { allowWildcard: true }),
	);
	const accepted = [];
	for (const entry of entries) {
		const checked = checkExplicitRoute(entry.route);
		if (!checked.ok) {
			addError(issues, checked.code, entry.source ?? "route", checked.message);
			continue;
		}
		const reservedConflict = reserved.find(
			(candidate) =>
				candidate.ok &&
				(candidate.route.endsWith(WILDCARD_SUFFIX)
					? reservedRouteMatches(checked.route, candidate.route)
					: routePatternsConflict(checked.route, candidate.route)),
		);
		if (reservedConflict) {
			addError(
				issues,
				"RESERVED_ROUTE_CONFLICT",
				entry.source ?? "route",
				`route "${checked.route}" conflicts with reserved route "${reservedConflict.route}"`,
			);
			continue;
		}
		if (options.starterPageRoute && routePatternsConflict(checked.route, options.starterPageRoute)) {
			addError(
				issues,
				"STARTER_ROUTE_CONFLICT",
				entry.source ?? "route",
				`route "${checked.route}" conflicts with Starter route "${options.starterPageRoute}"`,
			);
			continue;
		}
		accepted.push({
			...entry,
			canonicalRoute: checked.route,
			segments: checked.segments,
		});
	}

	for (let leftIndex = 0; leftIndex < accepted.length; leftIndex += 1) {
		for (let rightIndex = leftIndex + 1; rightIndex < accepted.length; rightIndex += 1) {
			const left = accepted[leftIndex];
			const right = accepted[rightIndex];
			if (routePatternsConflict(left.canonicalRoute ?? left.route, right.canonicalRoute ?? right.route)) {
				addError(
					issues,
					"ROUTE_CONFLICT",
					right.source ?? right.route,
					`route "${right.route}" conflicts with "${left.route}" from ${left.source ?? "another route"}`,
				);
			}
		}
	}
	return accepted;
}

function routeToOutputFile(entry) {
	const normalized = normalizeRoutePattern(entry.route);
	if (!normalized.ok) return null;
	const segments = [...normalized.segments];
	if (entry.kind === "list") {
		segments.push("index.astro");
	} else {
		const last = segments.at(-1);
		if (!last || !DYNAMIC_SEGMENT_PATTERN.test(last)) return null;
		segments[segments.length - 1] = `${last}.astro`;
	}
	return segments.join("/");
}

export function buildContentRouteEntries(contentCenterDocuments) {
	const entries = [];
	for (const center of contentCenterDocuments) {
		entries.push({
			route: center.listRoute,
			center: center.id,
			collection: center.collection,
			kind: "list",
			template: center.listTemplate,
			source: `content-centers/${center.id}.json#listRoute`,
		});
		entries.push({
			route: center.detailRoute,
			center: center.id,
			collection: center.collection,
			kind: "detail",
			template: center.detailTemplate,
			source: `content-centers/${center.id}.json#detailRoute`,
		});
		for (const taxonomyRoute of center.taxonomyRoutes ?? []) {
			entries.push({
				route: taxonomyRoute.listRoute,
				center: center.id,
				collection: center.collection,
				kind: "taxonomy",
				taxonomy: taxonomyRoute.taxonomy,
				template: center.listTemplate,
				indexable: taxonomyRoute.indexable,
				noindexByDefault: taxonomyRoute.noindexByDefault,
				source: `content-centers/${center.id}.json#taxonomyRoutes.${taxonomyRoute.taxonomy}`,
			});
		}
	}
	return entries.map((entry) => ({
		...entry,
		file: routeToOutputFile(entry),
	}));
}
