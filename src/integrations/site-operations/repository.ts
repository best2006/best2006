import {
	ContentRepository,
	OptionsRepository,
	PluginStorageRepository,
	applySeed,
	invalidateMenuObjectCache,
	setSiteSettings,
	type SeedApplyResult,
	type SeedFile,
} from "emdash";
import { getDb } from "emdash/runtime";

import {
	SITE_OPERATIONS_COLLECTIONS,
	SITE_OPERATIONS_PLUGIN_ID,
} from "../../plugins/site-operations/constants.ts";
import type {
	ContentSnapshot,
	InquiryAuditRecord,
	InquiryNotificationRecord,
	MenuSnapshot,
	OperationItemRecord,
	OperationRunRecord,
	RateLimitBucket,
	SiteConfigSnapshot,
	SiteOperationsRepository,
	StoredInquiry,
} from "../../plugins/site-operations/types.ts";

type HostDb = Awaited<ReturnType<typeof getDb>>;

interface CompiledStorageStatement {
	readonly sql: string;
	readonly parameters: readonly unknown[];
}

interface AtomicBatchAdapter {
	executeAtomicBatch(queries: readonly CompiledStorageStatement[]): Promise<unknown>;
}

class MenuChangedDuringDeleteError extends Error {}

function atomicBatchAdapter(db: HostDb): AtomicBatchAdapter | null {
	try {
		const executor = (db as unknown as {
			getExecutor?: () => { adapter?: unknown };
		}).getExecutor?.();
		const adapter = executor?.adapter;
		if (
			adapter &&
			typeof adapter === "object" &&
			"executeAtomicBatch" in adapter &&
			typeof (adapter as { executeAtomicBatch?: unknown }).executeAtomicBatch === "function"
		) {
			return adapter as AtomicBatchAdapter;
		}
	} catch {
		// Fall through to the Kysely transaction path.
	}
	return null;
}

function toContentSnapshot(collection: string, item: unknown): ContentSnapshot | null {
	if (!item || typeof item !== "object") return null;
	const record = item as Record<string, unknown>;
	if (typeof record.id !== "string") return null;
	return {
		id: record.id,
		collection,
		slug: typeof record.slug === "string" ? record.slug : null,
		locale: typeof record.locale === "string" ? record.locale : "",
		status: typeof record.status === "string" ? record.status : "",
		updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : "",
		data:
			record.data && typeof record.data === "object" && !Array.isArray(record.data)
				? (record.data as Record<string, unknown>)
				: {},
	};
}

function storageRepositories(db: HostDb) {
	const repository = <T>(
		name: keyof typeof SITE_OPERATIONS_COLLECTIONS,
		indexes: readonly string[],
	) =>
		new PluginStorageRepository<T>(
			db,
			SITE_OPERATIONS_PLUGIN_ID,
			SITE_OPERATIONS_COLLECTIONS[name].name,
			[...indexes],
		);
	return {
		inquiries: repository<StoredInquiry>(
			"inquiries",
			SITE_OPERATIONS_COLLECTIONS.inquiries.indexes,
		),
		inquiryAudit: repository<InquiryAuditRecord>(
			"inquiryAuditLog",
			SITE_OPERATIONS_COLLECTIONS.inquiryAuditLog.indexes,
		),
		inquiryNotifications: repository<InquiryNotificationRecord>(
			"inquiryNotifications",
			SITE_OPERATIONS_COLLECTIONS.inquiryNotifications.indexes,
		),
		rateLimits: repository<RateLimitBucket>(
			"inquiryRateLimits",
			SITE_OPERATIONS_COLLECTIONS.inquiryRateLimits.indexes,
		),
		operationRuns: repository<OperationRunRecord>(
			"operationRuns",
			SITE_OPERATIONS_COLLECTIONS.operationRuns.indexes,
		),
		operationItems: repository<OperationItemRecord>(
			"operationItems",
			SITE_OPERATIONS_COLLECTIONS.operationItems.indexes,
		),
		siteConfig: repository<SiteConfigSnapshot>(
			"siteConfig",
			SITE_OPERATIONS_COLLECTIONS.siteConfig.indexes,
		),
	};
}

async function getMenuSnapshot(
	db: HostDb,
	name: string,
	locale?: string,
): Promise<MenuSnapshot | null> {
	let menuQuery = db
		.selectFrom("_emdash_menus")
		.select(["id", "name", "label", "locale", "updated_at"])
		.where("name", "=", name);
	if (locale) menuQuery = menuQuery.where("locale", "=", locale);
	const menu = await menuQuery.orderBy("locale", "asc").executeTakeFirst();
	if (!menu) return null;

	const itemRows = await db
		.selectFrom("_emdash_menu_items")
		.select([
			"id",
			"parent_id",
			"sort_order",
			"type",
			"label",
			"custom_url",
			"reference_collection",
			"reference_id",
			"target",
			"locale",
		])
		.where("menu_id", "=", menu.id)
		.orderBy("sort_order", "asc")
		.orderBy("id", "asc")
		.execute();

	return {
		menuId: menu.id,
		name: menu.name,
		label: menu.label,
		locale: menu.locale,
		updatedAt: menu.updated_at,
		items: itemRows.map((row) => ({
			id: row.id,
			parentId: row.parent_id ?? null,
			sortOrder: Number(row.sort_order ?? 0),
			type: row.type,
			label: row.label,
			customUrl: row.custom_url ?? null,
			referenceCollection: row.reference_collection ?? null,
			referenceId: row.reference_id ?? null,
			target: row.target ?? null,
			locale: row.locale,
		})),
	};
}

