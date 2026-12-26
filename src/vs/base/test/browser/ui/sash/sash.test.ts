/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { getZoomFactor, setZoomFactor } from '../../../../browser/browser.js';
import { Orientation, Sash } from '../../../../browser/ui/sash/sash.js';
import { mainWindow } from '../../../../browser/window.js';
import { toDisposable } from '../../../../common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../common/utils.js';

suite('Sash', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('keeps leased and pre-existing classes until their owners release them', () => {
		const container = document.createElement('div');
		const sash = store.add(new Sash(container, { getVerticalSashLeft: () => 0 }, { orientation: Orientation.VERTICAL }));
		const firstLease = store.add(sash.addClass('leased'));
		const secondLease = store.add(sash.addClass('leased'));
		const preExistingClassLease = store.add(sash.addClass('vertical'));
		const sashElement = container.querySelector('.monaco-sash');
		const leasedClassStates = [sashElement?.classList.contains('leased')];

		firstLease.dispose();
		leasedClassStates.push(sashElement?.classList.contains('leased'));

		secondLease.dispose();
		leasedClassStates.push(sashElement?.classList.contains('leased'));

		preExistingClassLease.dispose();

		assert.deepStrictEqual({
			leasedClassStates,
			preExistingClassAfterRelease: sashElement?.classList.contains('vertical'),
		}, {
			leasedClassStates: [true, true, false],
			preExistingClassAfterRelease: true,
		});
	});

	test('follows the pointer by screen px in a zoomed window', () => {
		const container = document.createElement('div');
		document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));
		const sash = store.add(new Sash(container, { getVerticalSashLeft: () => 0 }, { orientation: Orientation.VERTICAL }));
		const initialZoomFactor = getZoomFactor(mainWindow);
		store.add(toDisposable(() => setZoomFactor(initialZoomFactor, mainWindow)));
		const moves: number[] = [];
		store.add(sash.onDidChange(e => moves.push(Math.round((e.currentX - e.startX) * 1000) / 1000)));
		const drag = (zoomFactor: number) => {
			setZoomFactor(zoomFactor, mainWindow);
			container.querySelector('.monaco-sash')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 100, screenX: 125 }));
			for (const screenX of [126, 127, 130]) {
				mainWindow.dispatchEvent(new MouseEvent('mousemove', { clientX: Math.floor(screenX / 1.25), screenX }));
			}
			mainWindow.dispatchEvent(new MouseEvent('mouseup'));
			return moves.splice(0);
		};

		assert.deepStrictEqual([drag(1.25), drag(1)], [[0.8, 1.6, 4], [0, 1, 4]]);
	});
});
