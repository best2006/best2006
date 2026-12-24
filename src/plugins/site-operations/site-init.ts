import type { SeedFile, SeedMenu, SeedMenuItem } from "emdash";

import brandConfigJson from "../../../site-config/brand.json" with { type: "json" };
import modulesConfigJson from "../../../site-config/modules.json" with { type: "json" };
import navigationConfigJson from "../../../site-config/navigation.json" with { type: "json" };
import {
	DEFAULT_SITE_LOCALE,
	SITE_CONFIG_KEY,
	SITE_INIT_INITIATIVE_KEY,
} from "./constants.ts";
import {
	SAFE_RUN_ID_PATTERN,
	assertAllowedKeys,
	defaultRandomId,
	isRecord,
	isSafeResourceId,
	isSafeText,
	sha256,
	stableJsonHash,
} from "./shared.ts";
import {
	SiteOperationsError,
	type MenuItemSnapshot,
	type MenuSnapshot,
	type OperationItemRecord,
	type OperationItemStatus,
	type OperationRunRecord,
	type SiteConfigSnapshot,
	type SiteOperationsRepository,
} from "./types.ts";

interface NavigationItem {
	readonly id: string;
	readonly labelKey: string;
	readonly href: string;
}

interface NavigationGroup {
	readonly id: string;
	readonly labelKey: string;
	readonly items: readonly NavigationItem[];
}

interface NavigationConfig {
	readonly status?: string;
	readonly primary?: readonly NavigationItem[];
	readonly footerGroups?: readonly NavigationGroup[];
}

const MENU_LABELS: Readonly<Record<string, string>> = {
	"nav.home": "首页",
	"nav.products": "产品中心",
	"nav.cases": "案例中心",
	"nav.solutions": "解决方案",
	"nav.services": "工程服务",
	"nav.knowledge": "知识中心",
	"nav.about": "关于我们",
	"nav.contact": "联系我们",
	"nav.search": "搜索",
	"nav.privacy": "隐私政策",
	"footer.company": "公司",
	"footer.explore": "内容探索",
	"footer.legal": "法律",
};

const SETTING_KEYS = ["title", "tagline", "url"] as const;
type SettingKey = (typeof SETTING_KEYS)[number];

function labelFor(labelKey: string, fallback: string): string {
	return MENU_LABELS[labelKey] ?? (labelKey.split(".").pop() || fallback);
}

function toMenuItems(items: readonly NavigationItem[]): SeedMenuItem[] {
	return items
		.filter((item) => typeof item.href === "string" && item.href.startsWith("/"))
		.map((item) => ({
			type: "custom",
			label: labelFor(item.labelKey, item.id),
			url: item.href,
			target: "_self" as const,
		}));
}

export function buildPlannedMenus(
	locale: string = DEFAULT_SITE_LOCALE,
): SeedMenu[] {
	const navigation = navigationConfigJson as unknown as NavigationConfig;
	const menus: SeedMenu[] = [];
	const primaryItems = toMenuItems(navigation.primary ?? []);
	if (primaryItems.length > 0) {
		menus.push({
			name: "primary",
			label: "主导航",
			locale,
			items: primaryItems,
		});
	}
	for (const group of navigation.footerGroups ?? []) {
		const items = toMenuItems(group.items);
		if (items.length === 0) continue;
		menus.push({
			name: `footer-${group.id}`,
			label: labelFor(group.labelKey, group.id),
			locale,
			items,
		});
	}
	return menus;
}

export interface EnterpriseSiteConfigInput {
	readonly status: "verified";
	readonly title: string;
	readonly tagline?: string;
	readonly url?: string;
	readonly privacyPolicyVersion?: string;
	readonly contact?: Readonly<Record<string, string | null>>;
	readonly modules?: Readonly<
		Record<
			string,
			{
				readonly enabled?: boolean;
				readonly capabilityVerified?: boolean;
				readonly publicClaimAllowed?: boolean;
			}
		>
	>;
}

function parseHttpUrl(value: unknown): string | undefined {
	if (value === undefined || value === null || value === "") return undefined;
	if (typeof value !== "string" || value.length > 500) {
		throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid enterprise url");
	}
	let parsed: URL;
	try {
		parsed = new URL(value);
	} catch {
		throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid enterprise url");
	}
	if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
		throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid enterprise url");
	}
	if (parsed.username || parsed.password) {
		throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid enterprise url");
	}
	return parsed.toString().replace(/\/$/, "");
}

function parseContact(value: unknown): Record<string, string | null> | undefined {
	if (value === undefined) return undefined;
	const contact = assertAllowedKeys(value, ["email", "phone", "address", "serviceHours"]);
	const result: Record<string, string | null> = {};
	for (const key of ["email", "phone", "address", "serviceHours"]) {
		const entry = contact[key];
		if (entry === undefined) continue;
		if (entry === null || entry === "") {
			result[key] = null;
			continue;
		}
		if (!isSafeText(entry, 300)) {
			throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid enterprise contact");
		}
		if (key === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(entry)) {
			throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid enterprise contact email");
		}
		result[key] = entry;
	}
	return result;
}

