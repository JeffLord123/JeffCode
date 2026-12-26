/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export interface IEmulatedPageLayout {
	/** Screen px per page px with which the whole page fits in the pane, at most 1. */
	readonly fitScale: number;
	/** Screen px per page px the page is shown with. */
	readonly screenScale: number;
	/** Workbench px per page px: differs from {@link screenScale} when the interface is zoomed. */
	readonly layoutScale: number;
	/** Size of the view on the page, in workbench px. */
	readonly width: number;
	readonly height: number;
}

/** Keeps a size that is whole in screen px from being rounded down because of the zoom of the interface. */
const roundingMargin = 0.01;

/**
 * Places a page of a given size in the pane of the browser. A scale of 1 is the size at which the
 * page shows without emulation, one screen px per page px, whatever the zoom of the interface.
 *
 * @param device Size of the page in page px; a missing side fills the pane.
 * @param pane Available room, in workbench px.
 * @param hostZoom Screen px per workbench px (`window.zoomLevel`).
 * @param scale Screen px per page px, or `undefined` to fit the page in the pane.
 */
export function computeEmulatedPageLayout(device: { readonly width?: number; readonly height?: number }, pane: { readonly width: number; readonly height: number }, hostZoom: number, scale: number | undefined): IEmulatedPageLayout {
	const fitScale = pane.width > 0 && pane.height > 0
		? Math.min(device.width ? pane.width * hostZoom / device.width : 1, device.height ? pane.height * hostZoom / device.height : 1, 1)
		: 1;
	const screenScale = scale ?? fitScale;
	const sideOf = (size: number | undefined, available: number) => size ? Math.min((size * screenScale + roundingMargin) / hostZoom, available) : available;
	return {
		fitScale,
		screenScale,
		layoutScale: screenScale / hostZoom,
		width: sideOf(device.width, pane.width),
		height: sideOf(device.height, pane.height),
	};
}

/** Pointer moves up to this long, in px, resize the page by as many px. */
const preciseMove = 2;

/**
 * How much a page grows, in page px, when the pointer dragging its edge moves by `delta`. Moved
 * slowly, the page is resized by one px at a time, so every size can be reached; moved faster, its
 * edge follows the pointer.
 *
 * @param delta Move of the pointer since the previous one, in workbench px.
 * @param ratio Page px by which the page must grow for its edge to move by one workbench px.
 */
export function computeResizeStep(delta: number, ratio: number): number {
	const distance = Math.abs(delta);
	return Math.sign(delta) * (Math.min(distance, preciseMove) + Math.max(0, distance - preciseMove) * Math.max(1, ratio));
}

/** Browsers round the sizes of elements down to 1/64 px. */
const layoutPrecision = 1 / 64;

/**
 * What the size of an element lost to the rounding of the browser. In a zoomed window, sizes are
 * fractions of CSS px, and this loss is enough to make a page one px smaller than its room.
 *
 * @param size Size given to the element, in CSS px.
 * @param measured Size of the element once laid out, in CSS px.
 */
export function getLostPrecision(size: number | undefined, measured: number | undefined): number {
	const lost = (size ?? 0) - (measured ?? 0);
	return lost > 0 && lost <= layoutPrecision ? lost : 0;
}

/** The largest size in whole screen px within `value`, both in CSS px of a window zoomed by `zoomFactor`. */
export function floorToScreenPixel(value: number, zoomFactor: number): number {
	// The margin keeps errors of floating point from costing a px
	return Math.floor(value * zoomFactor + 0.001) / zoomFactor;
}
