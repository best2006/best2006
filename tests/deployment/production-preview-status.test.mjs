import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { PROJECT_ROOT } from "./helpers.mjs";

const ASTRO_BIN = join(PROJECT_ROOT, "node_modules", "astro", "bin", "astro.mjs");
const CENTERS = ["products", "services", "solutions", "cases", "knowledge"];
const BUILD_TIMEOUT_MS = 15 * 60 * 1000;
const PREVIEW_ARTIFACT_MARKERS = [
	"PreviewBanner",
	"preview-product-a",
	"preview-service-a",
	"preview-banner",
	"预览样例",
];
const FORBIDDEN_DEFAULT_ARTIFACT_PATTERNS = [
	["PreviewBanner", /PreviewBanner/g],
	["PREVIEW_FIXTURE_ENABLED", /PREVIEW_FIXTURE_ENABLED/g],
	["preview_fixture", /preview_fixture/g],
	["preview-product-a", /preview-product-a/g],
	["preview-service-a", /preview-service-a/g],
	["preview fixture slug", /preview-(?:product|service|solution|case|knowledge)-[a-z]/g],
	["preview placeholder phone 400-000-0000", /400-000-0000/g],
	["preview placeholder phone 138-0000-0000", /138-0000-0000/g],
	["preview placeholder email", /demo@example\.com/g],
	["preview sample address", /示例地址/g],
	["preview sample label", /预览样例/g],
	["preview banner selector", /preview-banner/g],
	["PreviewVisual", /PreviewVisual/g],
	["preview-visual selector", /preview-visual/g],
	["is-preview-source marker", /is-preview-source/g],
	["commercial-card--preview marker", /commercial-card--preview/g],
	["preview fixture module", /preview-fixtures/g],
	["preview copy helper", /getPreviewCopy/g],
];
const LOCALE_PREFIXES = [
	["zh-cn", ""],
	["en", "/en"],
	["es", "/es"],
	["ru", "/ru"],
	["ar", "/ar"],
];
const VALID_ARCHIVE_PATHS = [
	"/products/category/storefront_signage/",
	"/solutions/category/commercial_space_wayfinding/",
	"/services/category/survey_design/",
	"/services/category/installation_delivery/",
	"/knowledge/category/product_selection_application/",
	"/products/tag/engineering_delivery/",
	"/cases/tag/engineering_delivery/",
	"/solutions/tag/engineering_delivery/",
	"/services/tag/engineering_delivery/",
];
const VALID_DETAIL_PATHS = [
	"/products/preview-product-a/",
	"/services/preview-service-a/",
	"/solutions/preview-solution-a/",
	"/cases/preview-case-a/",
	"/knowledge/preview-knowledge-a/",
];

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function freePort() {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			const port = typeof address === "object" && address ? address.port : 0;
			server.close((error) => (error ? reject(error) : resolve(port)));
		});
	});
}

function buildProduction() {
	if (process.env.SKIP_PRODUCTION_PREVIEW_BUILD === "1") return;
	const result = spawnSync(process.execPath, [ASTRO_BIN, "build"], {
		cwd: PROJECT_ROOT,
		encoding: "utf8",
		env: {
			...process.env,
			NO_COLOR: "1",
			FORCE_COLOR: "0",
			PUBLIC_COMMERCIAL_PREVIEW: "1",
		},
		maxBuffer: 32 * 1024 * 1024,
		timeout: BUILD_TIMEOUT_MS,
		windowsHide: true,
	});
	assert.equal(
		result.status,
		0,
		`production build failed\nSTDOUT:\n${result.stdout}\nSTDERR:\n${result.stderr}`,
	);
}

function buildProductionDefault() {
	const env = {
		...process.env,
		NO_COLOR: "1",
		FORCE_COLOR: "0",
	};
	delete env.PUBLIC_COMMERCIAL_PREVIEW;
	const result = spawnSync(process.execPath, [ASTRO_BIN, "build"], {
		cwd: PROJECT_ROOT,
		encoding: "utf8",
		env,
		maxBuffer: 32 * 1024 * 1024,
		timeout: BUILD_TIMEOUT_MS,
		windowsHide: true,
	});
	assert.equal(
		result.status,
		0,
		`default production build failed\nSTDOUT:\n${result.stdout}\nSTDERR:\n${result.stderr}`,
	);
}

function listArtifactFiles(directory) {
	const files = [];
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		const fullPath = join(directory, entry.name);
		if (entry.isDirectory()) files.push(...listArtifactFiles(fullPath));
		else files.push(fullPath);
	}
	return files.sort();
}

function readArtifactFiles() {
	const files = listArtifactFiles(join(PROJECT_ROOT, ".cloudflare", "output"));
	assert.ok(files.length > 0, "final production artifact must contain generated files");
	return files.map((file) => ({ file, content: readFileSync(file, "utf8") }));
}

function assertPreviewArtifactMarkers() {
	const combined = readArtifactFiles()
		.map(({ content }) => content)
		.join("\n");
	for (const marker of PREVIEW_ARTIFACT_MARKERS) {
		assert.ok(
			combined.includes(marker),
			`explicit preview artifact must retain ${JSON.stringify(marker)}`,
		);
	}
}

