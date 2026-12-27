/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Dirent, promises as fs } from 'fs';
import * as path from 'path';

/** What tools fill by themselves: thousands of files, that are not the work of anyone. */
const skippedFolders = new Set(['.git', 'node_modules', '.venv']);

/** Reading a larger project before and after each command would slow the agent down. */
const maxEntries = 20_000;

export interface IProjectSnapshot {
	readonly files: ReadonlySet<string>;
	readonly folders: ReadonlySet<string>;
}

/** The files and folders of a project, or nothing when it is too large or not readable. Links are left out: they can lead elsewhere. */
export async function readSnapshot(root: string): Promise<IProjectSnapshot | undefined> {
	const files = new Set<string>();
	const folders = new Set<string>();
	const waiting = [root];
	for (let folder = waiting.pop(); folder !== undefined; folder = waiting.pop()) {
		let entries: Dirent[];
		try {
			entries = await fs.readdir(folder, { withFileTypes: true });
		} catch {
			return undefined; // What is in it would look new the next time.
		}
		for (const entry of entries) {
			const file = path.join(folder, entry.name);
			if (entry.isDirectory()) {
				if (!skippedFolders.has(entry.name)) {
					folders.add(file);
					waiting.push(file);
				}
			} else if (entry.isFile()) {
				files.add(file);
			}
		}
		if (files.size + folders.size > maxEntries) {
			return undefined;
		}
	}
	return { files, folders };
}
