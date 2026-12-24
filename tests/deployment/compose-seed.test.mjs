import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { validateSeed } from "emdash";
import { FORMAL_MODULE_IDS, LEGACY_MODULE_KEYS } from "../../scripts/lib/pack-validator.mjs";
import {
	createWorkspace,
	mutateJson,
	parseCliJson,
	packDirFor,
	readJson,
	readText,
	runCli,
	writeJson,
} from "./helpers.mjs";

test("compose-seed writes a deterministic schema-only seed and active registry", (t) => {
	const root = createWorkspace(t, { base: true });
	const seedTarget = join(root, "seed", "seed.json");
	const registryTarget = join(root, "src", "industry", "active.json");
	writeJson(seedTarget, {
		version: "1",
		collections: [
			{ slug: "posts", fields: [{ slug: "title", type: "string", label: "Title" }] },
			{ slug: "pages", fields: [{ slug: "title", type: "string", label: "Title" }] },
		],
		content: { posts: [{ id: "old-post" }], pages: [{ id: "old-page" }] },
	});

	const first = runCli("compose-seed.mjs", ["--root", root, "--json"]);
	assert.equal(first.status, 0, first.stderr || first.stdout);
	const firstResult = parseCliJson(first);
	assert.equal(firstResult.valid, true);
	assert.equal(firstResult.written, true);
	assert.match(firstResult.manifestHash, /^sha256:[0-9a-f]{64}$/);

	const seedText = readText(seedTarget);
	const registryText = readText(registryTarget);
	const seed = JSON.parse(seedText);
	const registry = JSON.parse(registryText);

	assert.equal(validateSeed(seed).valid, true);
	assert.deepEqual(
		seed.collections.map((collection) => collection.slug),
		["products", "projects", "cases", "solutions", "services", "knowledge"],
	);
	assert.equal(seed.relations.length, 8);
	assert.equal(seed.taxonomies.length, 6);
	assert.deepEqual(seed.content, {});
	assert.equal(Object.hasOwn(seed, "settings"), false);
	assert.equal(Object.hasOwn(seed, "menus"), false);
	assert.equal(Object.hasOwn(seed, "widgetAreas"), false);
	assert.equal(seed.collections.some((collection) => collection.slug === "posts" || collection.slug === "pages"), false);
	assert.equal(Object.hasOwn(seed, "migrations"), false);
	const projectCollection = seed.collections.find((collection) => collection.slug === "projects");
	assert.equal(projectCollection.routable, false);
	assert.equal(projectCollection.urlPattern, undefined);

	assert.equal(registry.packId, "advertising");
	assert.equal(registry.packVersion, "1.0.0");
	assert.equal(registry.manifestHash, firstResult.manifestHash);
	assert.match(registry.manifestHash, /^sha256:[0-9a-f]{64}$/);
	assert.deepEqual(registry.modules.map((module) => module.id), [...FORMAL_MODULE_IDS]);
	assert.equal(
		registry.modules.some(
			(module) =>
				LEGACY_MODULE_KEYS.includes(module.id) ||
				module.dependencies.some((dependency) => LEGACY_MODULE_KEYS.includes(dependency)),
		),
		false,
	);
	assert.deepEqual(
		registry.contentCenters.map((center) => center.id),
		["products", "cases", "solutions", "services", "knowledge"],
	);
	assert.equal(registry.contentCenters.some((center) => center.id === "projects"), false);
	assert.equal(registry.routes.some((route) => route.center === "projects"), false);
	assert.deepEqual(registry.conflicts, []);

	const second = runCli("compose-seed.mjs", ["--root", root, "--json"]);
	assert.equal(second.status, 0, second.stderr || second.stdout);
	const secondResult = parseCliJson(second);
	assert.equal(secondResult.valid, true);
	assert.equal(secondResult.inSync, true);
	assert.equal(secondResult.written, false);
	assert.deepEqual(secondResult.changed, { seed: false, registry: false });
	assert.equal(readText(seedTarget), seedText);
	assert.equal(readText(registryTarget), registryText);
	assert.equal(secondResult.manifestHash, firstResult.manifestHash);

	const check = runCli("compose-seed.mjs", ["--root", root, "--check", "--json"]);
	assert.equal(check.status, 0, check.stderr || check.stdout);
	assert.equal(parseCliJson(check).inSync, true);
});

test("compose-seed validates before writing and preserves outputs on conflict", (t) => {
	const root = createWorkspace(t, { base: true });
	const initial = runCli("compose-seed.mjs", ["--root", root, "--json"]);
	assert.equal(initial.status, 0, initial.stderr || initial.stdout);
	const seedTarget = join(root, "seed", "seed.json");
	const registryTarget = join(root, "src", "industry", "active.json");
	const seedBefore = readText(seedTarget);
	const registryBefore = readText(registryTarget);
	const hashBefore = parseCliJson(initial).manifestHash;

	mutateJson(join(packDirFor(root), "mappings", "routes.json"), (routes) => {
		routes.projectRoutes = ["/projects"];
	});
	const failed = runCli("compose-seed.mjs", ["--root", root, "--json"]);
	assert.equal(failed.status, 1);
	const failedResult = parseCliJson(failed);
	assert.equal(failedResult.valid, false);
	assert(failedResult.errors.some((entry) => entry.code === "PROJECT_ROUTES_FORBIDDEN"));
	assert.equal(readText(seedTarget), seedBefore);
	assert.equal(readText(registryTarget), registryBefore);

	mutateJson(join(packDirFor(root), "mappings", "routes.json"), (routes) => {
		routes.projectRoutes = [];
	});
	mutateJson(join(packDirFor(root), "pack.json"), (pack) => {
		pack.description = `${pack.description} new machine input`;
	});
	const updated = runCli("compose-seed.mjs", ["--root", root, "--json"]);
	assert.equal(updated.status, 0, updated.stderr || updated.stdout);
	const updatedResult = parseCliJson(updated);
	assert.notEqual(updatedResult.manifestHash, hashBefore);
	assert.equal(readJson(registryTarget).manifestHash, updatedResult.manifestHash);
	assert.equal(readText(seedTarget), seedBefore, "seed itself is unchanged by a pack description edit");
});

test("compose-seed refuses fragment content/menu overrides before writing", (t) => {
	const root = createWorkspace(t, { base: true });
	mutateJson(
		join(packDirFor(root), "seed.fragment.json"),
		(fragment) => {
			fragment.content = { products: [] };
			fragment.menus = [{ name: "primary", items: [] }];
		},
	);
	const result = runCli("compose-seed.mjs", ["--root", root, "--json"]);
	assert.equal(result.status, 1);
	const parsed = parseCliJson(result);
	assert.equal(parsed.valid, false);
	assert(parsed.errors.some((entry) => entry.code === "SEED_FRAGMENT_UNSAFE_KEY"));
});
