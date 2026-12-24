import { Buffer } from "node:buffer";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parse, transform } from "@astrojs/compiler-rs";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { projectPath, readText } from "./helpers.mjs";

export function parseAstro(relativePath) {
	const source = readText(relativePath);
	const parsed = parse(source);
	const errors = parsed.diagnostics.filter((diagnostic) => diagnostic.severity === "error");
	if (errors.length > 0) {
		throw new Error(`${relativePath} has Astro parse errors: ${JSON.stringify(errors)}`);
	}
	return { ast: parsed.ast, source, relativePath };
}

function isElement(node) {
	return node?.type === "JSXElement";
}

function visitAst(node, ancestors, callback) {
	if (!node || typeof node !== "object") return;
	const element = isElement(node) ? node : null;
	if (element) callback({ element, ancestors });
	const nextAncestors = element ? [...ancestors, node] : ancestors;
	for (const value of Object.values(node)) {
		if (Array.isArray(value)) {
			for (const child of value) visitAst(child, nextAncestors, callback);
		} else if (value && typeof value === "object") {
			visitAst(value, nextAncestors, callback);
		}
	}
}

export function elementName(element) {
	const name = element.openingElement?.name;
	return name?.type === "JSXIdentifier" ? name.name : null;
}

export function elementAttribute(element, name) {
	return (
		element.openingElement?.attributes?.find(
			(attribute) =>
				attribute.type === "JSXAttribute" &&
				attribute.name?.type === "JSXIdentifier" &&
				attribute.name.name === name,
		) ?? null
	);
}

export function elements(parsed) {
	const output = [];
	visitAst(parsed.ast, [], (entry) => output.push(entry));
	return output;
}

export function elementsNamed(parsed, name) {
	return elements(parsed).filter(({ element }) => elementName(element) === name);
}

export function expressionSource(parsed, attribute) {
	const value = attribute?.value;
	if (!value || typeof value.start !== "number" || typeof value.end !== "number") return "";
	return parsed.source.slice(value.start, value.end);
}

export function nodeSource(parsed, node) {
	if (!node || typeof node.start !== "number" || typeof node.end !== "number") return "";
	return parsed.source.slice(node.start, node.end);
}

export function astNodes(parsed, type) {
	const output = [];
	const visit = (node) => {
		if (!node || typeof node !== "object") return;
		if (node.type === type) output.push(node);
		for (const value of Object.values(node)) {
			if (Array.isArray(value)) {
				for (const child of value) visit(child);
			} else if (value && typeof value === "object") {
				visit(value);
			}
		}
	};
	visit(parsed.ast);
	return output;
}

export function nodeContains(outer, inner) {
	return (
		typeof outer?.start === "number" &&
		typeof outer?.end === "number" &&
		typeof inner?.start === "number" &&
		typeof inner?.end === "number" &&
		outer.start <= inner.start &&
		inner.end <= outer.end
	);
}

export function classIncludes(parsed, element, className) {
	const tokens = [];
	const staticClass = elementAttribute(element, "class");
	if (staticClass?.value?.type === "Literal") {
		tokens.push(...String(staticClass.value.value).split(/\s+/));
	}
	const listClass = elementAttribute(element, "class:list");
	const listSource = expressionSource(parsed, listClass);
	for (const match of listSource.matchAll(/["']([^"']+)["']/g)) {
		tokens.push(...match[1].split(/\s+/));
	}
	return tokens.filter(Boolean).includes(className);
}

export function hasLanguageAttributes(element) {
	return Boolean(elementAttribute(element, "lang") || elementAttribute(element, "dir"));
}

export function hasAttributedAncestor(entry, attributeNames = ["lang", "dir"]) {
	return entry.ancestors.some((ancestor) =>
		attributeNames.some((name) => elementAttribute(ancestor, name)),
	);
}

export function variableInitializerSource(parsed, name) {
	let initializer = null;
	const visit = (node) => {
		if (!node || typeof node !== "object" || initializer !== null) return;
		if (node.type === "VariableDeclarator" && node.id?.type === "Identifier" && node.id.name === name) {
			if (typeof node.init?.start === "number" && typeof node.init?.end === "number") {
				initializer = parsed.source.slice(node.init.start, node.init.end);
				return;
			}
		}
		for (const value of Object.values(node)) {
			if (Array.isArray(value)) {
				for (const child of value) visit(child);
			} else if (value && typeof value === "object") {
				visit(value);
			}
		}
	};
	visit(parsed.ast);
	return initializer;
}

let containerPromise;

async function getContainer() {
	containerPromise ??= AstroContainer.create();
	return containerPromise;
}

/**
 * Compile and render an isolated Astro component with the installed Astro
 * runtime. This is for presentational components without relative component
 * imports; page-level relationships are verified structurally with parseAstro.
 */
export async function renderAstroComponent(relativePath, props) {
	const source = readText(relativePath);
	const runtimeUrl = import.meta.resolve("astro/runtime/server/index.js");
	const shimSource = [
		`export { render, createAstro, createComponent, maybeRenderHead, addAttribute, renderScript } from ${JSON.stringify(runtimeUrl)};`,
		"export const createMetadata = (_name, metadata) => metadata;",
	].join("\n");
	const shimUrl = `data:text/javascript;base64,${Buffer.from(shimSource).toString("base64")}`;
	const filename = projectPath(relativePath);
	const compiled = transform(source, {
		filename,
		internalURL: shimUrl,
		resolvePath: (specifier) =>
			specifier.startsWith(".")
				? pathToFileURL(resolve(dirname(filename), specifier)).href
				: specifier,
	});
	const errors = compiled.diagnostics.filter((diagnostic) => diagnostic.severity === "error");
	if (errors.length > 0) {
		throw new Error(`${relativePath} failed Astro compilation: ${JSON.stringify(errors)}`);
	}
	const baseDirectory = dirname(filename);
	const rewrittenCode = compiled.code.replace(
		/(\bfrom\s+["'])(\.[^"']+)(["'])/g,
		(_match, prefix, specifier, suffix) =>
			`${prefix}${pathToFileURL(resolve(baseDirectory, specifier)).href}${suffix}`,
	);
	const moduleUrl = `data:text/javascript;base64,${Buffer.from(rewrittenCode).toString("base64")}`;
	const componentModule = await import(moduleUrl);
	const container = await getContainer();
	return container.renderToString(componentModule.default, { props });
}

export function openingTag(html, name) {
	const match = html.match(new RegExp(`<${name}\\b[^>]*>`, "i"));
	if (!match) throw new Error(`Rendered HTML did not contain <${name}>`);
	return match[0];
}
