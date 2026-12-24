#!/usr/bin/env node

import { resolve } from "node:path";
import { parseCliArgs, printIssues } from "./lib/common.mjs";
import { validateDeploymentFromRoot } from "./lib/deployment.mjs";

const helpText = `Usage: node scripts/validate-deployment.mjs [options]

Run the local D0/D1 deployment preflight for Node/npm, lockfile, EmDash/adapter
pairing, official Cloudflare Worker/D1/R2/DO/Cron bindings, environment and
secret hygiene, backup/rollback policy, and APAC region wording.

This command is read-only, performs no network access, and does not read .env
values.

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
const result = validateDeploymentFromRoot(root);

if (args.json) {
	process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} else {
	process.stdout.write(
		[
			`validate-deployment: ${result.valid ? "valid" : "invalid"} (${result.level})`,
			`runtime: node ${result.runtime.nodeVersion ?? "unknown"}, npm ${result.runtime.npmVersion ?? "unknown"}`,
			`lockfile: ${result.lockfileHash ?? "unavailable"}`,
			`emdash=${result.versions.lockedPackages.emdash ?? "?"} adapter=${result.versions.lockedPackages["@emdash-cms/cloudflare"] ?? "?"} astro=${result.versions.lockedPackages.astro ?? "?"}`,
			`industry pack: ${result.industryPack.id ?? "?"}@${result.industryPack.version ?? "?"}`,
			`manifestHash: ${result.manifestHash ?? "unavailable"}`,
			`errors: ${result.errors.length}`,
			`warnings: ${result.warnings.length}`,
			"",
		].join("\n"),
	);
	if (result.warnings.length > 0 && !args.json) {
		printIssues(result.warnings, process.stderr);
	}
}

if (!result.valid) {
	if (!args.json) printIssues(result.errors);
	process.exit(1);
}
