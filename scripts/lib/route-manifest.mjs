import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
	canonicalJson,
	isPathInside,
	issue,
	isRecord,
	jsonText,
	readTextIfExists,
	sha256Tagged,
	summarizeIssues,
	writeFileAtomic,
} from "./common.mjs";
import {
	FORMAL_MODULE_IDS,
	PUBLIC_COLLECTION_IDS,
	loadPackContext,
	validatePackDirectory,
} from "./pack-validator.mjs";
import {
	REQUIRED_FORBIDDEN_PATTERNS,
	buildContentRouteEntries,
	evaluateRouteAgainstPolicy,
	validateGeneratedRoutes,
} from "./route-policy.mjs";

export const ROUTE_SKELETON_MARKER = "CANDIDATE ROUTE SKELETON — AUTO-GENERATED";

function buildInvalidPaths(routesDoc, reservedRoutes, issues) {
	const probes = new Map();
	for (const forbidden of routesDoc.forbiddenRoutePatterns ?? []) {
		if (isRecord(forbidden) && typeof forbidden.pattern === "string") {
			probes.set(forbidden.pattern, forbidden.reason ?? "forbidden route pattern");
		}
	}
	for (const forbidden of REQUIRED_FORBIDDEN_PATTERNS) {
		if (!probes.has(forbidden)) probes.set(forbidden, "mandatory forbidden route pattern");
	}
	for (const reserved of reservedRoutes) {
		if (!reserved.includes("*")) probes.set(reserved, "Starter/system reserved route");
	}
	for (const probe of ["/projects/example", "/[...path]", "/[[...slug]]", "/_emdash/admin"]) {
		if (!probes.has(probe)) probes.set(probe, "negative path probe");
	}

	const invalidPaths = [];
	for (const [path, declaredReason] of probes) {
		const evaluation = evaluateRouteAgainstPolicy(path, reservedRoutes);
		if (evaluation.ok) {
			issues.push(
				issue(
					"NEGATIVE_ROUTE_PROBE_ALLOWED",
					path,
					"negative route probe must be rejected by policy",
				),
			);
			continue;
		}
		invalidPaths.push({
			path,
			allowed: false,
			code: evaluation.code,
			reason: declaredReason,
			detail: evaluation.message,
			reservedMatch: evaluation.reservedMatch,
		});
	}
	return invalidPaths;
}

function buildReservedRouteChecks(routesDoc, reservedRoutes, issues) {
	const checks = [];
	for (const route of reservedRoutes) {
		const evaluation = evaluateRouteAgainstPolicy(route, reservedRoutes);
		if (evaluation.ok) {
			issues.push(
				issue(
					"RESERVED_ROUTE_NOT_REJECTED",
					route,
					"reserved routes must not be assignable to industry content",
				),
			);
		}
		checks.push({
			route,
			reserved: true,
			industryUseAllowed: false,
			rejectionCode: evaluation.code,
			message: evaluation.message,
		});
	}
	return checks;
}

