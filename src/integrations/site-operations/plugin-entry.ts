import { getDb } from "emdash/runtime";

import {
	createPlugin as createSiteOperationsPlugin,
	type SiteOperationsPluginOptions,
} from "../../plugins/site-operations/index.ts";
import { putPrivateEvidence } from "./private-evidence-backend.ts";
import { createSiteOperationsRepository } from "./repository.ts";

type HostDb = Awaited<ReturnType<typeof getDb>>;
type GetHostDb = () => Promise<HostDb> | HostDb;

export interface SiteOperationsHostPluginDependencies {
	/**
	 * Request-scoped database resolver. Defaults to EmDash's runtime `getDb()`,
	 * resolved lazily inside each route call.
	 */
	readonly getDb?: GetHostDb;
	readonly repositoryFactory?: SiteOperationsPluginOptions["repositoryFactory"];
	readonly privateEvidenceWriter?: SiteOperationsPluginOptions["privateEvidenceWriter"];
	readonly now?: () => Date;
	readonly randomId?: () => string;
}

/**
 * Host-owned native plugin factory for site operations.
 *
 * EmDash serializes native descriptor options with JSON.stringify, so function
 * ports cannot be supplied through astro.config.mjs. This descriptor entry
 * injects the D1/SQLite-backed site-operations repository and the private
 * evidence blob writer in process.
 */
export function createSiteOperationsHostPlugin(
	dependencies: SiteOperationsHostPluginDependencies = {},
) {
	const resolveDb: GetHostDb = dependencies.getDb ?? getDb;
	const repositoryFactory: NonNullable<SiteOperationsPluginOptions["repositoryFactory"]> =
		dependencies.repositoryFactory ??
		(async () => createSiteOperationsRepository(await resolveDb()));
	const privateEvidenceWriter: NonNullable<
		SiteOperationsPluginOptions["privateEvidenceWriter"]
	> =
		dependencies.privateEvidenceWriter ??
		(async (input) => putPrivateEvidence(await resolveDb(), input));

	return createSiteOperationsPlugin({
		repositoryFactory,
		privateEvidenceWriter,
		...(dependencies.now ? { now: dependencies.now } : {}),
		...(dependencies.randomId ? { randomId: dependencies.randomId } : {}),
	});
}

export function createPlugin(_options: Record<string, never> = {}) {
	return createSiteOperationsHostPlugin();
}
