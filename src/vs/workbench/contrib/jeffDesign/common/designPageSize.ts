/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** An exact size of the page (`innerWidth` x `innerHeight`), in CSS px. */
export interface IDesignPageSize {
	readonly width: number;
	/** Fills the height of the browser when `undefined`. */
	readonly height: number | undefined;
}

/** Sizes offered in the dropdown of the Rulers button. */
export const DESIGN_PAGE_SIZES: readonly { readonly width: number; readonly height: number }[] = [
	{ width: 1368, height: 768 },
	{ width: 1920, height: 1080 },
	{ width: 1440, height: 900 },
	{ width: 1280, height: 720 },
	{ width: 768, height: 1024 },
	{ width: 390, height: 844 },
];

const minPageSize = 50;
const maxPageSize = 9999;

/** Identifies a size in context keys and command ids, e.g. `1368x768`; empty when the page has no fixed size. */
export function designPageSizeKey(size: { readonly width?: number; readonly height?: number } | undefined): string {
	return size?.width || size?.height ? `${size.width ?? 'auto'}x${size.height ?? 'auto'}` : '';
}

/** Reads a size typed by the user: `1368x768`, `1368 × 768`, `1368 768`, or `1368` for the width only. */
export function parseDesignPageSize(text: string): IDesignPageSize | undefined {
	const groups = /^\s*(?<width>\d+)(?:(?:\s*[x×*,;]\s*|\s+)(?<height>\d+))?\s*(?:px)?\s*$/i.exec(text)?.groups;
	if (!groups) {
		return undefined;
	}
	const width = Number(groups.width);
	const height = groups.height === undefined ? undefined : Number(groups.height);
	const valid = (value: number) => value >= minPageSize && value <= maxPageSize;
	return valid(width) && (height === undefined || valid(height)) ? { width, height } : undefined;
}