function buildProjectNonPublicCheck(pack, context, routesDoc, acceptedRoutes, issues) {
	const projectType = (pack.contentTypes ?? []).find((entry) => entry?.id === "projects");
	const projectDoc = context.documents.get(projectType?.file ?? "content-types/projects.json");
	const projectCenter = (pack.contentCenters ?? []).find(
		(entry) => entry?.id === "projects" || entry?.collection === "projects",
	);
	const projectRoutes = acceptedRoutes.filter(
		(entry) =>
			entry.collection === "projects" ||
			entry.canonicalRoute === "/projects" ||
			entry.canonicalRoute?.startsWith("/projects/"),
	);
	const componentMapping = context.documents.get("mappings/components.json");
	const projectInternal = (componentMapping?.internalCollections ?? []).find(
		(entry) => entry?.collection === "projects",
	);
	const checks = {
		manifestPublicFalse: projectType?.public === false,
		manifestRoutableFalse: projectType?.routable === false,
		manifestUrlPatternNull: projectType?.urlPattern === null,
		collectionRoutableFalse: projectDoc?.collection?.routable === false,
		collectionUrlPatternAbsent: projectDoc?.collection?.urlPattern === undefined,
		publicRouteFalse: projectDoc?.governance?.publicRoute === false,
		publicSearchFalse: projectDoc?.governance?.publicSearch === false,
		publicSitemapFalse: projectDoc?.governance?.publicSitemap === false,
		publicReferenceResolutionFalse:
			projectDoc?.governance?.publicReferenceResolution === false,
		noContentCenter: projectCenter === undefined,
		projectRoutesEmpty:
			Array.isArray(routesDoc.projectRoutes) && routesDoc.projectRoutes.length === 0,
		noGeneratedProjectRoute: projectRoutes.length === 0,
		noEntityComponentMapping:
			projectInternal?.publicComponent === null && projectInternal?.templates === null,
	};
	const allPassed = Object.values(checks).every(Boolean);
	if (!allPassed) {
		for (const [name, passed] of Object.entries(checks)) {
			if (!passed) {
				issues.push(
					issue(
						"PROJECT_NON_PUBLIC_CHECK_FAILED",
						"projects",
						`project non-public invariant failed: ${name}`,
					),
				);
			}
		}
	}
	return {
		collection: "projects",
		public: false,
		routable: false,
		publicRoute: null,
		hasContentCenter: projectCenter !== undefined,
		declaredProjectRoutes: routesDoc.projectRoutes ?? [],
		generatedProjectRoutes: projectRoutes.map((entry) => entry.route),
		checks,
		allPassed,
	};
}

function buildDemoModuleKeyCheck(pack, context, entries, issues) {
	const manifestModules = (pack.modules ?? []).map((module) => ({
		code: module?.code,
		id: module?.id,
	}));
	const formalIds = manifestModules.map((module) => module.id);
	const migrationDoc = context.documents.get("migrations/module-key-aliases.json");
	const legacyAliases = isRecord(migrationDoc?.aliases) ? { ...migrationDoc.aliases } : {};
	const legacyKeys = Object.keys(legacyAliases);
	const enumsDoc = context.documents.get("dictionaries/enums.json");
	const primaryModuleOptions =
		enumsDoc?.enums
			?.find((entry) => entry?.id === "primary_module")
			?.options?.map((option) => option?.code) ?? [];
	const contentOriginOptions =
		enumsDoc?.enums
			?.find((entry) => entry?.id === "content_origin")
			?.options?.map((option) => option?.code) ?? [];
	const legacyInCenters = [];
	for (const center of pack.contentCenters ?? []) {
		const doc = context.documents.get(center.file);
		for (const moduleId of doc?.moduleIds ?? []) {
			if (legacyKeys.includes(moduleId)) {
				legacyInCenters.push({ center: center.id, moduleId });
			}
		}
	}
	const checks = {
		manifestMatchesExpected: isDeepStrictEqual(formalIds, [...FORMAL_MODULE_IDS]),
		manifestHasNoLegacyKeys: formalIds.every((id) => !legacyKeys.includes(id)),
		primaryModuleEnumMatches: isDeepStrictEqual(primaryModuleOptions, [
			"general",
			...FORMAL_MODULE_IDS,
		]),
		primaryModuleEnumHasNoLegacyKeys: primaryModuleOptions.every(
			(id) => id === "general" || !legacyKeys.includes(id),
		),
		contentOriginEnumPresent:
			isDeepStrictEqual(contentOriginOptions, [
				"enterprise_authored",
				"ai_assisted_draft",
				"template_draft",
				"demo_draft",
			]),
		centersUseFormalKeysOnly: legacyInCenters.length === 0,
	};
	const valid = Object.values(checks).every(Boolean);
	if (!valid) {
		issues.push(
			issue(
				"DEMO_MODULE_KEY_CHECK_FAILED",
				"modules",
				`DEMO module key invariants failed: ${Object.entries(checks)
					.filter(([, passed]) => !passed)
					.map(([name]) => name)
					.join(", ")}`,
			),
		);
	}
	return {
		expectedFormalKeys: [...FORMAL_MODULE_IDS],
		manifestModules,
		legacyAliases,
		primaryModuleOptions,
		contentOriginOptions,
		legacyKeysInFormalInterfaces: legacyInCenters,
		checks,
		valid,
	};
}

