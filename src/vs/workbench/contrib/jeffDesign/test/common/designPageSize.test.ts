/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { DESIGN_PAGE_SIZES, designPageSizeKey, parseDesignPageSize } from '../../common/designPageSize.js';

suite('JeffDesign - designPageSize', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads the sizes typed by the user', () => {
		const texts = ['1368x768', ' 1368 × 768 px', '1368 X 768', '1368 768', '1368*768', '1368, 768', '1368', '1368px'];
		assert.deepStrictEqual(texts.map(text => parseDesignPageSize(text)), [
			...Array.from({ length: 6 }, () => ({ width: 1368, height: 768 })),
			{ width: 1368, height: undefined },
			{ width: 1368, height: undefined },
		]);
	});

	test('rejects anything else', () => {
		const texts = ['', 'x768', '1368x', '1368.5x768', '-1368x768', '49x768', '1368x10000', '1x2x3', 'wide'];
		assert.deepStrictEqual(texts.map(text => parseDesignPageSize(text)), texts.map(() => undefined));
	});

	test('identifies the size of the page', () => {
		assert.deepStrictEqual(
			[undefined, {}, { width: 1368 }, { height: 768 }, DESIGN_PAGE_SIZES[0]].map(size => designPageSizeKey(size)),
			['', '', '1368xauto', 'autox768', '1368x768']
		);
	});
});