function parseModules(value: unknown): EnterpriseSiteConfigInput["modules"] {
	if (value === undefined) return undefined;
	const defaults = (modulesConfigJson as unknown as { defaults?: Record<string, unknown> }).defaults ?? {};
	if (!isRecord(value)) {
		throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid enterprise modules");
	}
	const result: Record<
		string,
		{ enabled?: boolean; capabilityVerified?: boolean; publicClaimAllowed?: boolean }
	> = {};
	for (const [moduleId, raw] of Object.entries(value)) {
		if (!Object.hasOwn(defaults, moduleId)) {
			throw new SiteOperationsError("INVALID_REQUEST", 400, "Unknown enterprise module");
		}
		const entry = assertAllowedKeys(
			raw,
			["enabled", "capabilityVerified", "publicClaimAllowed"],
			"Invalid enterprise module state",
		);
		const normalized: {
			enabled?: boolean;
			capabilityVerified?: boolean;
			publicClaimAllowed?: boolean;
		} = {};
		for (const field of ["enabled", "capabilityVerified", "publicClaimAllowed"] as const) {
			if (entry[field] !== undefined) {
				if (typeof entry[field] !== "boolean") {
					throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid enterprise module state");
				}
				normalized[field] = entry[field];
			}
		}
		if (normalized.publicClaimAllowed === true && normalized.capabilityVerified !== true) {
			throw new SiteOperationsError(
				"INVALID_REQUEST",
				400,
				"Enterprise module cannot allow public claims without capability verification",
			);
		}
		result[moduleId] = normalized;
	}
	return result;
}

export function parseEnterpriseSiteConfig(value: unknown): EnterpriseSiteConfigInput | undefined {
	if (value === undefined || value === null) return undefined;
	const input = assertAllowedKeys(
		value,
		["status", "title", "tagline", "url", "legal", "contact", "modules"],
		"Invalid enterprise site configuration",
	);
	if (input.status !== "verified") {
		throw new SiteOperationsError(
			"INVALID_REQUEST",
			400,
			"Enterprise site configuration must declare status=verified",
		);
	}
	if (!isSafeText(input.title, 200)) {
		throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid enterprise title");
	}
	const tagline = input.tagline === undefined ? undefined : input.tagline;
	if (tagline !== undefined && !isSafeText(tagline, 500)) {
		throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid enterprise tagline");
	}
	const url = parseHttpUrl(input.url);
	const contact = parseContact(input.contact);
	const modules = parseModules(input.modules);
	let privacyPolicyVersion: string | undefined;
	if (input.legal !== undefined) {
		const legal = assertAllowedKeys(
			input.legal,
			["privacyPolicyVersion"],
			"Invalid enterprise legal configuration",
		);
		if (legal.privacyPolicyVersion !== undefined) {
			if (!isSafeText(legal.privacyPolicyVersion, 100)) {
				throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid privacy policy version");
			}
			privacyPolicyVersion = legal.privacyPolicyVersion;
		}
	}
	return {
		status: "verified",
		title: input.title,
		...(tagline !== undefined ? { tagline } : {}),
		...(url !== undefined ? { url } : {}),
		...(privacyPolicyVersion !== undefined ? { privacyPolicyVersion } : {}),
		...(contact !== undefined ? { contact } : {}),
		...(modules !== undefined ? { modules } : {}),
	};
}

export interface SiteInitPreflightMenu {
	readonly name: string;
	readonly label: string;
	readonly locale: string;
	readonly itemCount: number;
	readonly exists: boolean;
}

export interface SiteInitSettingPlan {
	readonly key: SettingKey;
	readonly action: "set" | "defer" | "skip";
	readonly value?: string;
	readonly existing?: unknown;
	readonly reason?: string;
}

export interface SiteInitPreflight {
	readonly kind: "site-init";
	readonly initiativeKey: string;
	readonly source: Record<string, unknown>;
	readonly menus: readonly SiteInitPreflightMenu[];
	readonly settings: readonly SiteInitSettingPlan[];
	readonly siteConfig: {
		readonly action: "create" | "update" | "skip";
		readonly existingStatus?: string;
		readonly reason?: string;
	};
	readonly alreadyAppliedRunId?: string;
	readonly blocking: readonly string[];
}