export function buildRoutesManifestFromContext(rootDirectory, context) {
	const root = resolve(rootDirectory);
	const pack = context.pack;
	const routesDoc = context.documents.get("mappings/routes.json");
	const reservedRoutes = Array.isArray(routesDoc?.reservedSystemRoutes)
		? routesDoc.reservedSystemRoutes
		: [];
	const centerDocs = (pack.contentCenters ?? []).map((center) =>
		context.documents.get(center.file),
	);
	const entries = buildContentRouteEntries(centerDocs);
	const issues = [];
	const accepted = validateGeneratedRoutes(entries, reservedRoutes, issues);

	const candidateRoot = join(root, "infra", "generated", "routes");
	const caseInsensitiveFiles = new Set();
	for (const entry of accepted) {
		if (!entry.file) {
			issues.push(
				issue(
					"ROUTE_OUTPUT_FILE_UNRESOLVED",
					entry.route,
					"explicit route could not be mapped to a candidate file",
				),
			);
			continue;
		}
		if (!isPathInside(candidateRoot, resolve(candidateRoot, entry.file))) {
			issues.push(
				issue(
					"ROUTE_OUTPUT_PATH_ESCAPE",
					entry.file,
					"candidate route path escapes infra/generated/routes",
				),
			);
		}
		const normalizedLower = entry.file.toLowerCase();
		if (caseInsensitiveFiles.has(normalizedLower)) {
			issues.push(
				issue(
					"CASE_INSENSITIVE_ROUTE_FILE_CONFLICT",
					entry.file,
					"candidate route file collides on case-insensitive filesystems",
				),
			);
		}
		caseInsensitiveFiles.add(normalizedLower);
	}

	const invalidPaths = buildInvalidPaths(routesDoc, reservedRoutes, issues);
	const reservedRouteChecks = buildReservedRouteChecks(routesDoc, reservedRoutes, issues);
	const projectNonPublic = buildProjectNonPublicCheck(
		pack,
		context,
		routesDoc,
		accepted,
		issues,
	);
	const demoModuleKeys = buildDemoModuleKeyCheck(pack, context, accepted, issues);

	const explicitRoutes = accepted.map((entry) => ({
		route: entry.route,
		canonicalRoute: entry.canonicalRoute,
		center: entry.center,
		collection: entry.collection,
		kind: entry.kind,
		template: entry.template,
		...(entry.taxonomy ? { taxonomy: entry.taxonomy } : {}),
		...(entry.kind === "taxonomy"
			? {
					indexable: entry.indexable,
					noindexByDefault: entry.noindexByDefault,
				}
			: {}),
		targetFile: `src/pages/${entry.file}`,
		candidateFile: `infra/generated/routes/${entry.file}`,
		targetOwner: "FE-01",
		runtime: false,
	}));

	const manifest = {
		schemaVersion: 1,
		generator: "scripts/generate-content-routes.mjs",
		scope: "Backend content-centers route plan and non-runtime candidate skeletons only",
		ownership: {
			runtimePages: "src/pages/** is owned by FE-01 and is never written by VER-01",
			verOwnerOutputs: [
				"src/industry/routes.manifest.json",
				"infra/generated/routes/**",
			],
		},
		packId: pack.id,
		packVersion: pack.version,
		manifestHash: context.manifestHash,
		routesDigest: sha256Tagged(
			canonicalJson(
				explicitRoutes.map(({ route, canonicalRoute, center, kind, template }) => ({
					route,
					canonicalRoute,
					center,
					kind,
					template,
				})),
			),
		),
		validPaths: explicitRoutes.map((entry) => entry.route),
		invalidPaths,
		reservedSystemRoutes: [...reservedRoutes],
		reservedRouteChecks,
		projectNonPublic,
		demoModuleKeys,
		explicitRoutes,
		checks: {
			valid: issues.length === 0,
			routeCount: explicitRoutes.length,
			catchAllRoutes: [],
			projectRoutes: [],
			routeConflicts: [],
			conflicts: summarizeIssues(issues),
		},
		conflicts: summarizeIssues(issues),
		warnings: [],
	};
	return { manifest, accepted, issues, candidateRoot };
}

