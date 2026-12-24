import { fileURLToPath } from "node:url";
import type { EmDashConfig } from "emdash/astro";

import {
	ADVERTISING_GOVERNANCE_PLUGIN_ID,
	ADVERTISING_GOVERNANCE_PLUGIN_VERSION,
} from "../../plugins/advertising-governance/index.ts";

type NativePluginDescriptor = NonNullable<EmDashConfig["plugins"]>[number];

const DEFAULT_HOST_ENTRYPOINT = fileURLToPath(
	new URL("./plugin-entry.ts", import.meta.url),
).replaceAll("\\", "/");

export const ADVERTISING_GOVERNANCE_HOST_ENTRYPOINT = DEFAULT_HOST_ENTRYPOINT;

export function createAdvertisingGovernanceHostDescriptor(
	entrypoint: string = DEFAULT_HOST_ENTRYPOINT,
): NativePluginDescriptor {
	return {
		id: ADVERTISING_GOVERNANCE_PLUGIN_ID,
		displayName: "Advertising Governance",
		description:
			"Trusted native publish policy, Project ACL, private evidence access, and audit integration.",
		version: ADVERTISING_GOVERNANCE_PLUGIN_VERSION,
		format: "native",
		entrypoint,
		options: { publishPolicyEnabled: false },
	};
}