function buildSiteConfigSnapshot(
	runId: string,
	timestamp: string,
	enterprise: EnterpriseSiteConfigInput | undefined,
	actorId: string,
): SiteConfigSnapshot {
	const brand = brandConfigJson as unknown as Record<string, unknown>;
	const modules = modulesConfigJson as unknown as {
		readonly defaults?: Record<string, { [key: string]: unknown }>;
		readonly [key: string]: unknown;
	};
	const navigation = navigationConfigJson as unknown as { readonly status?: string };
	const brandLegal = isRecord(brand.legal) ? brand.legal : {};
	const brandContact = isRecord(brand.contact) ? brand.contact : {};
	const brandStatus = typeof brand.status === "string" ? brand.status : "unknown";

	if (enterprise) {
		const mergedModules = structuredClone(modules.defaults ?? {});
		for (const [moduleId, state] of Object.entries(enterprise.modules ?? {})) {
			mergedModules[moduleId] = { ...(mergedModules[moduleId] ?? {}), ...state };
		}
		const privacyPolicyVersion =
			enterprise.privacyPolicyVersion ??
			(typeof brandLegal.privacyPolicyVersion === "string"
				? brandLegal.privacyPolicyVersion
				: "placeholder-policy-v1");
		return {
			schemaVersion: 1,
			status: "verified",
			source: {
				brandStatus,
				modulesStatus: modules.status ?? "unknown",
				navigationStatus: navigation.status ?? "unknown",
				packId: modules.packId,
				packVersion: modules.packVersion,
			},
			brand: {
				...brand,
				status: "verified",
				name: enterprise.title,
				...(enterprise.tagline !== undefined ? { tagline: enterprise.tagline } : {}),
				legal: { ...brandLegal, privacyPolicyVersion },
				contact: { ...brandContact, ...(enterprise.contact ?? {}) },
			},
			modules: {
				...modules,
				status: "enterprise-configured",
				defaults: mergedModules,
			},
			privacyPolicyVersion,
			verified: { at: timestamp, by: actorId },
			updatedAt: timestamp,
			runId,
		};
	}

	const privacyPolicyVersion =
		typeof brandLegal.privacyPolicyVersion === "string" &&
		brandLegal.privacyPolicyVersion.length > 0
			? brandLegal.privacyPolicyVersion
			: "placeholder-policy-v1";
	return {
		schemaVersion: 1,
		status: brandStatus === "verified" ? "verified" : "placeholder",
		source: {
			brandStatus,
			modulesStatus: modules.status ?? "unknown",
			navigationStatus: navigation.status ?? "unknown",
			packId: modules.packId,
			packVersion: modules.packVersion,
		},
		brand: structuredClone(brand),
		modules: structuredClone(modules as unknown as Record<string, unknown>),
		privacyPolicyVersion,
		updatedAt: timestamp,
		runId,
	};
}

function plannedSettingValues(
	enterprise: EnterpriseSiteConfigInput | undefined,
): { readonly values: Partial<Record<SettingKey, string>>; readonly deferredReason?: string } {
	const brand = brandConfigJson as unknown as Record<string, unknown>;
	if (enterprise) {
		return {
			values: {
				title: enterprise.title,
				...(enterprise.tagline !== undefined ? { tagline: enterprise.tagline } : {}),
				...(enterprise.url !== undefined ? { url: enterprise.url } : {}),
			},
		};
	}
	if (brand.status === "verified") {
		const values: Partial<Record<SettingKey, string>> = {};
		if (typeof brand.name === "string" && brand.name.trim()) values.title = brand.name;
		if (typeof brand.tagline === "string" && brand.tagline.trim()) values.tagline = brand.tagline;
		return { values };
	}
	return { values: {}, deferredReason: "placeholder-source-not-verified" };
}

function initiativeKeyFor(enterprise: EnterpriseSiteConfigInput | undefined): string {
	return `${SITE_INIT_INITIATIVE_KEY}:${enterprise ? "verified" : "default"}`;
}

export async function preflightSiteInit(
	repository: SiteOperationsRepository,
	input: { readonly enterprise?: EnterpriseSiteConfigInput } = {},
): Promise<SiteInitPreflight> {
	const menus = buildPlannedMenus(DEFAULT_SITE_LOCALE);
	const existingMenus = await repository.listMenus(DEFAULT_SITE_LOCALE);
	const existingNames = new Set(existingMenus.map((menu) => menu.name));
	const existingSettings = await repository.getSiteSettingOptions([...SETTING_KEYS]);
	const existingConfig = await repository.siteConfig.get(SITE_CONFIG_KEY);
	const initiativeKey = initiativeKeyFor(input.enterprise);
	const appliedRuns = await repository.operationRuns.query({
		where: { kind: "site-init", status: "succeeded", initiativeKey },
		orderBy: { startedAt: "desc" },
		limit: 1,
	});
	const alreadyAppliedRunId = appliedRuns.items[0]?.data.runId;

	const { values, deferredReason } = plannedSettingValues(input.enterprise);
	const settings: SiteInitSettingPlan[] = SETTING_KEYS.map((key) => {
		const existing = existingSettings[key];
		const value = values[key];
		if (value === undefined) {
			return {
				key,
				action: "defer",
				reason: deferredReason ?? "not-provided",
				...(existing !== undefined ? { existing } : {}),
			};
		}
		if (existing !== undefined && existing !== null && existing !== "") {
			if (existing === value) {
				return { key, action: "skip", value, existing, reason: "unchanged" };
			}
			return { key, action: "skip", value, existing, reason: "existing-preserved" };
		}
		return { key, action: "set", value, reason: "missing" };
	});

	let siteConfigAction: SiteInitPreflight["siteConfig"];
	if (!existingConfig) {
		siteConfigAction = { action: "create" };
	} else if (input.enterprise && existingConfig.status !== "verified") {
		siteConfigAction = { action: "update", existingStatus: existingConfig.status };
	} else {
		siteConfigAction = {
			action: "skip",
			existingStatus: existingConfig.status,
			reason: "existing-config-preserved",
		};
	}

	const brand = brandConfigJson as unknown as Record<string, unknown>;
	const modules = modulesConfigJson as unknown as { readonly [key: string]: unknown };
	return {
		kind: "site-init",
		initiativeKey,
		source: {
			brandStatus: brand.status,
			modulesStatus: modules.status,
			navigationStatus: (navigationConfigJson as unknown as { status?: string }).status,
			packId: modules.packId,
			packVersion: modules.packVersion,
			enterpriseVerified: Boolean(input.enterprise),
		},
		menus: menus.map((menu) => ({
			name: menu.name,
			label: menu.label,
			locale: menu.locale ?? DEFAULT_SITE_LOCALE,
			itemCount: menu.items.length,
			exists: existingNames.has(menu.name),
		})),
		settings,
		siteConfig: siteConfigAction,
		...(alreadyAppliedRunId ? { alreadyAppliedRunId } : {}),
		blocking: alreadyAppliedRunId ? ["ALREADY_APPLIED"] : [],
	};
}