export function renderRouteCandidate(entry) {
	const attrs = [
		`  data-route-skeleton="${entry.center}:${entry.kind}"`,
		`  data-route="${entry.route}"`,
		`  data-template-contract="${entry.template}"`,
		`  data-public-policy="published-and-public-only"`,
	];
	if (entry.kind === "taxonomy") {
		attrs.push(`  data-taxonomy="${entry.taxonomy}"`);
		attrs.push(`  data-noindex-default="${entry.noindexByDefault === true ? "true" : "false"}"`);
	}
	const lines = [
		"---",
		"/**",
		` * ${ROUTE_SKELETON_MARKER}`,
		" *",
		" * Generator: scripts/generate-content-routes.mjs",
		` * Candidate file: infra/generated/routes/${entry.file}`,
		` * FE-01 target: src/pages/${entry.file}`,
		` * Route: ${entry.route}`,
		` * Content center: ${entry.center}`,
		` * Route kind: ${entry.kind}`,
		` * Template contract: ${entry.template}`,
		...(entry.taxonomy ? [` * Taxonomy: ${entry.taxonomy}`] : []),
		" *",
		" * This file is a candidate skeleton only. It is outside src/pages/** and is",
		" * never routed or executed by Astro. FE-01 owns the actual runtime page.",
		" */",
		"export const prerender = false;",
		"---",
		"",
		"<section",
		...attrs,
		">",
		`  <!-- FE-01 implementation target: src/pages/${entry.file}. Connect the generic ${entry.template} contract. -->`,
		"</section>",
		"",
	];
	return lines.join("\n");
}

