import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import {
	evaluateRouteAgainstPolicy,
	validateGeneratedRoutes,
} from "../../scripts/lib/route-policy.mjs";
import {
	createWorkspace,
	fileExists,
	mutateJson,
	packDirFor,
	parseCliJson,
	readJson,
	readText,
	runCli,
} from "./helpers.mjs";

const EXPECTED_VALID_PATHS = [
	"/products/",
	"/products/[slug]",
	"/products/category/[slug]",
	"/products/tag/[slug]",
	"/cases/",
	"/cases/[slug]",
	"/cases/category/[slug]",
	"/cases/tag/[slug]",
	"/solutions/",
	"/solutions/[slug]",
	"/solutions/category/[slug]",
	"/solutions/tag/[slug]",
	"/services/",
	"/services/[slug]",
	"/services/category/[slug]",
	"/services/tag/[slug]",
	"/knowledge/",
	"/knowledge/[slug]",
	"/knowledge/category/[slug]",
	"/knowledge/tag/[slug]",
];

test("route generator emits only explicit content-center routes and non-runtime candidates", (t) => {
	const root = createWorkspace(t);
	const run = runCli("generate-content-routes.mjs", ["--root", root, "--json"]);
	assert.equal(run.status, 0, run.stderr || run.stdout);
	const result = parseCliJson(run);
	assert.equal(result.valid, true);
	assert.equal(result.routeCount, 20);
	assert.deepEqual(result.validPaths, EXPECTED_VALID_PATHS);
	assert.equal(result.invalidPaths.length, 18);

	const manifestPath = join(root, "src", "industry", "routes.manifest.json");
	const manifest = readJson(manifestPath);
	assert.deepEqual(manifest.validPaths, EXPECTED_VALID_PATHS);
	assert.equal(manifest.explicitRoutes.length, 20);
	assert.equal(manifest.explicitRoutes.some((route) => route.runtime !== false), false);
	assert.equal(manifest.explicitRoutes.some((route) => route.collection === "projects"), false);
	assert.equal(manifest.explicitRoutes.some((route) => route.route.startsWith("/projects")), false);
	assert.equal(manifest.explicitRoutes.some((route) => route.route.includes("[...")), false);
	assert.equal(manifest.explicitRoutes.some((route) => route.route === "/[slug]"), false);
	assert.equal(manifest.explicitRoutes.every((route) => route.targetOwner === "FE-01"), true);

	const invalidByPath = new Map(manifest.invalidPaths.map((entry) => [entry.path, entry]));
	assert.equal(invalidByPath.get("/projects").code, "PROJECT_ROUTE_FORBIDDEN");
	assert.equal(invalidByPath.get("/projects/[slug]").code, "PROJECT_ROUTE_FORBIDDEN");
	assert.equal(invalidByPath.get("/[[...slug]]").code, "CATCH_ALL_FORBIDDEN");
	assert.equal(invalidByPath.get("/[...path]").code, "CATCH_ALL_FORBIDDEN");
	assert.equal(invalidByPath.get("/[slug]").code, "ROOT_DYNAMIC_ROUTE_FORBIDDEN");
	assert.equal(invalidByPath.get("/tag/[slug]").code, "RESERVED_ROUTE_CONFLICT");
	assert.equal(invalidByPath.get("/posts/[slug]").code, "RESERVED_ROUTE_CONFLICT");
	assert.equal(invalidByPath.get("/search").code, "RESERVED_ROUTE_CONFLICT");
	assert.equal(manifest.invalidPaths.every((entry) => entry.allowed === false), true);

	assert.equal(manifest.reservedRouteChecks.length, 13);
	assert.equal(
		manifest.reservedRouteChecks.every((entry) => entry.industryUseAllowed === false),
		true,
	);
	assert.equal(manifest.projectNonPublic.allPassed, true);
	assert.equal(
		Object.values(manifest.projectNonPublic.checks).every((value) => value === true),
		true,
	);
	assert.equal(manifest.demoModuleKeys.valid, true);
	assert.deepEqual(manifest.demoModuleKeys.expectedFormalKeys, [
		"storefront",
		"letters",
		"lightbox",
		"wayfinding",
		"facility",
		"printing",
		"landscape",
		"metal",
		"display",
		"site-pack",
	]);

	for (const route of manifest.explicitRoutes) {
		const candidatePath = join(root, route.candidateFile);
		assert.equal(fileExists(candidatePath), true, `missing ${route.candidateFile}`);
		const content = readText(candidatePath);
		assert.match(content, /CANDIDATE ROUTE SKELETON — AUTO-GENERATED/);
		assert.match(content, /never routed or executed by Astro/);
		assert.match(content, /export const prerender = false;/);
	}
	assert.equal(fileExists(join(root, "src", "pages")), false, "VER-01 must not create src/pages");
	assert.equal(
		fileExists(join(root, "src", "components")),
		false,
		"VER-01 must not create theme components",
	);
	assert.equal(fileExists(join(root, "src", "layouts")), false);

	const second = runCli("generate-content-routes.mjs", ["--root", root, "--json"]);
	assert.equal(second.status, 0, second.stderr || second.stdout);
	const secondResult = parseCliJson(second);
	assert.equal(secondResult.written, false);
	assert.equal(secondResult.inSync, true);
	const check = runCli("generate-content-routes.mjs", ["--root", root, "--check", "--json"]);
	assert.equal(check.status, 0, check.stderr || check.stdout);
});