export interface ApplySiteInitInput {
	readonly confirm: true;
	readonly enterprise?: EnterpriseSiteConfigInput;
	readonly requestId?: string;
}

export function parseApplySiteInitInput(value: unknown): ApplySiteInitInput {
	const input = assertAllowedKeys(value, ["confirm", "enterprise", "requestId"]);
	if (input.confirm !== true) {
		throw new SiteOperationsError("CONFIRMATION_REQUIRED", 400, "Explicit confirmation is required");
	}
	if (
		input.requestId !== undefined &&
		(typeof input.requestId !== "string" || !SAFE_RUN_ID_PATTERN.test(input.requestId))
	) {
		throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid operation request id");
	}
	return {
		confirm: true,
		...(input.enterprise !== undefined
			? { enterprise: parseEnterpriseSiteConfig(input.enterprise) }
			: {}),
		...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
	};
}

export async function updateRunRecord(
	repository: SiteOperationsRepository,
	runId: string,
	update: (current: OperationRunRecord) => OperationRunRecord,
): Promise<OperationRunRecord> {
	for (let attempt = 0; attempt < 5; attempt += 1) {
		const current = await repository.operationRuns.getVersioned(runId);
		if (!current) {
			throw new SiteOperationsError("OPERATION_RUN_NOT_FOUND", 404, "Operation run not found");
		}
		const next = update(current.value);
		const result = await repository.operationRuns.compareAndSet(runId, current.revision, next);
		if (result.applied) return next;
	}
	throw new SiteOperationsError(
		"OPERATION_RUN_CONFLICT",
		409,
		"Operation run was modified by another request",
	);
}

export async function appendOperationItem(
	repository: SiteOperationsRepository,
	item: Omit<OperationItemRecord, "itemId"> & { readonly itemId?: string },
): Promise<OperationItemRecord> {
	const record: OperationItemRecord = {
		...item,
		itemId: item.itemId ?? defaultRandomId("opitem"),
	};
	await repository.operationItems.put(record.itemId, record);
	return record;
}

export interface SiteInitApplyResult {
	readonly run: OperationRunRecord;
	readonly preflight: Omit<SiteInitPreflight, "blocking">;
	readonly items: readonly OperationItemRecord[];
}

function menuSnapshotMatches(current: MenuSnapshot, expected: MenuSnapshot): boolean {
	if (
		current.menuId !== expected.menuId ||
		current.name !== expected.name ||
		current.locale !== expected.locale ||
		current.label !== expected.label ||
		current.items.length !== expected.items.length
	) {
		return false;
	}
	const byOrder = (a: MenuItemSnapshot, b: MenuItemSnapshot) =>
		a.sortOrder - b.sortOrder || a.id.localeCompare(b.id);
	const currentItems = [...current.items].sort(byOrder);
	const expectedItems = [...expected.items].sort(byOrder);
	return currentItems.every((item, index) => {
		const other = expectedItems[index];
		return (
			other !== undefined &&
			item.type === other.type &&
			item.label === other.label &&
			item.customUrl === other.customUrl &&
			item.referenceCollection === other.referenceCollection &&
			item.referenceId === other.referenceId &&
			item.target === other.target
		);
	});
}

