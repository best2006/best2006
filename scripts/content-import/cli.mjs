#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
	asReadOnlyAdapter,
	assertLocalIsolatedUrl,
	createEmDashAdapter,
	ImportUsageError,
} from "./adapter.mjs";
import { EXIT_CODES, IMPORT_LOCALE } from "./constants.mjs";
import { executeImport, toReportableExecution } from "./plan.mjs";
import { buildDataset, SourceError } from "./source.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SOURCE = path.resolve(SCRIPT_DIR, "../../../../06-内容");

export class CliUsageError extends Error {
	constructor(code, message) {
		super(message);
		this.name = "CliUsageError";
		this.code = code;
	}
}

const HELP_TEXT = `Usage:
  node scripts/content-import/cli.mjs --dry-run [--source <06-内容>] [--url http://127.0.0.1:<isolated-port>] [--isolated-port <port>] [--report <file.json>] [--pilot] [--json]
  node scripts/content-import/cli.mjs --apply --url http://127.0.0.1:<isolated-port> --report <file.json> [--isolated-port <port>] [--source <06-内容>] [--pilot]

Rules:
  - Default and --dry-run are read-only (no POST/PUT/DELETE/publish calls).
  - --apply requires --url and --report; only creates/updates drafts via official REST API.
  - Only isolated loopback URLs (127.0.0.1 / localhost) with an explicit non-privileged port are allowed.
  - Reserved shared/default ports 4321, 4322 and 43230 are hard-rejected; use an isolated temp copy + independent port.
  - --isolated-port <port> optionally asserts the exact allowed isolated port; it must match --url.
  - --report must be outside the formal project and 06-内容 source, and never inside .cloudflare/.emdash or an env/secret file.
  - Import never publishes, schedules, deletes, seeds content, or writes D1 directly.
  - Auth token, if any, is read from EMDASH_IMPORT_TOKEN and never printed or stored.
  - --pilot imports 1 product + 1 knowledge + 1 case + 1 service + 1 solution draft.
`;

const VALUE_FLAGS = new Set(["--source", "--url", "--report", "--isolated-port"]);
const BOOLEAN_FLAGS = new Set(["--dry-run", "--apply", "--pilot", "--json", "--help", "-h"]);

export function parseCliArgs(argv) {
	const options = {
		mode: "dry-run",
		pilot: false,
		json: false,
		help: false,
		source: null,
		url: null,
		report: null,
		isolatedPort: null,
	};
	let sawDryRun = false;
	let sawApply = false;
	const tokens = [...argv];
	while (tokens.length > 0) {
		const token = tokens.shift();
		if (token === "--") {
			if (tokens.length > 0) {
				throw new CliUsageError("POSITIONAL_ARGS_FORBIDDEN", "Positional arguments are not supported");
			}
			continue;
		}
		const eqIndex = token.indexOf("=");
		const name = eqIndex >= 0 ? token.slice(0, eqIndex) : token;
		const inlineValue = eqIndex >= 0 ? token.slice(eqIndex + 1) : undefined;
		if (VALUE_FLAGS.has(name)) {
			const value = inlineValue !== undefined ? inlineValue : tokens.shift();
			if (value === undefined || value === "" || value.startsWith("--")) {
				throw new CliUsageError("MISSING_FLAG_VALUE", `${name} requires a value`);
			}
			const key = name === "--isolated-port" ? "isolatedPort" : name.slice(2);
			if (options[key] !== null) {
				throw new CliUsageError("DUPLICATE_FLAG", `${name} was provided more than once`);
			}
			options[key] = value;
			continue;
		}
		if (BOOLEAN_FLAGS.has(name)) {
			if (inlineValue !== undefined) {
				throw new CliUsageError("UNEXPECTED_FLAG_VALUE", `${name} does not take a value`);
			}
			if (name === "--dry-run") sawDryRun = true;
			else if (name === "--apply") sawApply = true;
			else if (name === "--pilot") options.pilot = true;
			else if (name === "--json") options.json = true;
			else options.help = true;
			continue;
		}
		if (token.startsWith("-")) {
			throw new CliUsageError(
				"UNKNOWN_FLAG",
				`Unsupported option '${name}'. This importer provides no publish/schedule/remote flags.`,
			);
		}
		throw new CliUsageError("POSITIONAL_ARGS_FORBIDDEN", "Positional arguments are not supported");
	}
	if (sawDryRun && sawApply) {
		throw new CliUsageError("MODE_CONFLICT", "--dry-run and --apply cannot be used together");
	}
	if (sawApply) options.mode = "apply";
	if (options.help) return options;
	if (options.isolatedPort && !options.url) {
		throw new CliUsageError("URL_REQUIRED", "--isolated-port requires --url");
	}
	if (options.mode === "apply") {
		if (!options.report) {
			throw new CliUsageError("REPORT_REQUIRED", "--apply requires --report <file.json> for an auditable run");
		}
		if (!options.url) {
			throw new CliUsageError("URL_REQUIRED", "--apply requires --url http://127.0.0.1:<isolated-port>");
		}
	}
	return options;
}

