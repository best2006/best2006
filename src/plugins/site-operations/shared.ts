import { sha256Hex } from "../../lib/content/inquiry/service.ts";
import { SiteOperationsError } from "./types.ts";

export const SAFE_RESOURCE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/;
export const SAFE_RUN_ID_PATTERN = /^[A-Za-z0-9._:-]{1,120}$/;
export const SAFE_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isSafeResourceId(value: unknown): value is string {
	if (typeof value !== "string" || value.length === 0 || value.length > 200) return false;
	if (!SAFE_RESOURCE_ID_PATTERN.test(value)) return false;
	return true;
}

export function hasControlCharacters(value: string): boolean {
	for (const character of value) {
		const code = character.codePointAt(0) ?? 0;
		if (code < 32 || code === 127) return true;
	}
	return false;
}

export function isSafeText(value: unknown, maxLength: number): value is string {
	if (typeof value !== "string") return false;
	if (value.length === 0 || value.length > maxLength) return false;
	return !hasControlCharacters(value);
}

export function isSafeOptionalText(
	value: unknown,
	maxLength: number,
): value is string | undefined {
	return value === undefined || value === null || isSafeText(value, maxLength);
}

export function assertAllowedKeys(
	input: unknown,
	allowedKeys: readonly string[],
	message = "Invalid request",
): Record<string, unknown> {
	if (!isRecord(input)) {
		throw new SiteOperationsError("INVALID_REQUEST", 400, message);
	}
	const keys = Object.keys(input);
	if (keys.some((key) => !allowedKeys.includes(key))) {
		throw new SiteOperationsError("INVALID_REQUEST", 400, message);
	}
	return input;
}

export function defaultRandomId(prefix: string): string {
	const id = globalThis.crypto.randomUUID().replace(/-/g, "");
	return `${prefix}_${id}`;
}

export function normalizeRandomId(
	factory: (() => string) | undefined,
	prefix: string,
): string {
	if (factory) {
		try {
			const candidate = factory();
			if (typeof candidate === "string" && SAFE_RESOURCE_ID_PATTERN.test(candidate)) {
				return candidate;
			}
		} catch {
			// Fall through to the default UUID-derived id.
		}
	}
	return defaultRandomId(prefix);
}

export async function sha256(value: string): Promise<string> {
	return sha256Hex(value);
}

export async function stableJsonHash(value: unknown): Promise<string> {
	return sha256(JSON.stringify(value));
}

export function safeErrorMessage(error: unknown): string {
	if (error instanceof SiteOperationsError) return `${error.code}`;
	if (error instanceof Error) return error.message.slice(0, 200);
	return "Unknown error";
}
