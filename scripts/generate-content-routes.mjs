#!/usr/bin/env node

import { resolve } from "node:path";
import { parseCliArgs, printIssues } from "./lib/common.mjs";
import { generateContentRoutesFromRoot } from "./lib/route-manifest.mjs";

const helpText = `Usage: node scripts/generate-content-routes.mjs [options]

Generate the explicit content-center route manifest and non-runtime Astro
candidate skeletons. This command never creates or modifies src/pages/**.

Outputs:
  src/industry/routes.manifest.json
  infra/generated/routes/**

Options:
  --root <path>  Project root (default: current working directory)
  --check        Verify outputs are current without writing
  --json         Print a machine-readable result
  --help         Show this help
`;

let args;
try {
	args = parseCliArgs(process.argv.slice(2), {
		valueOptions: ["root"],
		flags: ["check", "json", "help"],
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
const result = generateContentRoutesFromRoot(root, { check: args.check === true });

if (args.json) {
	process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} else {
	process.stdout.write(
		[
			`generate-content-routes: ${result.valid ? "ok" : "conflict"} (${result.inSync ? "in sync" : "changed"})`,
			`manifest: ${result.manifestPath}`,
			`candidates: ${result.candidateRoot} (${result.routeCount} routes)`,
			`valid paths: ${result.validPaths.length}`,
			`invalid probes: ${result.invalidPaths.length}`,
			`warnings: ${result.warnings.length}`,
			"",
		].join("\n"),
	);
	if (result.warnings.length > 0) {
		for (const warning of result.warnings) {
			process.stderr.write(`[warning] ${warning.code} ${warning.path}: ${warning.message}\n`);
		}
	}
}

if (!result.valid) {
	if (!args.json) printIssues(result.errors);
	process.exit(1);
}
