/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** A piece of a message; those with a path mention a file. */
export interface ITextPart {
	readonly text: string;
	readonly path?: string;
}

/** Cuts a message around its `@file` and `@"file with spaces"`. */
export function splitMentions(text: string): ITextPart[] {
	const parts: ITextPart[] = [];
	let end = 0;
	for (const match of text.matchAll(/(?<=^|[\s(])@(?:"(?<quoted>[^"\n]+)"|(?<plain>[^\s"]+))/g)) {
		const quoted = match.groups?.quoted;
		const path = quoted ?? match.groups?.plain?.replace(/[.,;:!?)]+$/, '');
		if (path) {
			if (match.index > end) {
				parts.push({ text: text.substring(end, match.index) });
			}
			const mention = quoted ? match[0] : `@${path}`;
			parts.push({ text: mention, path });
			end = match.index + mention.length;
		}
	}
	return end < text.length ? [...parts, { text: text.substring(end) }] : parts;
}

/** The files a message mentions. */
export function findMentions(text: string): string[] {
	return [...new Set(splitMentions(text).flatMap(({ path }) => path ? [path] : []))];
}

/** Whether a file is given as a picture or as a document, because a model cannot read it as text. */
export function isAttached(path: string): boolean {
	return /\.(?:png|jpe?g|jfif|webp|gif|avif|bmp|ico|apng|heic|heif|tiff?|ps[db]|pdf)$/i.test(path);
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
export function rankFiles(files: readonly string[], query: string, count: number, withFolders: boolean): string[] {
	const folders = new Set<string>();
	for (const file of withFolders ? files : []) {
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
