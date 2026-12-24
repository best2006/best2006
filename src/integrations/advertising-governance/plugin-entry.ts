import { createPlugin as createGovernancePlugin } from "../../plugins/advertising-governance/index.ts";
import type { PrivateEvidenceBackend } from "../../plugins/advertising-governance/index.ts";
import { createD1PrivateEvidenceBackend } from "../site-operations/private-evidence-backend.ts";
import {
	createHostProjectCaseRelationResolver,
	type HostProjectCaseRelationDependencies,
} from "./project-case-relation-adapter.ts";
import { createHostProjectAccessRepository } from "./project-access-repository.ts";

export interface AdvertisingGovernanceHostPluginDependencies
	extends HostProjectCaseRelationDependencies {
	/**
	 * Optional private evidence backend override for tests or an external
	 * private store. Defaults to the chunked D1/SQLite plugin-storage backend.
	 */
	readonly privateEvidenceBackend?: PrivateEvidenceBackend;
	/** Owner-operated sites can disable the publish/schedule/save review policy. */
	readonly publishPolicyEnabled?: boolean;
}

/**
 * Host-owned native plugin factory.
 *
 * EmDash serializes native descriptor options with JSON.stringify, so function
 * ports cannot be supplied through astro.config.mjs. This module is the
 * descriptor entrypoint and injects the trusted host relation resolver, the
 * D1-backed Project access repository, and the independent private evidence
 * blob backend in process.
 */
export function createAdvertisingGovernanceHostPlugin(
	dependencies: AdvertisingGovernanceHostPluginDependencies = {},
) {
	return createGovernancePlugin({
		...(dependencies.publishPolicyEnabled !== undefined
			? { publishPolicyEnabled: dependencies.publishPolicyEnabled }
			: {}),
		projectCaseRelationResolver: createHostProjectCaseRelationResolver(dependencies),
		projectAccessRepository: createHostProjectAccessRepository({
			...(dependencies.getDb ? { getDb: dependencies.getDb } : {}),
		}),
		privateEvidenceBackend:
			dependencies.privateEvidenceBackend ??
			createD1PrivateEvidenceBackend({
				...(dependencies.getDb ? { getDb: dependencies.getDb } : {}),
			}),
	});
}

export function createPlugin(options: { publishPolicyEnabled?: boolean } = {}) {
	return createAdvertisingGovernanceHostPlugin({
		...(options.publishPolicyEnabled !== undefined
			? { publishPolicyEnabled: options.publishPolicyEnabled }
			: {}),
	});
}