function normalizeContainmentPath(value) {
	const resolved = path.resolve(value);
	return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isPathInsideOrEqual(parent, child) {
	const relative = path.relative(normalizeContainmentPath(parent), normalizeContainmentPath(child));
	return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function resolveReportPath(reportArg, sourceRoot) {
	const reportPath = path.resolve(reportArg);
	const base = path.basename(reportPath).toLowerCase();
	if (
		base === ".env" ||
		base === ".dev.vars" ||
		base.startsWith(".env.") ||
		base.startsWith(".dev.vars.")
	) {
		throw new CliUsageError("REPORT_PATH_FORBIDDEN", "Report path must not be an env/secret file");
	}
	const segments = reportPath.toLowerCase().split(/[\\/]+/);
	if (segments.includes(".cloudflare") || segments.includes(".emdash")) {
		throw new CliUsageError(
			"REPORT_PATH_FORBIDDEN",
			"Report path must not be inside .cloudflare/.emdash state directories",
		);
	}
	if (fs.existsSync(reportPath) && fs.statSync(reportPath).isDirectory()) {
		throw new CliUsageError("REPORT_PATH_INVALID", "Report path must be a file path, not a directory");
	}
	if (isPathInsideOrEqual(sourceRoot, reportPath)) {
		throw new CliUsageError("REPORT_PATH_IN_SOURCE", "Report path must not be inside the read-only 06-内容 source tree");
	}
	const projectRoot = path.resolve(SCRIPT_DIR, "../..");
	if (isPathInsideOrEqual(projectRoot, reportPath)) {
		throw new CliUsageError("REPORT_PATH_IN_PROJECT", "Report path must not be inside the formal project tree");
	}
	return reportPath;
}

function writeReportFile(reportPath, report) {
	fs.mkdirSync(path.dirname(reportPath), { recursive: true });
	fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
}

function mappingTableRow(draft) {
	const row = {
		collection: draft.collection,
		sourceId: draft.sourceId,
		slug: draft.slug,
		title: draft.title,
		locale: draft.locale,
		status: draft.status,
		public_claim_status: draft.data.public_claim_status,
		content_origin: draft.data.content_origin,
		primary_module: draft.data.primary_module,
		taxonomies: draft.taxonomies,
		references: draft.references,
		linkSuggestions: draft.linkSuggestions ?? [],
	};
	if (draft.collection === "products") row.product_category = draft.taxonomies.product_category;
	if (draft.collection === "knowledge") {
		row.article_type = draft.data.article_type;
		row.knowledge_category = draft.taxonomies.knowledge_category;
		row.cover = "omitted";
		row.author_name = "omitted";
		row.author_role = "omitted";
		row.sources = draft.data.sources;
	}
	if (draft.collection === "cases") row.case_category = draft.taxonomies.case_category;
	if (draft.collection === "solutions") row.solution_category = draft.taxonomies.solution_category;
	if (draft.collection === "services") {
		row.service_category = draft.taxonomies.service_category;
		row.omitted_fields = ["deliverables", "roles", "after_sales", "service_area", "cta_url", "cta_label"];
		row.process_stage_count = draft.data.process_stages?.length ?? 0;
	}
	return row;
}

function countActions(actions) {
	const counts = { create: 0, update: 0, skip: 0, conflict: 0 };
	for (const action of actions) {
		if (action.action in counts) counts[action.action] += 1;
	}
	return counts;
}

function summarizeMediaActions(actions) {
	const counts = { upload: 0, reuse: 0 };
	for (const action of actions) {
		if (action.action in counts) counts[action.action] += 1;
	}
	return counts;
}

export function buildReport({ dataset, execution, mode, tokenSource, reportPath, now }) {
	const reportable = toReportableExecution(execution);
	const contentCounts = countActions(execution.contentActions);
	const mediaCounts = summarizeMediaActions(execution.mediaActions);
	return {
		schemaVersion: 1,
		tool: "content-import",
		mode,
		generatedAt: new Date(now()).toISOString(),
		sourceRoot: dataset.sourceRoot,
		sourceLayout: dataset.sourceLayout,
		localOnly: true,
		pilot: execution.selection.pilot,
		counts: dataset.counts,
		validation: {
			ok: execution.validation.ok,
			errors: execution.validation.errors,
			warnings: execution.validation.warnings,
		},
		selection: execution.selection,
		mappingTable: [
			...dataset.drafts.products,
			...dataset.drafts.knowledge,
			...dataset.drafts.cases,
			...dataset.drafts.services,
			...dataset.drafts.solutions,
		].map(mappingTableRow),
		sourceManifest: {
			media: dataset.media.map((media) => ({
				key: media.key,
				collection: media.collection,
				ownerSlug: media.ownerSlug,
				role: media.role,
				sourcePath: media.sourcePath,
				originalFilename: media.originalFilename,
				filename: media.filename,
				mimeType: media.mimeType,
				bytes: media.bytes,
				sha256: media.sha256,
				contentHash: media.contentHash,
				alt: media.alt,
				caption: media.caption,
			})),
			faq: dataset.faq,
			pageCopy: dataset.pageCopy,
			linkSuggestions: dataset.linkSuggestions,
			unverifiedFieldsPolicy: {
				products: "unverified parameters/model/material/certifications/warranty omitted; parameter_notes only approved demo note",
				knowledge: "cover/author_name/author_role/sources empty",
				cases: "project empty; independent_source_approved=false; redaction_completed=false; no real client/place/year/results",
				solutions: "cta_url empty; no external links; body links suggestions only",
				services: "copy only 03-工程服务 scope/boundary; deliverables/roles/after_sales/service_area omitted",
			},
		},
		mediaPlan: {
			counts: mediaCounts,
			actions: execution.mediaActions,
		},
		contentPlan: {
			counts: contentCounts,
			actions: reportable.contentActions,
		},
		referenceActions: execution.referenceActions,
		applySummary: execution.applySummary,
		guards: {
			readOnlyInDryRun: mode !== "apply",
			applyRequiresReport: true,
			allowedHosts: ["127.0.0.1", "localhost", "::1"],
			publishScheduleFlagsSupported: false,
			authSource: tokenSource,
			tokenPrinted: false,
			tokenPersisted: false,
			reportPath: reportPath ?? null,
		},
	};
}

function formatSummary(report, reportPath) {
	const lines = [];
	lines.push(`mode: ${report.mode}${report.pilot ? " (pilot)" : ""}`);
	lines.push(`source: ${report.sourceRoot}`);
	lines.push(
		`counts: products=${report.counts.products} knowledge=${report.counts.knowledge} cases=${report.counts.cases} solutions=${report.counts.solutions} services=${report.counts.services} media=${report.counts.media} faqCms=${report.counts.faqCmsEntries} pageCopy=${report.counts.pageCopyGroups} projects=${report.counts.projects}`,
	);
	lines.push(
		`validation: ${report.validation.ok ? "ok" : "failed"} (errors=${report.validation.errors.length}, warnings=${report.validation.warnings.length})`,
	);
	for (const error of report.validation.errors.slice(0, 20)) {
		lines.push(`  ERROR ${error.code} [${error.field}]: ${error.message}`);
	}
	const mediaCounts = report.mediaPlan.counts;
	lines.push(`media plan: upload=${mediaCounts.upload} reuse=${mediaCounts.reuse}`);
	const contentCounts = report.contentPlan.counts;
	lines.push(
		`content plan: create=${contentCounts.create} update=${contentCounts.update} skip=${contentCounts.skip} conflict=${contentCounts.conflict}`,
	);
	for (const action of report.contentPlan.actions) {
		if (action.action === "conflict") {
			lines.push(
				`  CONFLICT ${action.collection}/${action.slug}: ${action.conflictCode} (${action.conflictReasons.join(",")})`,
			);
		}
	}
	if (report.mode === "apply") {
		const summary = report.applySummary;
		lines.push(
			`apply: applied=${summary.applied} aborted=${summary.aborted}${summary.abortReason ? ` (${summary.abortReason})` : ""} created=${summary.created} updated=${summary.updated} skipped=${summary.skipped} conflicts=${summary.conflicts} mediaUploaded=${summary.mediaUploaded} mediaReused=${summary.mediaReused} referencesUpdated=${summary.referencesUpdated} errors=${summary.errors}`,
		);
	}
	if (reportPath) lines.push(`report: ${reportPath}`);
	return `${lines.join("\n")}\n`;
}

function defaultNow() {
	return Date.now();
}

/**
 * CLI entry point. Injectable dependencies are used only by tests; normal CLI
 * invocation uses real filesystem parsing and the real EmDash REST adapter.
 */
export async function runCli(argv, deps = {}) {
	const stdout = deps.stdout ?? ((text) => process.stdout.write(text));
	const stderr = deps.stderr ?? ((text) => process.stderr.write(text));
	const env = deps.env ?? process.env;
	const now = deps.now ?? defaultNow;
	let options;
	try {
		options = parseCliArgs(argv);
	} catch (error) {
		if (error instanceof CliUsageError || error instanceof ImportUsageError) {
			stderr(`Error [${error.code}]: ${error.message}\n`);
			return EXIT_CODES.USAGE_ERROR;
		}
		throw error;
	}
	if (options.help) {
		stdout(HELP_TEXT);
		return EXIT_CODES.OK;
	}

	const sourceRoot = path.resolve(options.source ?? DEFAULT_SOURCE);
	const mode = options.mode;
	let reportPath = null;
	try {
		if (options.isolatedPort !== null) {
			assertLocalIsolatedUrl(options.url, { isolatedPort: options.isolatedPort });
		}
		if (options.report) reportPath = resolveReportPath(options.report, sourceRoot);
		if (options.url) {
			assertLocalIsolatedUrl(options.url, {
				...(options.isolatedPort !== null ? { isolatedPort: options.isolatedPort } : {}),
			});
		}
	} catch (error) {
		if (error instanceof CliUsageError || error instanceof ImportUsageError) {
			stderr(`Error [${error.code}]: ${error.message}\n`);
			return EXIT_CODES.USAGE_ERROR;
		}
		throw error;
	}

	const token = typeof env.EMDASH_IMPORT_TOKEN === "string" && env.EMDASH_IMPORT_TOKEN.length > 0
		? env.EMDASH_IMPORT_TOKEN
		: null;
	const tokenSource = token ? "env:EMDASH_IMPORT_TOKEN" : "local-dev-bypass";
	const redact = (text) => {
		let result = String(text ?? "");
		if (token) result = result.split(token).join("[REDACTED]");
		return result;
	};

	let dataset;
	try {
		dataset = deps.dataset ? deps.dataset : await buildDataset(sourceRoot);
	} catch (error) {
		const code = error instanceof SourceError ? error.code : "SOURCE_READ_ERROR";
		const message = redact(error instanceof Error ? error.message : String(error));
		const errorReport = {
			schemaVersion: 1,
			tool: "content-import",
			mode,
			generatedAt: new Date(now()).toISOString(),
			localOnly: true,
			ok: false,
			errors: [{ code, field: "source", message }],
			counts: null,
			validation: { ok: false, errors: [{ code, field: "source", message }], warnings: [] },
		};
		if (reportPath) {
			try {
				writeReportFile(reportPath, errorReport);
			} catch (writeError) {
				stderr(`Error [REPORT_WRITE_FAILED]: ${redact(writeError.message)}\n`);
			}
		}
		stderr(`Error [${code}]: ${message}\n`);
		return EXIT_CODES.VALIDATION_ERROR;
	}

	let adapter = null;
	if (options.url) {
		try {
			const adapterOptions = {
				baseUrl: options.url,
				token,
				...(options.isolatedPort !== null ? { isolatedPort: options.isolatedPort } : {}),
			};
			adapter = deps.adapter
				? deps.adapter
				: deps.createAdapter
					? deps.createAdapter(adapterOptions)
					: createEmDashAdapter(adapterOptions);
			if (mode === "dry-run") adapter = asReadOnlyAdapter(adapter);
		} catch (error) {
			if (error instanceof ImportUsageError) {
				stderr(`Error [${error.code}]: ${error.message}\n`);
				return EXIT_CODES.USAGE_ERROR;
			}
			stderr(`Error [ADAPTER_INIT_FAILED]: ${redact(error instanceof Error ? error.message : String(error))}\n`);
			return EXIT_CODES.RUNTIME_ERROR;
		}
	}

	let execution;
	try {
		execution = await executeImport({
			dataset,
			pilot: options.pilot,
			adapter,
			mode,
		});
	} catch (error) {
		const message = redact(error instanceof Error ? error.message : String(error));
		const runtimeReport = {
			schemaVersion: 1,
			tool: "content-import",
			mode,
			generatedAt: new Date(now()).toISOString(),
			sourceRoot: dataset.sourceRoot,
			localOnly: true,
			pilot: options.pilot,
			counts: dataset.counts,
			validation: { ok: true, errors: [], warnings: [] },
			error: { code: "RUNTIME_ERROR", message },
			applySummary: { applied: false, aborted: true, abortReason: "RUNTIME_ERROR", errors: 1 },
		};
		if (reportPath) {
			try {
				writeReportFile(reportPath, runtimeReport);
			} catch (writeError) {
				stderr(`Error [REPORT_WRITE_FAILED]: ${redact(writeError.message)}\n`);
			}
		}
		stderr(`Error [RUNTIME_ERROR]: ${message}\n`);
		return EXIT_CODES.RUNTIME_ERROR;
	}

	const report = buildReport({
		dataset,
		execution,
		mode,
		tokenSource,
		reportPath,
		now,
	});

	if (reportPath) {
		try {
			writeReportFile(reportPath, report);
		} catch (error) {
			stderr(`Error [REPORT_WRITE_FAILED]: ${redact(error.message)}\n`);
			return EXIT_CODES.RUNTIME_ERROR;
		}
	}

	if (options.json) {
		stdout(`${redact(JSON.stringify(report, null, 2))}\n`);
	} else {
		stdout(redact(formatSummary(report, reportPath)));
	}

	if (!execution.validation.ok) return EXIT_CODES.VALIDATION_ERROR;
	const hasConflicts = execution.contentActions.some((action) => action.action === "conflict");
	if (hasConflicts) return EXIT_CODES.CONFLICT;
	if (mode === "apply") {
		if (execution.applySummary.aborted) return EXIT_CODES.VALIDATION_ERROR;
		if (execution.applySummary.errors > 0) return EXIT_CODES.RUNTIME_ERROR;
	}
	return EXIT_CODES.OK;
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath === path.resolve(fileURLToPath(import.meta.url))) {
	runCli(process.argv.slice(2))
		.then((code) => {
			process.exitCode = code;
		})
		.catch((error) => {
			process.stderr.write(`Fatal error: ${error instanceof Error ? error.message : String(error)}\n`);
			process.exitCode = EXIT_CODES.RUNTIME_ERROR;
		});
}

export { DEFAULT_SOURCE, HELP_TEXT, IMPORT_LOCALE };
