/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { encodeWav } from '../../common/wav.js';

suite('JeffCode wav', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('writes the header and the samples, limited to what 16 bits can hold', () => {
		const bytes = encodeWav([new Float32Array([0, 1]), new Float32Array([-2])], 16_000);
		const view = new DataView(bytes.buffer);
		const text = (start: number) => String.fromCharCode(...bytes.subarray(start, start + 4));
		assert.deepStrictEqual({
			texts: [text(0), text(8), text(12), text(36)],
			sizes: [bytes.length, view.getUint32(4, true), view.getUint32(40, true)],
			rates: [view.getUint32(24, true), view.getUint32(28, true)],
			samples: [view.getInt16(44, true), view.getInt16(46, true), view.getInt16(48, true)],
		}, { texts: ['RIFF', 'WAVE', 'fmt ', 'data'], sizes: [50, 42, 6], rates: [16_000, 32_000], samples: [0, 32767, -32767] });
	});
});
