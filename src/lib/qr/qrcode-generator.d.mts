export interface QrCodeSvgOptions {
	readonly cellSize?: number;
	readonly margin?: number;
	readonly scalable?: boolean;
	readonly alt?: { readonly text?: string; readonly id?: string };
	readonly title?: { readonly text?: string; readonly id?: string };
}

export interface QrCodeGenerator {
	addData(data: string, mode?: string): void;
	make(): void;
	getModuleCount(): number;
	isDark(row: number, column: number): boolean;
	createSvgTag(options?: QrCodeSvgOptions): string;
}

declare const qrcode: (
	typeNumber: number,
	errorCorrectionLevel: "L" | "M" | "Q" | "H",
) => QrCodeGenerator;

export default qrcode;
