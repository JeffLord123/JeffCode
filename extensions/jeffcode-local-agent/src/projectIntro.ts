/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import * as path from 'path';

/** What people write for agents. */
const notes = ['AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md'];
/** What tells about the project when nobody wrote for agents. */
const readme = 'README.md';
const maxCharacters = 24_000;
/** A tenth of the context at most, at about three characters per token. */
const contextShare = 0.1 * 3;
const maxEntries = 80;
const commits = 10;
const gitTimeout = 5000;

/** The files at the root and the main folders, with how many files each one has. */
export function outlineFiles(files: readonly string[]): string {
	const outline = (depth: number) => {
		const counts = new Map<string, number>();
		for (const file of files) {
			const folders = file.split('/').slice(0, -1);
			for (let level = 1; level <= Math.min(depth, folders.length); level++) {
				const folder = `${folders.slice(0, level).join('/')}/`;
				counts.set(folder, (counts.get(folder) ?? 0) + 1);
			}
		}
		return [...counts].sort(([a], [b]) => a < b ? -1 : 1).map(([folder, count]) => `${folder} (${count} ${count === 1 ? 'file' : 'files'})`);
	};
	const root = files.filter(file => !file.includes('/')).sort();
	const detailed = outline(2);
	const entries = [...detailed.length + root.length > maxEntries ? outline(1) : detailed, ...root];
	return [...entries.slice(0, maxEntries), ...(entries.length > maxEntries ? [`[${entries.length - maxEntries} more]`] : [])].join('\n');
}

/** The last commits. Nothing that the project sets up is run for it. */
function readCommits(folder: string): Promise<string> {
	return new Promise(resolve => execFile('git', ['-c', 'core.fsmonitor=false', '--no-pager', 'log', `-${commits}`, '--no-show-signature', '--no-color', '--format=%cs %<(150,trunc)%s'],
		{ cwd: folder, timeout: gitTimeout, windowsHide: true }, (error, output) => resolve(error ? '' : output.split('\n').map(line => line.trimEnd()).join('\n').trim())));
}

async function readNote(folder: string, name: string): Promise<string> {
	try {
		return (await fs.readFile(path.join(folder, name), 'utf8')).replace(/^\uFEFF/, '').trim();
	} catch {
		return '';
	}
}

/** What an agent should know of a project before it starts: its notes, its main folders and its last commits. */
export async function readProjectIntro(folder: string, contextLength: number, listFiles: (folder: string) => Promise<readonly string[]>): Promise<string> {
	const [found, files, log] = await Promise.all([
		Promise.all(notes.map(async name => ({ name, text: await readNote(folder, name) }))),
		listFiles(folder).catch(() => []),
		readCommits(folder),
	]);
	// The same notes are often kept under several names.
	let written = found.filter(({ text }, index) => text && found.findIndex(other => other.text === text) === index);
	if (!written.length) {
		const text = await readNote(folder, readme);
		written = text ? [{ name: readme, text }] : [];
	}
	const outline = outlineFiles(files);
	const parts = [...(outline ? [`Main folders and files:\n${outline}`] : []), ...(log ? [`Last commits:\n${log}`] : [])];
	let room = Math.min(maxCharacters, Math.floor(contextLength * contextShare));
	const limited: string[] = [];
	for (const part of parts) {
		const text = part.substring(0, Math.floor(room / 2)); // The notes keep a good part of the room.
		limited.push(text);
		room -= text.length;
	}
	for (const { name, text } of written) {
		if (room > 0) {
			limited.push(`${name}, written for this project:\n${text.length > room ? `${text.substring(0, room)}\n[Cut. Read ${name} for the rest.]` : text}`);
			room -= text.length;
		}
	}
	return limited.join('\n\n');
}
