/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import { readSnapshot } from './projectSnapshot';

interface IChange {
	/** The message of the user the file was changed for. */
	readonly turn: string;
	readonly file: string;
	/** Name of the copy of the file before the change, or `null` when it did not exist. */
	readonly before: string | null;
	/** The same after the last change of the agent, or its {@link stamp}, which is only compared. */
	readonly after?: string | null;
	/** It appeared while a command of the agent was running: something else may have made it. */
	readonly byCommand?: boolean;
	/** A folder that did not exist: it is only removed once it is empty. */
	readonly isFolder?: boolean;
}

export interface IRestorePlan {
	readonly files: readonly { readonly file: string; readonly before: string | null; readonly byCommand?: boolean }[];
	/** Files that something else than the agent changed after it. */
	readonly changedSince: readonly string[];
}

function same(a: string, b: string): boolean {
	return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

async function read(file: string): Promise<Buffer | undefined> {
	try {
		return await fs.readFile(file);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			return undefined;
		}
		throw error;
	}
}

function hash(content: Buffer | undefined): string | null {
	return content ? createHash('sha256').update(content).digest('hex') : null;
}

/** Tells whether a file changed without reading it: commands can make very large ones. */
async function stamp(file: string): Promise<string | null> {
	const stat = await fs.stat(file).catch(() => undefined);
	return stat ? `${stat.size}@${stat.mtimeMs}` : null;
}

/** The folders that have to be made for a file, the outermost first. */
async function missingFolders(file: string): Promise<string[]> {
	const folder = path.dirname(file);
	return folder === file || await fs.stat(folder).then(() => true, () => false) ? [] : [...await missingFolders(folder), folder];
}

/** Keeps the files of a conversation as they were before the agent changed them, to go back to it. */
export class FileHistory {

	private _changes: Promise<IChange[]> | undefined;
	private _saving: Promise<void> = Promise.resolve();

	constructor(private readonly _directory: string) { }

	/** To be called before the agent changes a file. */
	async before(turn: string, file: string): Promise<void> {
		const changes = await this._load();
		if (changes.some(change => change.turn === turn && same(change.file, file))) {
			return;
		}
		const content = await read(file);
		const before = hash(content);
		if (content && before) {
			await fs.mkdir(this._directory, { recursive: true });
			await fs.writeFile(path.join(this._directory, before), content);
		}
		const folders = before === null ? await missingFolders(file) : [];
		changes.push(...folders.map((folder): IChange => ({ turn, file: folder, before: null, isFolder: true })), { turn, file, before });
		await this._save(changes);
	}

	/**
	 * To be called before the agent runs a command in a folder, to find what it makes there. What it changes, moves
	 * or removes is not known.
	 * @returns what to call once the command stopped.
	 */
	async beforeCommand(turn: string, folder: string): Promise<() => Promise<void>> {
		const before = await readSnapshot(folder);
		return async () => {
			const now = before && await readSnapshot(folder);
			if (!now || [...before.files].some(file => !now.files.has(file))) {
				return; // A file that was moved looks like a new one: removing it would lose it.
			}
			const changes = await this._load();
			const isNew = (file: string) => !changes.some(change => change.turn === turn && same(change.file, file));
			const folders = [...now.folders].filter(file => !before.folders.has(file) && isNew(file));
			const files = [...now.files].filter(file => !before.files.has(file) && isNew(file));
			if (folders.length || files.length) {
				const after = await Promise.all(files.map(stamp));
				changes.push(
					...folders.map((file): IChange => ({ turn, file, before: null, isFolder: true })),
					...files.map((file, index): IChange => ({ turn, file, before: null, after: after[index], byCommand: true })));
				await this._save(changes);
			}
		};
	}

	/** To be called once the agent changed a file. */
	async after(file: string): Promise<void> {
		const changes = await this._load();
		const index = changes.findLastIndex(change => same(change.file, file));
		if (index >= 0) {
			changes[index] = { ...changes[index], after: hash(await read(file)) };
			await this._save(changes);
		}
	}

