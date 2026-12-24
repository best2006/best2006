import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const testsDir = dirname(fileURLToPath(import.meta.url));

/** `industry-packs/advertising` */
export const PACK_DIR = resolve(testsDir, "..");
/** Project root (`multi-industry-theme`) */
export const PROJECT_ROOT = resolve(PACK_DIR, "..", "..");

export function readJsonFromProject(relativePath) {
	return JSON.parse(readFileSync(resolve(PROJECT_ROOT, relativePath), "utf8"));
}

export function readPackJson(relativePath) {
	return readJsonFromProject(`industry-packs/advertising/${relativePath}`);
}

export function packFileExists(relativePath) {
	return existsSync(resolve(PACK_DIR, relativePath));
}

export const pack = readPackJson("pack.json");
export const fragment = readPackJson("seed.fragment.json");

export function collection(slug) {
	const found = fragment.collections.find((item) => item.slug === slug);
	if (!found) throw new Error(`Missing collection: ${slug}`);
	return found;
}

export function field(slug, fieldSlug) {
	const found = collection(slug).fields.find((item) => item.slug === fieldSlug);
	if (!found) throw new Error(`Missing field: ${slug}.${fieldSlug}`);
	return found;
}

export const EXPECTED_COLLECTIONS = [
	"products",
	"projects",
	"cases",
	"solutions",
	"services",
	"knowledge",
];

export const EXPECTED_MODULES = [
	{ code: "P01", id: "storefront", type: "core" },
	{ code: "P02", id: "letters", type: "core" },
	{ code: "P03", id: "lightbox", type: "core" },
	{ code: "P04", id: "wayfinding", type: "core" },
	{ code: "P05", id: "facility", type: "conditional" },
	{ code: "P06", id: "printing", type: "core" },
	{ code: "P07", id: "landscape", type: "optional" },
	{ code: "P08", id: "metal", type: "conditional" },
	{ code: "P09", id: "display", type: "optional" },
	{ code: "P10", id: "site-pack", type: "core" },
];
