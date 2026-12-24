#!/usr/bin/env node

import { resolve } from "node:path";
import { parseCliArgs, printIssues } from "./lib/common.mjs";
import { composeSeedFromRoot } from "./lib/compose.mjs";

const helpText = `Usage: node scripts/compose-seed.mjs [options]

Compose seed/base.seed.json with industry-packs/advertising/seed.fragment.json,
then generate seed/seed.json and src/industry/active.json.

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
const result = composeSeedFromRoot(root, { check: args.check === true });

if (args.json) {
	process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} else {
	process.stdout.write(
		[
			`compose-seed: ${result.valid ? "ok" : "conflict"} (${result.valid ? "validated" : "not written"})`,
			`manifestHash: ${result.manifestHash ?? "unavailable"}`,
			`seed: ${result.seedPath} (${result.changed?.seed ? (result.written ? "updated" : "stale") : "unchanged"})`,
			`registry: ${result.registryPath} (${result.changed?.registry ? (result.written ? "updated" : "stale") : "unchanged"})`,
			`added: ${result.added.length} items`,
			`warnings: ${result.warnings.length}`,
			"",
		].join("\n"),
	);
	if (result.warnings.length > 0) {
		for (const warning of result.warnings) process.stderr.write(`[warning] ${warning}\n`);
	}
}

if (!result.valid) {
	if (!args.json && Array.isArray(result.errors)) printIssues(result.errors);
	process.exit(1);
}
