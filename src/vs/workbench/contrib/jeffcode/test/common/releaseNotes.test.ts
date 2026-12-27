/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { releaseNotes, shouldShowNotes } from '../../common/releaseNotes.js';

suite('JeffCode - Release notes', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('are shown once after an update, and not after the first installation', () => {
		const { release } = releaseNotes[0];
		assert.deepStrictEqual([
			shouldShowNotes(release, undefined, false), shouldShowNotes(release, '0.7.4', false), shouldShowNotes(release, release, false),
			shouldShowNotes(release, undefined, true), shouldShowNotes('0.0.1', undefined, false), shouldShowNotes(undefined, undefined, false),
		], [true, true, false, false, false, false]);
	});
});