function assertDefaultArtifactIsolation() {
	const artifacts = readArtifactFiles();
	const violations = [];
	for (const [label, pattern] of FORBIDDEN_DEFAULT_ARTIFACT_PATTERNS) {
		for (const { file, content } of artifacts) {
			pattern.lastIndex = 0;
			const count = [...content.matchAll(pattern)].length;
			if (count > 0) {
				violations.push(`${label}: ${count} hit(s) in ${file}`);
			}
		}
	}
	assert.deepEqual(
		violations,
		[],
		`default production artifact still contains preview-only static content:\n${violations.join("\n")}`,
	);
}

async function waitForPreview(baseUrl, child, getLogs) {
	const deadline = Date.now() + 30_000;
	while (Date.now() < deadline) {
		if (child.exitCode !== null) {
			throw new Error(`preview exited early (${child.exitCode})\n${getLogs()}`);
		}
		try {
			await fetch(`${baseUrl}/`, { redirect: "manual" });
			return;
		} catch {
			await sleep(250);
		}
	}
	throw new Error(`preview did not become ready at ${baseUrl}\n${getLogs()}`);
}

async function stopPreview(child) {
	if (!child || child.exitCode !== null) return;
	child.kill("SIGTERM");
	await Promise.race([
		new Promise((resolve) => child.once("exit", resolve)),
		sleep(3_000),
	]);
}

test(
	"production preview stays intact and the default artifact excludes preview-only static content",
	{ timeout: BUILD_TIMEOUT_MS * 2 + 120_000 },
	async () => {
		buildProduction();
		assertPreviewArtifactMarkers();
		const port = await freePort();
		const baseUrl = `http://127.0.0.1:${port}`;
		let output = "";
		const preview = spawn(
			process.execPath,
			[
				ASTRO_BIN,
				"preview",
				"--host",
				"127.0.0.1",
				"--port",
				String(port),
				"--ignore-lock",
			],
			{
				cwd: PROJECT_ROOT,
				env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
				stdio: ["ignore", "pipe", "pipe"],
				windowsHide: true,
			},
		);
		preview.stdout.on("data", (chunk) => {
			output += chunk.toString();
		});
		preview.stderr.on("data", (chunk) => {
			output += chunk.toString();
		});

		try {
			await waitForPreview(baseUrl, preview, () => output);

			const homeResponse = await fetch(`${baseUrl}/`, { redirect: "manual" });
			assert.equal(homeResponse.status, 200, "expected 200 for preview home");
			const homeHtml = await homeResponse.text();
			assert.ok(homeHtml.includes("preview-banner"), "preview home must render PreviewBanner");
			assert.ok(homeHtml.includes("预览样例"), "preview home must render explicit preview copy");

			const invalidPaths = [];
			for (const center of CENTERS) {
				invalidPaths.push(
					`/${center}/does-not-exist/`,
					`/en/${center}/does-not-exist/`,
					`/${center}/category/does-not-exist/`,
					`/en/${center}/category/does-not-exist/`,
					`/${center}/tag/does-not-exist/`,
					`/en/${center}/tag/does-not-exist/`,
				);
			}
			invalidPaths.push(
				"/posts/does-not-exist/",
				"/category/does-not-exist/",
				"/definitely-missing/",
				"/services/category/does_not_exist/",
				"/en/services/category/does_not_exist/",
				"/es/services/category/does_not_exist/",
				"/services/category/survey__design/",
				"/services/category/-survey_design/",
				"/services/category/survey%2Fdesign/",
				"/services/category/survey%5Cdesign/",
				"/products/01ARZ3NDEKTSV4RRFFQ69G5FAV/",
			);

			for (const path of invalidPaths) {
				const response = await fetch(`${baseUrl}${path}`, { redirect: "manual" });
				assert.equal(response.status, 404, `expected real 404 for ${path}`);
			}

			for (const archivePath of VALID_ARCHIVE_PATHS) {
				for (const [locale, prefix] of LOCALE_PREFIXES) {
					const requestPath = `${prefix}${archivePath}`;
					const response = await fetch(`${baseUrl}${requestPath}`, {
						redirect: "manual",
					});
					assert.equal(
						response.status,
						200,
						`expected 200 for valid ${locale} archive ${requestPath}`,
					);
					const html = await response.text();
					assert.ok(
						html.includes("commercial-list-page"),
						`${requestPath} must render the valid archive page`,
					);
				}
			}

			for (const detailPath of VALID_DETAIL_PATHS) {
				for (const [locale, prefix] of LOCALE_PREFIXES) {
					const requestPath = `${prefix}${detailPath}`;
					const response = await fetch(`${baseUrl}${requestPath}`, {
						redirect: "manual",
					});
					assert.equal(
						response.status,
						200,
						`expected 200 for valid ${locale} detail ${requestPath}`,
					);
					const detailHtml = await response.text();
					assert.ok(
						detailHtml.includes("preview-banner"),
						`${requestPath} must render PreviewBanner`,
					);
					assert.ok(
						detailHtml.includes(detailPath),
						`${requestPath} must render the preview fixture slug`,
					);
				}
			}

			for (const center of CENTERS) {
				for (const [locale, prefix] of LOCALE_PREFIXES) {
					const listPath = `${prefix}/${center}/`;
					const listResponse = await fetch(`${baseUrl}${listPath}`, {
						redirect: "manual",
					});
					assert.equal(
						listResponse.status,
						200,
						`expected 200 for valid ${locale} list ${listPath}`,
					);
					const listHtml = await listResponse.text();
					assert.ok(
						listHtml.includes("commercial-list-page"),
						`${listPath} must render the valid list page`,
					);
				}
			}
		} finally {
			await stopPreview(preview);
		}

		buildProductionDefault();
		assertDefaultArtifactIsolation();
	},
);