	/** What undoing some messages would do. */
	async plan(turns: ReadonlySet<string>): Promise<IRestorePlan> {
		const files: { readonly file: string; readonly before: string | null; readonly byCommand?: boolean; after: string | null | undefined }[] = [];
		for (const change of await this._load()) {
			if (turns.has(change.turn) && !change.isFolder) {
				const known = files.find(other => same(other.file, change.file));
				if (known) {
					known.after = change.after;
				} else {
					files.push({ file: change.file, before: change.before, byCommand: change.byCommand, after: change.after });
				}
			}
		}
		const changedSince: string[] = [];
		const needed: IRestorePlan['files'][number][] = [];
		for (const { file, before, byCommand, after } of files) {
			const stamped = await stamp(file);
			const isStamp = !!after?.includes('@');
			const now = before === null && (isStamp || stamped === null) ? stamped : hash(await read(file));
			if (now !== before) {
				needed.push({ file, before, byCommand });
				if ((isStamp ? stamped : now) !== after) {
					changedSince.push(file);
				}
			}
		}
		return { files: needed, changedSince };
	}

	/**
	 * Puts the files back as they were before some messages.
	 * @param remove removes a file that did not exist.
	 */
	async restore(plan: IRestorePlan, turns: ReadonlySet<string>, remove: (file: string) => Promise<void> = file => fs.rm(file, { force: true })): Promise<void> {
		// Read first: either everything can be put back, or nothing is touched.
		const contents = await Promise.all(plan.files.map(({ before }) => before === null ? undefined : fs.readFile(path.join(this._directory, before))));
		for (const [index, { file }] of plan.files.entries()) {
			const content = contents[index];
			if (content) {
				await fs.mkdir(path.dirname(file), { recursive: true });
				await fs.writeFile(file, content);
			} else {
				await remove(file);
			}
		}
		const changes = await this._load();
		const folders = changes.filter(change => change.isFolder && turns.has(change.turn)).map(({ file }) => file);
		for (const folder of folders.sort((a, b) => b.length - a.length)) {
			await fs.rmdir(folder).catch(() => { /* It is gone, or something else is in it. */ });
		}
		const kept = changes.filter(change => !turns.has(change.turn));
		if (kept.length < changes.length) {
			await this._save(kept);
		}
	}

	/** Forgets messages without touching the files: undoing the message before them undoes their changes too. */
	async merge(turns: ReadonlySet<string>, into: string | undefined): Promise<void> {
		const changes = await this._load();
		if (!changes.some(change => turns.has(change.turn))) {
			return;
		}
		const kept: IChange[] = [];
		for (const change of changes) {
			if (!turns.has(change.turn)) {
				kept.push(change);
			} else if (into) {
				const index = kept.findIndex(other => other.turn === into && same(other.file, change.file));
				if (index < 0) {
					kept.push({ ...change, turn: into });
				} else {
					kept[index] = { ...kept[index], after: change.after };
				}
			}
		}
		await this._save(kept);
	}

	private _load(): Promise<IChange[]> {
		this._changes ??= read(this._index).then(content => content ? JSON.parse(content.toString('utf8')) as IChange[] : []);
		return this._changes;
	}

	private _save(changes: IChange[]): Promise<void> {
		this._changes = Promise.resolve(changes);
		// One at a time: an agent can use several tools at once.
		const saved = this._saving.then(async () => {
			await fs.mkdir(this._directory, { recursive: true });
			await fs.writeFile(`${this._index}.tmp`, JSON.stringify(changes));
			await fs.rename(`${this._index}.tmp`, this._index);
		});
		this._saving = saved.catch(() => { /* The next one tries again. */ });
		return saved;
	}

	private get _index(): string {
		return path.join(this._directory, 'changes.json');
	}
}
