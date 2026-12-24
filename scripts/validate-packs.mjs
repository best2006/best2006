#!/usr/bin/env node

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import {
	issue,
	parseCliArgs,
	printIssues,
	readJson,
	readJsonIfExists,
} from "./lib/common.mjs";
import { validateBaseSeed } from "./lib/compose.mjs";
import { validatePackDirectory } from "./lib/pack-validator.mjs";

const helpText = `Usage: node scripts/validate-packs.mjs [options]

Validate the Advertising V1.0 manifest, references, stable IDs, DEMO module keys,
collections, relations, public surfaces, and public query scope. Validation is
strictly read-only and never writes generated output.

Options:
  --root <path>  Project root (default: current working directory)
  --json         Print a machine-readable result
  --help         Show this help
`;

let args;
try {
	args = parseCliArgs(process.argv.slice(2), {
		valueOptions: ["root"],
		flags: ["json", "help"],
	});
} catch (error) {
	process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
	process.exit(2);
}

if (args.help) {
	process.stdout.write(helpText);
	process.exit(0);
}

const root = resolve(args.root ?? process.cwd());
const packResult = validatePackDirectory(join(root, "industry-packs", "advertising"));
const basePath = join(root, "seed", "base.seed.json");
let baseSeed = null;
let baseReadError = null;
if (!existsSync(basePath)) {
	baseReadError = issue("BASE_SEED_MISSING", "seed/base.seed.json", "base seed file is missing");
} else {
	try {
		baseSeed = readJsonIfExists(basePath);
	} catch (error) {
		baseReadError = issue(
			"BASE_SEED_JSON_INVALID",
			"seed/base.seed.json",
			error instanceof Error ? error.message : String(error),
		);
	}
}
const baseErrors = baseReadError ? [baseReadError] : validateBaseSeed(baseSeed);
const errors = [
	...packResult.errors,
	...baseErrors.map((entry) => ({ ...entry, severity: "error" })),
];
const result = {
	...packResult,
	valid: errors.length === 0,
	baseSeed: {
		path: "seed/base.seed.json",
		valid: baseErrors.length === 0,
	},
	errors,
	conflicts: errors.map((entry) => `${entry.code}: ${entry.path}: ${entry.message}`),
};

if (args.json) {
	process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} else {
	process.stdout.write(
		[
			`validate-packs: ${result.valid ? "valid" : "invalid"}`,
			`pack: ${result.packId ?? "unknown"}@${result.packVersion ?? "unknown"}`,
			`manifestHash: ${result.manifestHash ?? "unavailable"}`,
			`contentTypes=${result.counts.contentTypes} taxonomies=${result.counts.taxonomies} attributes=${result.counts.attributes} modules=${result.counts.modules} contentCenters=${result.counts.contentCenters} relations=${result.counts.relations}`,
			`errors: ${result.errors.length}`,
			`warnings: ${result.warnings.length}`,
			"",
		].join("\n"),
	);
}

if (!result.valid) {
	if (!args.json) printIssues(result.errors);
	process.exit(1);
}