async function rollbackMenu(
	repository: SiteOperationsRepository,
	item: OperationItemRecord,
	rollbackRunId: string,
	now: () => Date,
): Promise<OperationItemRecord> {
	const snapshot = item.snapshot as MenuSnapshot | undefined;
	if (!snapshot) {
		return appendOperationItem(repository, {
			runId: rollbackRunId,
			kind: "menu",
			targetId: item.targetId,
			targetKey: item.targetKey,
			status: "skipped_modified",
			reason: "missing-snapshot",
			createdAt: now().toISOString(),
		});
	}
	const current = await repository.getMenuSnapshot(snapshot.name, snapshot.locale);
	if (!current) {
		return appendOperationItem(repository, {
			runId: rollbackRunId,
			kind: "menu",
			targetId: snapshot.menuId,
			targetKey: item.targetKey,
			status: "skipped",
			reason: "already-absent",
			menuName: snapshot.name,
			locale: snapshot.locale,
			createdAt: now().toISOString(),
		});
	}
	if (!menuSnapshotMatches(current, snapshot)) {
		return appendOperationItem(repository, {
			runId: rollbackRunId,
			kind: "menu",
			targetId: snapshot.menuId,
			targetKey: item.targetKey,
			status: "skipped_modified",
			reason: "menu-modified-since-init",
			menuName: snapshot.name,
			locale: snapshot.locale,
			createdAt: now().toISOString(),
		});
	}
	const deleted = await repository.deleteMenuSnapshot(snapshot);
	return appendOperationItem(repository, {
		runId: rollbackRunId,
		kind: "menu",
		targetId: snapshot.menuId,
		targetKey: item.targetKey,
		status: deleted ? "deleted" : "skipped",
		...(deleted ? {} : { reason: "delete-failed" }),
		menuName: snapshot.name,
		locale: snapshot.locale,
		createdAt: now().toISOString(),
	});
}

async function rollbackSetting(
	repository: SiteOperationsRepository,
	item: OperationItemRecord,
	rollbackRunId: string,
	now: () => Date,
): Promise<OperationItemRecord> {
	const key = item.targetId;
	const current = await repository.getSiteSettingOptions([key]);
	const currentValue = current[key];
	const writtenValue = item.snapshot;
	if (JSON.stringify(currentValue) !== JSON.stringify(writtenValue)) {
		return appendOperationItem(repository, {
			runId: rollbackRunId,
			kind: "site-setting",
			targetId: key,
			targetKey: item.targetKey,
			status: "skipped_modified",
			reason: "setting-modified-since-init",
			createdAt: now().toISOString(),
		});
	}
	const previous = item.previous;
	if (previous === undefined || previous === null) {
		await repository.setSiteSettingOptions({}, [key]);
	} else {
		await repository.setSiteSettingOptions({ [key]: previous }, []);
	}
	return appendOperationItem(repository, {
		runId: rollbackRunId,
		kind: "site-setting",
		targetId: key,
		targetKey: item.targetKey,
		status: "restored",
		createdAt: now().toISOString(),
	});
}

async function rollbackConfig(
	repository: SiteOperationsRepository,
	item: OperationItemRecord,
	rollbackRunId: string,
	now: () => Date,
): Promise<OperationItemRecord> {
	const current = await repository.siteConfig.getVersioned(SITE_CONFIG_KEY);
	if (!current) {
		return appendOperationItem(repository, {
			runId: rollbackRunId,
			kind: "site-config",
			targetId: SITE_CONFIG_KEY,
			targetKey: item.targetKey,
			status: "skipped",
			reason: "already-absent",
			createdAt: now().toISOString(),
		});
	}
	if (JSON.stringify(current.value) !== JSON.stringify(item.snapshot)) {
		return appendOperationItem(repository, {
			runId: rollbackRunId,
			kind: "site-config",
			targetId: SITE_CONFIG_KEY,
			targetKey: item.targetKey,
			status: "skipped_modified",
			reason: "site-config-modified-since-init",
			createdAt: now().toISOString(),
		});
	}
	const previous = item.previous;
	if (previous === undefined || previous === null) {
		const deleted = await repository.siteConfig.compareAndDelete(
			SITE_CONFIG_KEY,
			current.revision,
		);
		return appendOperationItem(repository, {
			runId: rollbackRunId,
			kind: "site-config",
			targetId: SITE_CONFIG_KEY,
			targetKey: item.targetKey,
			status: deleted.applied ? "deleted" : "skipped_modified",
			...(deleted.applied ? {} : { reason: "site-config-concurrent-change" }),
			createdAt: now().toISOString(),
		});
	}
	const restored = await repository.siteConfig.compareAndSet(
		SITE_CONFIG_KEY,
		current.revision,
		previous as SiteConfigSnapshot,
	);
	return appendOperationItem(repository, {
		runId: rollbackRunId,
		kind: "site-config",
		targetId: SITE_CONFIG_KEY,
		targetKey: item.targetKey,
		status: restored.applied ? "restored" : "skipped_modified",
		...(restored.applied ? {} : { reason: "site-config-concurrent-change" }),
		createdAt: now().toISOString(),
	});
}

