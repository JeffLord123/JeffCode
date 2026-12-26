/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Finds the `@file` and `@"file with spaces"` of a message. */
export function findMentions(text: string): string[] {
	const paths = [...text.matchAll(/(?:^|[\s(])@(?:"(?<quoted>[^"\n]+)"|(?<plain>[^\s"]+))/g)]
		.map(match => match.groups?.quoted ?? match.groups?.plain?.replace(/[.,;:!?)]+$/, '') ?? '');
	return [...new Set(paths.filter(path => !!path))];
}

/** How well a path answers a search, or `undefined` when it does not. */
function score(path: string, query: string): number | undefined {
	const lower = path.toLowerCase();
	const name = lower.substring(lower.lastIndexOf('/') + 1);
	const closeness = 1 / (1 + path.length);
	if (name.startsWith(query)) {
		return 4 + closeness;
	}
	if (name.includes(query)) {
		return 3 + closeness;
	}
	if (lower.includes(query)) {
		return 2 + closeness;
	}
	let index = -1;
	for (const character of query) {
		index = lower.indexOf(character, index + 1);
		if (index < 0) {
			return undefined;
		}
	}
	return 1 + closeness;
}

/** The files and folders that answer a search best; folders end with a slash. */
export function rankFiles(files: readonly string[], query: string, count: number): string[] {
	const folders = new Set<string>();
	for (const file of files) {
		for (let end = file.lastIndexOf('/'); end > 0; end = file.lastIndexOf('/', end - 1)) {
			const folder = file.substring(0, end + 1);
			if (folders.has(folder)) {
				break;
			}
			folders.add(folder);
		}
	}
	const searched = query.toLowerCase().replace(/\\/g, '/');
	return [...files, ...folders]
		.map(path => ({ path, value: score(path.replace(/\/$/, ''), searched) }))
		.filter((entry): entry is { path: string; value: number } => entry.value !== undefined)
		.sort((a, b) => b.value - a.value || a.path.localeCompare(b.path))
		.slice(0, count).map(entry => entry.path);
}