export function generateContentRoutesFromRoot(rootDirectory, options = {}) {
	const root = resolve(rootDirectory);
	const packDir = join(root, "industry-packs", "advertising");
	const packValidation = validatePackDirectory(packDir);
	const manifestPath = join(root, "src", "industry", "routes.manifest.json");
	const manifestRelative = "src/industry/routes.manifest.json";
	if (!packValidation.valid) {
		return {
			valid: false,
			inSync: false,
			written: false,
			manifestPath: manifestRelative,
			candidateRoot: "infra/generated/routes",
			routeCount: 0,
			validPaths: [],
			invalidPaths: [],
			errors: packValidation.errors,
			conflicts: packValidation.conflicts,
			warnings: packValidation.warningMessages,
			changed: { manifest: false, candidates: [] },
		};
	}
	const context = loadPackContext(packDir);
	const built = buildRoutesManifestFromContext(root, context);
	const errors = [...built.issues];
	const warnings = [];
	if (errors.length > 0) {
		return {
			valid: false,
			inSync: false,
			written: false,
			manifestPath: manifestRelative,
			candidateRoot: "infra/generated/routes",
			routeCount: built.accepted.length,
			validPaths: built.accepted.map((entry) => entry.route),
			invalidPaths: built.manifest.invalidPaths,
			errors,
			conflicts: summarizeIssues(errors),
			warnings,
			changed: { manifest: false, candidates: [] },
		};
	}

	const manifestText = jsonText(built.manifest);
	const currentManifest = readTextIfExists(manifestPath);
	const manifestChanged = currentManifest !== manifestText;
	const candidateChanges = [];
	let changedCandidateCount = 0;
	for (const entry of built.accepted) {
		const outputPath = resolve(built.candidateRoot, entry.file);
		if (!isPathInside(built.candidateRoot, outputPath)) {
			errors.push(
				issue("ROUTE_OUTPUT_PATH_ESCAPE", entry.file, "candidate path escapes owned output directory"),
			);
			continue;
		}
		const desired = renderRouteCandidate(entry);
		const current = existsSync(outputPath) ? readTextIfExists(outputPath) : null;
		if (current === desired) {
			candidateChanges.push({ entry, outputPath, desired, state: "unchanged" });
			continue;
		}
		if (current === null) {
			candidateChanges.push({ entry, outputPath, desired, state: "missing" });
			changedCandidateCount += 1;
			continue;
		}
		if (current.includes(ROUTE_SKELETON_MARKER)) {
			candidateChanges.push({ entry, outputPath, desired, state: "managed-stale" });
			changedCandidateCount += 1;
			continue;
		}
		candidateChanges.push({ entry, outputPath, desired, state: "unmanaged" });
	}

	if (errors.length > 0) {
		return {
			valid: false,
			inSync: false,
			written: false,
			manifestPath: manifestRelative,
			candidateRoot: "infra/generated/routes",
			routeCount: built.accepted.length,
			validPaths: built.manifest.validPaths,
			invalidPaths: built.manifest.invalidPaths,
			errors,
			conflicts: summarizeIssues(errors),
			warnings,
			changed: { manifest: false, candidates: [] },
		};
	}

	if (options.check) {
		if (manifestChanged) {
			errors.push(
				issue(
					"ROUTE_MANIFEST_STALE",
					manifestRelative,
					currentManifest === null ? "manifest is missing" : "manifest differs from generated output",
				),
			);
		}
		for (const change of candidateChanges) {
			if (change.state === "unchanged") continue;
			errors.push(
				issue(
					"CANDIDATE_ROUTE_STALE",
					`infra/generated/routes/${change.entry.file}`,
					`candidate is ${change.state}`,
				),
			);
		}
		return {
			valid: errors.length === 0,
			inSync: errors.length === 0,
			written: false,
			manifestPath: manifestRelative,
			candidateRoot: "infra/generated/routes",
			routeCount: built.accepted.length,
			validPaths: built.manifest.validPaths,
			invalidPaths: built.manifest.invalidPaths,
			errors,
			conflicts: summarizeIssues(errors),
			warnings,
			changed: { manifest: manifestChanged, candidates: candidateChanges.filter((c) => c.state !== "unchanged").map((c) => c.entry.file) },
		};
	}

	for (const change of candidateChanges) {
		if (change.state === "unmanaged") {
			warnings.push(
				issue(
					"UNMANAGED_CANDIDATE_PRESERVED",
					`infra/generated/routes/${change.entry.file}`,
					"existing file lacks the generated marker and was preserved without modification",
				),
			);
		}
	}
	let written = false;
	if (manifestChanged) {
		writeFileAtomic(manifestPath, manifestText);
		written = true;
	}
	for (const change of candidateChanges) {
		if (change.state === "missing" || change.state === "managed-stale") {
			writeFileAtomic(change.outputPath, change.desired);
			written = true;
		}
	}
	return {
		valid: true,
		inSync: !manifestChanged && changedCandidateCount === 0,
		written,
		manifestPath: manifestRelative,
		candidateRoot: "infra/generated/routes",
		routeCount: built.accepted.length,
		validPaths: built.manifest.validPaths,
		invalidPaths: built.manifest.invalidPaths,
		errors: [],
		conflicts: [],
		warnings,
		counts: {
			manifestWritten: manifestChanged,
			candidateWritten: candidateChanges.filter(
				(change) => change.state === "missing" || change.state === "managed-stale",
			).length,
			candidateUnchanged: candidateChanges.filter((change) => change.state === "unchanged").length,
			candidatePreserved: candidateChanges.filter((change) => change.state === "unmanaged").length,
		},
		changed: {
			manifest: manifestChanged,
			candidates: candidateChanges
				.filter((change) => change.state === "missing" || change.state === "managed-stale")
				.map((change) => change.entry.file),
		},
	};
}