async function rollbackItemByKind(
	repository: SiteOperationsRepository,
	item: OperationItemRecord,
	rollbackRunId: string,
	now: () => Date,
): Promise<OperationItemRecord> {
	switch (item.kind) {
		case "menu":
			return rollbackMenu(repository, item, rollbackRunId, now);
		case "site-setting":
			return rollbackSetting(repository, item, rollbackRunId, now);
		case "site-config":
			return rollbackConfig(repository, item, rollbackRunId, now);
		default:
			return appendOperationItem(repository, {
				runId: rollbackRunId,
				kind: item.kind,
				targetId: item.targetId,
				targetKey: item.targetKey,
				status: "skipped",
				reason: "unsupported-rollback-kind",
				createdAt: now().toISOString(),
			});
	}
}

export async function applySiteInit(
	repository: SiteOperationsRepository,
	input: ApplySiteInitInput,
	context: {
		readonly actor: { readonly id: string; readonly role: number };
		readonly now?: () => Date;
		readonly randomId?: () => string;
	},
): Promise<SiteInitApplyResult> {
	const now = context.now ?? (() => new Date());
	const preflight = await preflightSiteInit(repository, {
		...(input.enterprise ? { enterprise: input.enterprise } : {}),
	});
	if (preflight.blocking.includes("ALREADY_APPLIED")) {
		throw new SiteOperationsError(
			"ALREADY_APPLIED",
			409,
			"Site initialization was already applied; use rollback or a controlled follow-up",
			{
				runId: preflight.alreadyAppliedRunId,
				initiativeKey: preflight.initiativeKey,
			},
		);
	}
	const startedAt = now().toISOString();
	const runId = input.requestId ?? defaultRandomId("run");
	const sourceHash = await stableJsonHash({
		initiativeKey: preflight.initiativeKey,
		menus: preflight.menus,
		settings: preflight.settings,
		siteConfig: preflight.siteConfig,
	});
	const run: OperationRunRecord = {
		runId,
		kind: "site-init",
		initiativeKey: preflight.initiativeKey,
		status: "in_progress",
		startedAt,
		actorId: context.actor.id,
		actorRole: context.actor.role,
		source: preflight.source,
		planHash: sourceHash,
	};
	const created = await repository.operationRuns.compareAndSet(runId, null, run);
	if (!created.applied) {
		throw new SiteOperationsError("RUN_ID_CONFLICT", 409, "Operation run id already exists");
	}

	const items: OperationItemRecord[] = [];
	let sequence = 0;
	const recordItem = async (
		item: Omit<OperationItemRecord, "itemId" | "runId" | "createdAt">,
	): Promise<OperationItemRecord> => {
		sequence += 1;
		const stored = await appendOperationItem(repository, {
			...item,
			runId,
			createdAt: now().toISOString(),
			details: { ...(item.details ?? {}), sequence },
		});
		items.push(stored);
		return stored;
	};

	const appliedRollbackItems: OperationItemRecord[] = [];
	let configSnapshot: SiteConfigSnapshot | undefined;
	let configAction: "create" | "update" | "skip" = "skip";
	try {
		const plannedMenus = buildPlannedMenus(DEFAULT_SITE_LOCALE);
		const existingMenus = new Set(
			(await repository.listMenus(DEFAULT_SITE_LOCALE)).map((menu) => menu.name),
		);
		const menusToCreate = plannedMenus.filter((menu) => !existingMenus.has(menu.name));
		if (menusToCreate.length > 0) {
			const seed: SeedFile = {
				version: "1",
				defaultLocale: DEFAULT_SITE_LOCALE,
				menus: menusToCreate,
			};
			await repository.applyMenus(seed, { includeContent: false });
			for (const menu of menusToCreate) {
				const snapshot = await repository.getMenuSnapshot(
					menu.name,
					menu.locale ?? DEFAULT_SITE_LOCALE,
				);
				if (!snapshot) {
					throw new SiteOperationsError(
						"SITE_INIT_MENU_MISSING",
						503,
						"Created menu could not be read back",
					);
				}
				appliedRollbackItems.push(
					await recordItem({
						kind: "menu",
						targetId: snapshot.menuId,
						targetKey: `menu:${menu.name}:${snapshot.locale}`,
						status: "created",
						menuName: menu.name,
						locale: snapshot.locale,
						snapshot,
						details: { itemCount: snapshot.items.length },
					}),
				);
			}
		}
		for (const menu of plannedMenus) {
			if (menusToCreate.some((candidate) => candidate.name === menu.name)) continue;
			await recordItem({
				kind: "menu",
				targetId: menu.name,
				targetKey: `menu:${menu.name}:${menu.locale ?? DEFAULT_SITE_LOCALE}`,
				status: "skipped",
				reason: "existing-menu-preserved",
				menuName: menu.name,
				locale: menu.locale ?? DEFAULT_SITE_LOCALE,
			});
		}

		for (const setting of preflight.settings) {
			if (setting.action === "set" && setting.value !== undefined) {
				await repository.setSiteSettingOptions({ [setting.key]: setting.value }, []);
				appliedRollbackItems.push(
					await recordItem({
						kind: "site-setting",
						targetId: setting.key,
						targetKey: `site-setting:${setting.key}`,
						status: "updated",
						previous: setting.existing,
						snapshot: setting.value,
					}),
				);
			} else {
				await recordItem({
					kind: "site-setting",
					targetId: setting.key,
					targetKey: `site-setting:${setting.key}`,
					status: setting.action === "defer" ? "deferred" : "skipped",
					...(setting.reason ? { reason: setting.reason } : {}),
				});
			}
		}

		configAction = preflight.siteConfig.action;
		const existingConfig = await repository.siteConfig.getVersioned(SITE_CONFIG_KEY);
		if (configAction === "create" || configAction === "update") {
			configSnapshot = buildSiteConfigSnapshot(runId, now().toISOString(), input.enterprise, context.actor.id);
			if (configAction === "create") {
				const write = await repository.siteConfig.compareAndSet(
					SITE_CONFIG_KEY,
					null,
					configSnapshot,
				);
				if (!write.applied) {
					throw new SiteOperationsError(
						"SITE_CONFIG_CONFLICT",
						409,
						"Site configuration was created concurrently",
					);
				}
			} else {
				if (!existingConfig) {
					throw new SiteOperationsError(
						"SITE_CONFIG_CONFLICT",
						409,
						"Site configuration changed concurrently",
					);
				}
				const write = await repository.siteConfig.compareAndSet(
					SITE_CONFIG_KEY,
					existingConfig.revision,
					configSnapshot,
				);
				if (!write.applied) {
					throw new SiteOperationsError(
						"SITE_CONFIG_CONFLICT",
						409,
						"Site configuration changed concurrently",
					);
				}
			}
			appliedRollbackItems.push(
				await recordItem({
					kind: "site-config",
					targetId: SITE_CONFIG_KEY,
					targetKey: `site-config:${SITE_CONFIG_KEY}`,
					status: configAction === "create" ? "created" : "updated",
					...(existingConfig ? { previous: existingConfig.value } : {}),
					snapshot: configSnapshot,
				}),
			);
		} else {
			await recordItem({
				kind: "site-config",
				targetId: SITE_CONFIG_KEY,
				targetKey: `site-config:${SITE_CONFIG_KEY}`,
				status: "skipped",
				reason: preflight.siteConfig.reason ?? "existing-config-preserved",
				...(existingConfig ? { previous: existingConfig.value } : {}),
			});
		}

		const finishedAt = now().toISOString();
		const summary = {
			menusCreated: items.filter((item) => item.kind === "menu" && item.status === "created").length,
			settingsUpdated: items.filter(
				(item) => item.kind === "site-setting" && item.status === "updated",
			).length,
			configAction,
			configStatus: configSnapshot?.status,
			changed: appliedRollbackItems.length > 0,
		};
		const succeeded = await updateRunRecord(repository, runId, (current) => ({
			...current,
			status: "succeeded",
			finishedAt,
			summary,
		}));
		return {
			run: succeeded,
			preflight: {
				kind: preflight.kind,
				initiativeKey: preflight.initiativeKey,
				source: preflight.source,
				menus: preflight.menus,
				settings: preflight.settings,
				siteConfig: preflight.siteConfig,
			},
			items,
		};
	} catch (error) {
		const compensationItems: OperationItemRecord[] = [];
		for (const applied of [...appliedRollbackItems].reverse()) {
			try {
				compensationItems.push(
					await rollbackItemByKind(repository, applied, runId, now),
				);
			} catch {
				compensationItems.push(
					await recordItem({
						kind: applied.kind,
						targetId: applied.targetId,
						targetKey: applied.targetKey,
						status: "failed",
						reason: "compensation-failed",
						details: { compensating: true },
					}),
				);
			}
		}
		const code = error instanceof SiteOperationsError ? error.code : "SITE_INIT_FAILED";
		const message =
			error instanceof SiteOperationsError
				? error.message
				: "Site initialization failed";
		try {
			await updateRunRecord(repository, runId, (current) => ({
				...current,
				status: "failed",
				finishedAt: now().toISOString(),
				error: { code, message },
				summary: {
					compensated: compensationItems.filter(
						(item) =>
							item.status === "deleted" ||
							item.status === "restored" ||
							item.status === "skipped",
					).length,
				},
			}));
		} catch {
			// Preserve the original failure; the run stays in_progress for audit.
		}
		if (error instanceof SiteOperationsError) throw error;
		throw new SiteOperationsError(code, 503, `${message} (run ${runId})`, { runId });
	}
}

