import { readText } from "./helpers.mjs";
import { SKINS } from "../../src/theme/tokens.ts";

function stripComments(css) {
	return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function topLevelRules(css) {
	const source = stripComments(css);
	const rules = [];
	let index = 0;
	while (index < source.length) {
		while (index < source.length && /\s/.test(source[index])) index += 1;
		if (index >= source.length) break;
		const start = index;
		while (index < source.length && source[index] !== "{" && source[index] !== ";") index += 1;
		if (source[index] === ";") {
			index += 1;
			continue;
		}
		if (source[index] !== "{") break;
		const header = source.slice(start, index).trim();
		index += 1;
		const bodyStart = index;
		let depth = 1;
		while (index < source.length && depth > 0) {
			if (source[index] === "{") depth += 1;
			else if (source[index] === "}") depth -= 1;
			index += 1;
		}
		if (header.startsWith("@")) continue;
		rules.push({
			selectors: header.split(",").map((selector) => selector.trim()),
			body: source.slice(bodyStart, index - 1),
		});
	}
	return rules;
}

function declarations(body) {
	const map = new Map();
	for (const match of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
		map.set(match[1], match[2].replace(/\s+/g, " ").trim());
	}
	return map;
}

function ruleFor(rules, selector) {
	const rule = rules.find((entry) => entry.selectors.includes(selector));
	if (!rule) throw new Error(`Missing CSS rule for ${selector}`);
	return declarations(rule.body);
}

function extractBlock(css, headerFragment) {
	const source = stripComments(css);
	const header = source.indexOf(headerFragment);
	if (header === -1) throw new Error(`Missing CSS block ${headerFragment}`);
	const open = source.indexOf("{", header);
	if (open === -1) throw new Error(`Missing opening brace for ${headerFragment}`);
	let depth = 1;
	let index = open + 1;
	while (index < source.length && depth > 0) {
		if (source[index] === "{") depth += 1;
		else if (source[index] === "}") depth -= 1;
		index += 1;
	}
	if (depth !== 0) throw new Error(`Unclosed CSS block ${headerFragment}`);
	return source.slice(open + 1, index - 1);
}

function parseHexColor(value) {
	const match = value.match(/^#([0-9a-f]{6})$/i);
	if (!match) throw new Error(`Invalid hex color: ${value}`);
	const numeric = Number.parseInt(match[1], 16);
	return [(numeric >> 16) & 255, (numeric >> 8) & 255, numeric & 255];
}

function rgbToHex(channels) {
	return (
		"#" +
		channels
			.map((channel) =>
				Math.max(0, Math.min(255, Math.round(channel)))
					.toString(16)
					.padStart(2, "0"),
			)
			.join("")
			.toUpperCase()
	);
}

function splitColorMixArguments(value) {
	const parts = [];
	let depth = 0;
	let start = 0;
	for (let index = 0; index < value.length; index += 1) {
		const character = value[index];
		if (character === "(") depth += 1;
		else if (character === ")") depth -= 1;
		else if (character === "," && depth === 0) {
			parts.push(value.slice(start, index).trim());
			start = index + 1;
		}
	}
	parts.push(value.slice(start).trim());
	return parts;
}

function parseMixOperand(value) {
	const trimmed = value.trim();
	const match = trimmed.match(/^(.*?)\s+([0-9]+(?:\.[0-9]+)?)%$/s);
	if (!match) return { expression: trimmed, percentage: null };
	return {
		expression: match[1].trim(),
		percentage: Number(match[2]),
	};
}

function resolveCssColorExpression(expression, modeVars, skinVars, seen = new Set()) {
	const value = expression.trim();
	if (/^#[0-9a-f]{6}$/i.test(value)) return parseHexColor(value);

	const variable = value.match(/^var\((--[\w-]+)\)$/);
	if (variable) {
		const name = variable[1];
		if (seen.has(name)) throw new Error(`Cannot resolve cyclic theme token ${name}`);
		const raw = modeVars.get(name) ?? skinVars.get(name);
		if (raw === undefined) throw new Error(`Missing theme token ${name}`);
		const nextSeen = new Set(seen);
		nextSeen.add(name);
		return resolveCssColorExpression(raw, modeVars, skinVars, nextSeen);
	}

	if (value.startsWith("color-mix(") && value.endsWith(")")) {
		const inner = value.slice("color-mix(".length, -1);
		const args = splitColorMixArguments(inner);
		if (args.length !== 3 || args[0].replace(/\s+/g, " ").trim() !== "in srgb") {
			throw new Error(`Unsupported color-mix expression: ${value}`);
		}
		const first = parseMixOperand(args[1]);
		const second = parseMixOperand(args[2]);
		let firstPercent = first.percentage;
		let secondPercent = second.percentage;
		if (firstPercent === null && secondPercent === null) {
			firstPercent = 50;
			secondPercent = 50;
		} else if (firstPercent === null) {
			firstPercent = 100 - secondPercent;
		} else if (secondPercent === null) {
			secondPercent = 100 - firstPercent;
		} else {
			const total = firstPercent + secondPercent;
			if (total <= 0) throw new Error(`Invalid percentages in ${value}`);
			firstPercent = (firstPercent / total) * 100;
			secondPercent = (secondPercent / total) * 100;
		}
		const firstColor = resolveCssColorExpression(first.expression, modeVars, skinVars, seen);
		const secondColor = resolveCssColorExpression(second.expression, modeVars, skinVars, seen);
		return firstColor.map(
			(channel, index) =>
				(channel * firstPercent + secondColor[index] * secondPercent) / 100,
		);
	}

	throw new Error(`Cannot resolve color expression: ${value}`);
}

function resolveColor(name, modeVars, skinVars) {
	return rgbToHex(resolveCssColorExpression(`var(${name})`, modeVars, skinVars));
}

function channel(value) {
	const normalized = value / 255;
	return normalized <= 0.04045
		? normalized / 12.92
		: ((normalized + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(hex) {
	const match = hex.match(/^#([0-9a-f]{6})$/i);
	if (!match) throw new Error(`Invalid hex color: ${hex}`);
	const value = Number.parseInt(match[1], 16);
	const red = (value >> 16) & 255;
	const green = (value >> 8) & 255;
	const blue = value & 255;
	return 0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue);
}

export function contrastRatio(foreground, background) {
	const first = relativeLuminance(foreground);
	const second = relativeLuminance(background);
	return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

function rounded(value) {
	return Number(value.toFixed(2));
}

export function getThemeCssTokens() {
	const skinsCss = readText("src/theme/skins.css");
	const modesCss = readText("src/theme/modes.css");
	const skinRules = topLevelRules(skinsCss);
	const modeRules = topLevelRules(modesCss);
	const systemDarkRules = topLevelRules(
		extractBlock(modesCss, "@media (prefers-color-scheme: dark)"),
	);
	return {
		skinVars: Object.fromEntries(
			SKINS.map((skin) => [
				skin.key,
				ruleFor(skinRules, `[data-skin="${skin.key}"]`),
			]),
		),
		modeVars: {
			light: ruleFor(modeRules, '[data-mode="light"]'),
			dark: ruleFor(modeRules, '[data-mode="dark"]'),
		},
		systemDarkVars: ruleFor(systemDarkRules, '[data-mode="system"]'),
	};
}

export function computeThemeContrastMatrix() {
	const { skinVars, modeVars } = getThemeCssTokens();
	const matrix = [];
	for (const skin of SKINS) {
		for (const mode of ["light", "dark"]) {
			const skinScope = skinVars[skin.key];
			const modeScope = modeVars[mode];
			const color = (name) => resolveColor(name, modeScope, skinScope);
			const background = color("--color-bg");
			const surface = color("--color-surface");
			const surfaceMuted = color("--color-surface-muted");
			const text = color("--color-text");
			const muted = color("--color-muted");
			const border = color("--color-border");
			const borderStrong = color("--color-border-strong");
			const primary = color("--color-primary");
			const link = color("--color-primary-text");
			const actionBg = color("--color-action-bg");
			const actionFg = color("--color-action-fg");
			const container = color("--color-container");
			const onContainer = color("--color-on-container");
			const focus = color("--color-focus");
			// 007-E-R1 supplementary decision: public heroes use the page
			// background/surface scale and the footer uses the common surface.
			// Inverse --color-hero-* tokens remain available only over media.
			const heroBg = background;
			const heroBg2 = surface;
			const heroText = text;
			const heroMuted = muted;
			const heroAccent = link;
			const footerBg = surface;
			const footerText = text;
			const footerMuted = muted;
			const footerAccent = link;
			const cardBg = color("--color-card-bg");
			const cardBorder = color("--color-card-border");
			const formBg = color("--color-form-bg");
			const formBorder = color("--color-form-border");
			const success = color("--color-success");
			const successSurface = color("--color-success-surface");
			const warning = color("--color-warning");
			const warningSurface = color("--color-warning-surface");
			const danger = color("--color-danger");
			const dangerSurface = color("--color-danger-surface");

			const body = Math.min(contrastRatio(text, background), contrastRatio(text, surface));
			const mutedText = Math.min(
				contrastRatio(muted, background),
				contrastRatio(muted, surface),
				contrastRatio(muted, surfaceMuted),
			);
			const linkOnSurface = contrastRatio(link, surface);
			const linkOnMuted = contrastRatio(link, surfaceMuted);
			const linkOnBackground = contrastRatio(link, background);
			const action = contrastRatio(actionFg, actionBg);
			const secondaryHover = contrastRatio(text, surfaceMuted);
			const state = Math.min(
				contrastRatio(success, successSurface),
				contrastRatio(warning, warningSurface),
				contrastRatio(danger, dangerSurface),
			);
			const heroTitle = Math.min(
				contrastRatio(heroText, heroBg),
				contrastRatio(heroText, heroBg2),
			);
			const heroMutedContrast = Math.min(
				contrastRatio(heroMuted, heroBg),
				contrastRatio(heroMuted, heroBg2),
			);
			const heroAccentContrast = Math.min(
				contrastRatio(heroAccent, heroBg),
				contrastRatio(heroAccent, heroBg2),
			);
			const footerTitle = Math.min(
				contrastRatio(footerText, footerBg),
				contrastRatio(footerText, heroBg2),
			);
			const footerMutedContrast = Math.min(
				contrastRatio(footerMuted, footerBg),
				contrastRatio(footerMuted, heroBg2),
			);
			const footerAccentContrast = Math.min(
				contrastRatio(footerAccent, footerBg),
				contrastRatio(footerAccent, heroBg2),
			);

			matrix.push({
				skin: skin.key,
				mode,
				body: rounded(body),
				muted: rounded(mutedText),
				linkSurface: rounded(linkOnSurface),
				linkMuted: rounded(linkOnMuted),
				linkBackground: rounded(linkOnBackground),
				action: rounded(action),
				secondaryHover: rounded(secondaryHover),
				states: rounded(state),
				heroTitle: rounded(heroTitle),
				heroMuted: rounded(heroMutedContrast),
				heroAccent: rounded(heroAccentContrast),
				footerTitle: rounded(footerTitle),
				footerMuted: rounded(footerMutedContrast),
				footerAccent: rounded(footerAccentContrast),
				container: rounded(contrastRatio(onContainer, container)),
				focusSurface: rounded(
					Math.min(contrastRatio(focus, surface), contrastRatio(focus, background)),
				),
				cardText: rounded(contrastRatio(text, cardBg)),
				formText: rounded(contrastRatio(text, formBg)),
				tokens: {
					primary,
					background,
					surface,
					surfaceMuted,
					text,
					muted,
					border,
					borderStrong,
					link,
					actionBg,
					actionFg,
					container,
					onContainer,
					focus,
					success,
					successSurface,
					warning,
					warningSurface,
					danger,
					dangerSurface,
					heroBg,
					heroBg2,
					heroText,
					heroMuted,
					heroAccent,
					footerBg,
					footerText,
					footerMuted,
					footerAccent,
					cardBg,
					cardBorder,
					formBg,
					formBorder,
				},
			});
		}
	}
	return matrix;
}
