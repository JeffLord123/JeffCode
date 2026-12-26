/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IDiffLine } from './protocol';

const contextLines = 2;
const maxLines = 400;

/** The lines that change between two texts that differ in one place, with a few lines around. */
export function diffLines(before: string, after: string): IDiffLine[] {
	const old = before ? before.split(/\r?\n/) : [];
	const now = after ? after.split(/\r?\n/) : [];
	let start = 0;
	while (start < old.length && start < now.length && old[start] === now[start]) {
		start++;
	}
	let end = 0;
	while (end < old.length - start && end < now.length - start && old[old.length - 1 - end] === now[now.length - 1 - end]) {
		end++;
	}
	const lines: IDiffLine[] = [
		...old.slice(Math.max(0, start - contextLines), start).map(text => ({ kind: 'same' as const, text })),
		...old.slice(start, old.length - end).map(text => ({ kind: 'removed' as const, text })),
		...now.slice(start, now.length - end).map(text => ({ kind: 'added' as const, text })),
		...now.slice(now.length - end, now.length - end + contextLines).map(text => ({ kind: 'same' as const, text })),
	];
	return lines.length > maxLines ? [...lines.slice(0, maxLines), { kind: 'same', text: '…' }] : lines;
}
