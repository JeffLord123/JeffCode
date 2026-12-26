/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { computeEmulatedPageLayout, computeResizeStep, floorToScreenPixel, getLostPrecision } from '../../common/browserEmulationLayout.js';

suite('browserEmulationLayout', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('shows a page that fits at one screen px per page px, whatever the zoom of the interface', () => {
		const pane = { width: 1600, height: 900 };
		const zooms = [0.8, 1, 1.2, 1.44, 1.728];
		const sizes = [{ width: 1111, height: 700 }, { width: 1279, height: 719 }];
		// The browser view is given whole screen px, rounded down.
		assert.deepStrictEqual(
			zooms.map(zoom => sizes.map(size => {
				const layout = computeEmulatedPageLayout(size, pane, zoom, undefined);
				return { scale: layout.screenScale, width: Math.floor(layout.width * zoom), height: Math.floor(layout.height * zoom) };
			})),
			zooms.map(() => sizes.map(size => ({ scale: 1, width: size.width, height: size.height })))
		);
	});

	test('shrinks a page larger than the pane, fills the missing sides and follows an explicit scale', () => {
		const pane = { width: 500, height: 400 };
		const layouts = [
			computeEmulatedPageLayout({ width: 2000, height: 800 }, pane, 2, undefined),
			computeEmulatedPageLayout({ width: 250 }, pane, 1, undefined),
			computeEmulatedPageLayout({ width: 500, height: 300 }, pane, 2, 0.5),
			computeEmulatedPageLayout({}, pane, 2, undefined),
			computeEmulatedPageLayout({ width: 300, height: 300 }, { width: 0, height: 0 }, 1, undefined),
		];
		assert.deepStrictEqual(layouts.map(layout => ({ ...layout, width: Math.round(layout.width), height: Math.round(layout.height) })), [
			{ fitScale: 0.5, screenScale: 0.5, layoutScale: 0.25, width: 500, height: 200 },
			{ fitScale: 1, screenScale: 1, layoutScale: 1, width: 250, height: 400 },
			{ fitScale: 1, screenScale: 0.5, layoutScale: 0.25, width: 125, height: 75 },
			{ fitScale: 1, screenScale: 1, layoutScale: 0.5, width: 500, height: 400 },
			{ fitScale: 1, screenScale: 1, layoutScale: 1, width: 0, height: 0 },
		]);
	});

	test('resizes by one px when moved slowly, and follows the pointer when moved fast', () => {
		assert.deepStrictEqual([0, 1, -1, 2, -2, 12, -12].map(delta => computeResizeStep(delta, 2.5)), [0, 1, -1, 2, -2, 27, -27]);
	});

	test('reaches every whole size when a panel of a zoomed window is resized by one screen px at a time', () => {
		const missed = [1, 1.2, 1.44, 1.728, 2.0736].flatMap(zoom => {
			const widths = Array.from({ length: 1000 }, (_, i) => {
				const size = 600.4 + i / zoom;
				// What the browser measures: screen px, rounded down to 1/64
				const measured = Math.floor(size * zoom * 64) / 64 / zoom;
				return Math.round(floorToScreenPixel(measured + getLostPrecision(size, measured) - 6, zoom) * zoom);
			});
			return widths.filter((width, i) => i > 0 && width !== widths[i - 1] + 1);
		});
		assert.deepStrictEqual(missed, []);
	});

	test('does not take a real difference of size for a rounding', () => {
		assert.deepStrictEqual([getLostPrecision(100, 99), getLostPrecision(100, 100.01), getLostPrecision(undefined, 100), getLostPrecision(100, undefined)], [0, 0, 0, 0]);
	});
});
