/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Moves an item before another one, or to the end when that one is missing. */
export function moveBefore<T extends { readonly id: string }>(items: readonly T[], id: string, before: string | undefined): T[] {
	const moved = items.find(item => item.id === id);
	if (!moved || id === before) {
		return [...items];
	}
	const others = items.filter(item => item !== moved);
	const index = others.findIndex(item => item.id === before);
	others.splice(index < 0 ? others.length : index, 0, moved);
	return others;
}
