export type SkinKey =
	| "klein"
	| "prussian"
	| "vandyke"
	| "burgundy"
	| "china"
	| "marrs"
	| "violet"
	| "hermes"
	| "tiffany"
	| "schoen";

export type MaterialKey =
	| "base"
	| "industrial-crisp"
	| "soft-elevated"
	| "glass-clean"
	| "editorial-flat";

export type ModeKey = "light" | "dark" | "system";
export type ShapeKey = "sharp" | "refined" | "soft" | "editorial";
export type DensityKey = "comfortable" | "compact";
export type MotionKey = "system" | "standard" | "reduced";

export interface SkinDefinition {
	readonly key: SkinKey;
	readonly name: string;
	readonly primary: string;
	readonly primaryText: string;
	readonly primaryTextDark: string;
	readonly onPrimary: string;
}

export interface MaterialDefinition {
	readonly key: MaterialKey;
	readonly name: string;
}

export interface ShapeDefinition {
	readonly key: ShapeKey;
	readonly name: string;
}

export const SKINS: readonly SkinDefinition[] = [
	{
		key: "klein",
		name: "科技蓝",
		primary: "#002FA7",
		primaryText: "#002FA7",
		primaryTextDark: "#3E77F2",
		onPrimary: "#FFFFFF",
	},
	{
		key: "prussian",
		name: "普鲁蓝",
		primary: "#003153",
		primaryText: "#003153",
		primaryTextDark: "#5380A7",
		onPrimary: "#FFFFFF",
	},
	{
		key: "vandyke",
		name: "旷野咖",
		primary: "#492D22",
		primaryText: "#492D22",
		primaryTextDark: "#98776B",
		onPrimary: "#FFFFFF",
	},
	{
		key: "burgundy",
		name: "勃艮红",
		primary: "#800020",
		primaryText: "#800020",
		primaryTextDark: "#CE565F",
		onPrimary: "#FFFFFF",
	},
	{
		key: "china",
		name: "中国红",
		primary: "#E71F18",
		primaryText: "#D8362B",
		primaryTextDark: "#E34235",
		onPrimary: "#FFFFFF",
	},
	{
		key: "marrs",
		name: "马尔绿",
		primary: "#01847F",
		primaryText: "#00817C",
		primaryTextDark: "#138A85",
		onPrimary: "#FFFFFF",
	},
	{
		key: "violet",
		name: "高贵紫",
		primary: "#8B5CF6",
		primaryText: "#8158E2",
		primaryTextDark: "#8A62EC",
		onPrimary: "#FFFFFF",
	},
	{
		key: "hermes",
		name: "爱马橙",
		primary: "#E85827",
		primaryText: "#CF4000",
		primaryTextDark: "#E85827",
		onPrimary: "#14100D",
	},
	{
		key: "tiffany",
		name: "蒂芙蓝",
		primary: "#81D8D0",
		primaryText: "#218079",
		primaryTextDark: "#81D8D0",
		onPrimary: "#14100D",
	},
	{
		key: "schoen",
		name: "申布黄",
		primary: "#FBD26A",
		primaryText: "#946E00",
		primaryTextDark: "#FBD26A",
		onPrimary: "#14100D",
	},
] as const;

export const MATERIALS: readonly MaterialDefinition[] = [
	{ key: "base", name: "Base" },
	{ key: "industrial-crisp", name: "Industrial Crisp" },
	{ key: "soft-elevated", name: "Soft Elevated" },
	{ key: "glass-clean", name: "Glass Clean" },
	{ key: "editorial-flat", name: "Editorial Flat" },
] as const;

export const MODES: readonly ModeKey[] = ["light", "dark", "system"] as const;

export const SHAPES: readonly ShapeDefinition[] = [
	{ key: "sharp", name: "锐利方正" },
	{ key: "refined", name: "精致圆角" },
	{ key: "soft", name: "柔和圆润" },
	{ key: "editorial", name: "编辑式" },
] as const;

export const DENSITIES: readonly DensityKey[] = ["comfortable", "compact"] as const;
export const MOTIONS: readonly MotionKey[] = ["system", "standard", "reduced"] as const;

export const SKIN_KEYS: readonly SkinKey[] = SKINS.map((skin) => skin.key);
export const MATERIAL_KEYS: readonly MaterialKey[] = MATERIALS.map((material) => material.key);
export const SHAPE_KEYS: readonly ShapeKey[] = SHAPES.map((shape) => shape.key);

export function isSkinKey(value: unknown): value is SkinKey {
	return typeof value === "string" && (SKIN_KEYS as readonly string[]).includes(value);
}

export function isMaterialKey(value: unknown): value is MaterialKey {
	return typeof value === "string" && (MATERIAL_KEYS as readonly string[]).includes(value);
}

export function isModeKey(value: unknown): value is ModeKey {
	return typeof value === "string" && (MODES as readonly string[]).includes(value);
}

export function isShapeKey(value: unknown): value is ShapeKey {
	return typeof value === "string" && (SHAPE_KEYS as readonly string[]).includes(value);
}

export function isDensityKey(value: unknown): value is DensityKey {
	return typeof value === "string" && (DENSITIES as readonly string[]).includes(value);
}

export function isMotionKey(value: unknown): value is MotionKey {
	return typeof value === "string" && (MOTIONS as readonly string[]).includes(value);
}
