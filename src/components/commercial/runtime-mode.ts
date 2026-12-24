/**
 * Runtime mode flags for public rendering. The opt-in sample mode remains
 * disabled unless an isolated development environment explicitly enables it.
 */
// Node-based source contract tests import TypeScript without Vite's env shim.
const runtimeMeta = import.meta as unknown as {
	env?: Record<string, string | undefined>;
};
if (runtimeMeta.env === undefined) runtimeMeta.env = {};

export const PREVIEW_FIXTURE_ENABLED =
	import.meta.env.PUBLIC_COMMERCIAL_PREVIEW === "1";

// Source-level contract tests import TypeScript directly without Vite's
// injected MODE. In an Astro/Vite build this folds to false, so the explicit
// sample argument remains available only to Node contract tests.
export const PREVIEW_SOURCE_OVERRIDE_ENABLED =
	typeof import.meta.env.MODE === "undefined";