test("route policy rejects projects, catch-all, Starter root dynamic, and reserved routes", () => {
	const cases = [
		["/projects", "PROJECT_ROUTE_FORBIDDEN"],
		["/projects/example", "PROJECT_ROUTE_FORBIDDEN"],
		["/[...path]", "CATCH_ALL_FORBIDDEN"],
		["/[[...slug]]", "CATCH_ALL_FORBIDDEN"],
		["/[slug]", "ROOT_DYNAMIC_ROUTE_FORBIDDEN"],
		["/tag/[slug]", "RESERVED_ROUTE_CONFLICT"],
		["/posts/[slug]", "RESERVED_ROUTE_CONFLICT"],
		["/category/[slug]", "RESERVED_ROUTE_CONFLICT"],
		["/search", "RESERVED_ROUTE_CONFLICT"],
	];
	for (const [route, expectedCode] of cases) {
		const result = evaluateRouteAgainstPolicy(route);
		assert.equal(result.ok, false, route);
		assert.equal(result.code, expectedCode, route);
	}
});

test("duplicate explicit detail routes are rejected before generation", (t) => {
	const root = createWorkspace(t);
	mutateJson(join(packDirFor(root), "content-centers", "cases.json"), (center) => {
		center.detailRoute = "/products/[slug]";
	});
	mutateJson(join(packDirFor(root), "pack.json"), (pack) => {
		pack.contentCenters.find((center) => center.id === "cases").detailRoute =
			"/products/[slug]";
	});
	mutateJson(join(packDirFor(root), "mappings", "routes.json"), (routes) => {
		routes.contentCenterRoutes.find((entry) => entry.center === "cases").detail =
			"/products/[slug]";
	});
	const run = runCli("generate-content-routes.mjs", ["--root", root, "--json"]);
	assert.equal(run.status, 1);
	const result = parseCliJson(run);
	assert.equal(result.valid, false);
	assert(result.errors.some((entry) => entry.code === "ROUTE_CONFLICT"));
	assert.equal(fileExists(join(root, "src", "industry", "routes.manifest.json")), false);
	assert.equal(fileExists(join(root, "infra", "generated", "routes")), false);
});

test("route conflict validator catches duplicate dynamic route shapes", () => {
	const issues = [];
	validateGeneratedRoutes(
		[
			{ route: "/products/[slug]", source: "first" },
			{ route: "/products/[slug]", source: "second" },
		],
		["/", "/posts/", "/posts/[slug]", "/category/[slug]", "/tag/[slug]", "/[slug]"],
		issues,
	);
	const codes = issues.map((entry) => entry.code);
	assert(codes.includes("ROUTE_CONFLICT"));
});

test("existing unmanaged candidate files are preserved", (t) => {
	const root = createWorkspace(t);
	const existingPath = join(root, "infra", "generated", "routes", "products", "index.astro");
	mkdirSync(dirname(existingPath), { recursive: true });
	const sentinel = "<!-- FE-OWNED HANDWRITTEN CANDIDATE -->\n";
	writeFileSync(existingPath, sentinel, "utf8");
	const run = runCli("generate-content-routes.mjs", ["--root", root, "--json"]);
	assert.equal(run.status, 0, run.stderr || run.stdout);
	const result = parseCliJson(run);
	assert.equal(result.valid, true);
	assert(result.warnings.some((entry) => entry.code === "UNMANAGED_CANDIDATE_PRESERVED"));
	assert.equal(readText(existingPath), sentinel);
	assert.equal(fileExists(join(root, "infra", "generated", "routes", "products", "[slug].astro")), true);
});