async function deleteMenuSnapshot(db: HostDb, snapshot: MenuSnapshot): Promise<boolean> {
	const adapter = atomicBatchAdapter(db);
	if (adapter) {
		const itemsDelete = db
			.deleteFrom("_emdash_menu_items")
			.where("menu_id", "=", snapshot.menuId)
			.where((eb) =>
				eb.exists(
					eb
						.selectFrom("_emdash_menus")
						.select("id")
						.whereRef("_emdash_menus.id", "=", "_emdash_menu_items.menu_id")
						.where("_emdash_menus.id", "=", snapshot.menuId)
						.where("_emdash_menus.name", "=", snapshot.name)
						.where("_emdash_menus.locale", "=", snapshot.locale)
						.where("_emdash_menus.updated_at", "=", snapshot.updatedAt),
				),
			)
			.compile();
		const menuDelete = db
			.deleteFrom("_emdash_menus")
			.where("id", "=", snapshot.menuId)
			.where("name", "=", snapshot.name)
			.where("locale", "=", snapshot.locale)
			.where("updated_at", "=", snapshot.updatedAt)
			.compile();
		await adapter.executeAtomicBatch([itemsDelete, menuDelete]);
		const remaining = await db
			.selectFrom("_emdash_menus")
			.select("id")
			.where("id", "=", snapshot.menuId)
			.executeTakeFirst();
		if (remaining) return false;
		invalidateMenuObjectCache();
		return true;
	}

	let deleted = false;
	try {
		await db.transaction().execute(async (trx) => {
			const menuResult = await trx
				.deleteFrom("_emdash_menus")
				.where("id", "=", snapshot.menuId)
				.where("name", "=", snapshot.name)
				.where("locale", "=", snapshot.locale)
				.where("updated_at", "=", snapshot.updatedAt)
				.executeTakeFirst();
			if (Number(menuResult.numDeletedRows ?? 0n) === 0) {
				throw new MenuChangedDuringDeleteError();
			}
			await trx
				.deleteFrom("_emdash_menu_items")
				.where("menu_id", "=", snapshot.menuId)
				.execute();
			deleted = true;
		});
	} catch (error) {
		if (error instanceof MenuChangedDuringDeleteError) return false;
		throw error;
	}
	if (deleted) invalidateMenuObjectCache();
	return deleted;
}

/**
 * Production site-operations repository over EmDash's native repositories and
 * the D1/SQLite Kysely database resolved per request via `getDb()`.
 */
export function createSiteOperationsRepository(db: HostDb): SiteOperationsRepository {
	const storage = storageRepositories(db);
	const content = new ContentRepository(db);
	const options = new OptionsRepository(db);

	return {
		inquiries: storage.inquiries,
		inquiryAudit: storage.inquiryAudit,
		inquiryNotifications: storage.inquiryNotifications,
		rateLimits: storage.rateLimits,
		operationRuns: storage.operationRuns,
		operationItems: storage.operationItems,
		siteConfig: storage.siteConfig,

		async listMenus(locale) {
			let query = db
				.selectFrom("_emdash_menus")
				.select(["id", "name", "label", "locale"]);
			if (locale) query = query.where("locale", "=", locale);
			const rows = await query.orderBy("name", "asc").orderBy("locale", "asc").execute();
			return rows.map((row) => ({
				id: row.id,
				name: row.name,
				label: row.label,
				locale: row.locale,
			}));
		},

		async applyMenus(seed: SeedFile, applyOptions?: { readonly includeContent?: boolean }) {
			return applySeed(db, seed, {
				includeContent: applyOptions?.includeContent ?? false,
				onConflict: "skip",
			});
		},

		getMenuSnapshot: (name, locale) => getMenuSnapshot(db, name, locale),

		deleteMenuSnapshot: (snapshot) => deleteMenuSnapshot(db, snapshot),

		async getSiteSettingOptions(keys) {
			const result: Record<string, unknown> = {};
			const values = await Promise.all(
				keys.map(async (key) => ({ key, value: await options.get(`site:${key}`) })),
			);
			for (const { key, value } of values) {
				if (value !== null && value !== undefined) result[key] = value;
			}
			return result;
		},

		async setSiteSettingOptions(updates, deletions = []) {
			const payload: Record<string, unknown> = {};
			for (const [key, value] of Object.entries(updates)) {
				if (value !== undefined) payload[key] = value;
			}
			for (const key of deletions) payload[key] = null;
			await setSiteSettings(payload as Parameters<typeof setSiteSettings>[0], db);
		},

		async hasCollection(slug) {
			const row = await db
				.selectFrom("_emdash_collections")
				.select("slug")
				.where("slug", "=", slug)
				.executeTakeFirst();
			return Boolean(row);
		},

		async findContentBySlug(collection, slug, locale) {
			const item = await content.findBySlug(collection, slug, locale);
			return toContentSnapshot(collection, item);
		},

		async findContentById(collection, id) {
			const item = await content.findById(collection, id);
			return toContentSnapshot(collection, item);
		},

		async findTrashedContentBySlug(collection, slug, locale) {
			const live = await content.findBySlug(collection, slug, locale);
			if (live) return null;
			const trashed = await content.findBySlugIncludingTrashed(collection, slug, locale);
			if (!trashed) return null;
			return { id: trashed.id, status: trashed.status };
		},

		async applySeedContent(seed: SeedFile): Promise<SeedApplyResult> {
			return applySeed(db, seed, { includeContent: true, onConflict: "skip" });
		},

		async softDeleteContent(collection, id) {
			return content.delete(collection, id);
		},
	};
}

export type SiteOperationsHostDb = HostDb;
export { getDb };
