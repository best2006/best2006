import { fileURLToPath } from "node:url";
import type { EmDashConfig } from "emdash/astro";

import {
	SITE_OPERATIONS_PLUGIN_ID,
	SITE_OPERATIONS_PLUGIN_VERSION,
} from "../../plugins/site-operations/index.ts";

type NativePluginDescriptor = NonNullable<EmDashConfig["plugins"]>[number];

const DEFAULT_HOST_ENTRYPOINT = fileURLToPath(
	new URL("./plugin-entry.ts", import.meta.url),
).replaceAll("\\", "/");

export const SITE_OPERATIONS_HOST_ENTRYPOINT = DEFAULT_HOST_ENTRYPOINT;

export function createSiteOperationsHostDescriptor(
	entrypoint: string = DEFAULT_HOST_ENTRYPOINT,
): NativePluginDescriptor {
	return {
		id: SITE_OPERATIONS_PLUGIN_ID,
		displayName: "Site Operations",
		description:
			"Controlled site and enterprise draft initialization, inquiry operations, operation audit runs, and private evidence upload.",
		version: SITE_OPERATIONS_PLUGIN_VERSION,
		format: "native",
		entrypoint,
	};
}