export interface RollbackSiteInitInput {
	readonly runId: string;
	readonly confirm: true;
}

export function parseRollbackSiteInitInput(value: unknown): RollbackSiteInitInput {
	const input = assertAllowedKeys(value, ["runId", "confirm"]);
	if (!isSafeResourceId(input.runId) || !SAFE_RUN_ID_PATTERN.test(input.runId)) {
		throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid operation run id");
	}
	if (input.confirm !== true) {
		throw new SiteOperationsError("CONFIRMATION_REQUIRED", 400, "Explicit confirmation is required");
	}
	return { runId: input.runId, confirm: true };
}

export interface SiteInitRollbackResult {
	readonly rollbackRun: OperationRunRecord;
	readonly targetRun: OperationRunRecord;
	readonly items: readonly OperationItemRecord[];
}

export async function rollbackSiteInitRun(
	repository: SiteOperationsRepository,
	input: RollbackSiteInitInput,
	context: {
		readonly actor: { readonly id: string; readonly role: number };
		readonly now?: () => Date;
		readonly randomId?: () => string;
	},
): Promise<SiteInitRollbackResult> {
	const now = context.now ?? (() => new Date());
	const target = await repository.operationRuns.get(input.runId);
	if (!target) {
		throw new SiteOperationsError("OPERATION_RUN_NOT_FOUND", 404, "Operation run not found");
	}
	if (target.kind !== "site-init") {
		throw new SiteOperationsError(
			"RUN_NOT_ROLLBACKABLE",
			409,
			"Only site initialization runs can be rolled back with this operation",
		);
	}
	if (target.status !== "succeeded") {
		throw new SiteOperationsError(
			"RUN_NOT_ROLLBACKABLE",
			409,
			"Only a succeeded site initialization run can be rolled back",
		);
	}
	const rollbackRunId = context.randomId?.() ?? defaultRandomId("rollback");
	const rollbackRun: OperationRunRecord = {
		runId: rollbackRunId,
		kind: "rollback",
		initiativeKey: `rollback:${target.initiativeKey}`,
		status: "in_progress",
		startedAt: now().toISOString(),
		actorId: context.actor.id,
		actorRole: context.actor.role,
		targetRunId: target.runId,
		source: target.source,
	};
	const created = await repository.operationRuns.compareAndSet(
		rollbackRunId,
		null,
		rollbackRun,
	);
	if (!created.applied) {
		throw new SiteOperationsError("RUN_ID_CONFLICT", 409, "Rollback run id already exists");
	}

	const originalItems = await repository.operationItems.query({
		where: { runId: target.runId },
		orderBy: { createdAt: "asc" },
		limit: 100,
	});
	const actionItems = originalItems.items
		.map((entry) => entry.data)
		.filter(
			(item) =>
				(item.kind === "menu" && item.status === "created") ||
				(item.kind === "site-setting" && item.status === "updated") ||
				(item.kind === "site-config" &&
					(item.status === "created" || item.status === "updated")),
		)
		.sort((a, b) => {
			const aSequence = Number(
				isRecord(a.details) && typeof a.details.sequence === "number" ? a.details.sequence : 0,
			);
			const bSequence = Number(
				isRecord(b.details) && typeof b.details.sequence === "number" ? b.details.sequence : 0,
			);
			return bSequence - aSequence;
		});

	const rolloutItems: OperationItemRecord[] = [];
	let failed = false;
	for (const item of actionItems) {
		try {
			const rollbackItem = await rollbackItemByKind(
				repository,
				item,
				rollbackRunId,
				now,
			);
			rolloutItems.push(rollbackItem);
			if (rollbackItem.status === "failed") failed = true;
		} catch {
			failed = true;
			rolloutItems.push(
				await appendOperationItem(repository, {
					runId: rollbackRunId,
					kind: item.kind,
					targetId: item.targetId,
					targetKey: item.targetKey,
					status: "failed",
					reason: "rollback-step-failed",
					createdAt: now().toISOString(),
				}),
			);
		}
	}
	const modified = rolloutItems.some(
		(item) => item.status === "skipped_modified" || item.status === "failed",
	);
	const finishedAt = now().toISOString();
	const finishedRollbackRun = await updateRunRecord(repository, rollbackRunId, (current) => ({
		...current,
		status: failed && rolloutItems.every((item) => item.status === "failed")
			? "failed"
			: "succeeded",
		finishedAt,
		summary: {
			deleted: rolloutItems.filter((item) => item.status === "deleted").length,
			restored: rolloutItems.filter((item) => item.status === "restored").length,
			skipped: rolloutItems.filter((item) => item.status === "skipped").length,
			modified: rolloutItems.filter((item) => item.status === "skipped_modified").length,
			failed: rolloutItems.filter((item) => item.status === "failed").length,
		},
	}));
	const updatedTarget = await updateRunRecord(repository, target.runId, (current) => ({
		...current,
		status: modified ? "rollback_partial" : "rolled_back",
		rolledBackAt: finishedAt,
		rolledBackBy: context.actor.id,
	}));
	return {
		rollbackRun: finishedRollbackRun,
		targetRun: updatedTarget,
		items: rolloutItems,
	};
}

export async function hashSiteConfigSnapshot(snapshot: SiteConfigSnapshot): Promise<string> {
	return sha256(JSON.stringify(snapshot));
}
