/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'fs';
import * as path from 'path';
import { HarnessId, IConversationSummary, IStorageUse, TranscriptItem } from './protocol';

/** A conversation as it is kept on the disk. The first three come first in the file, see `readSummary`. */
export interface IConversation {
	readonly id: string;
	readonly title: string;
	readonly date: number;
	readonly harness: HarnessId;
	/** Missing in the conversations of the first versions. */
	readonly model?: string;
	readonly items: readonly TranscriptItem[];
	/** What the harness needs to go on, see `IHarness.save`. */
	readonly session: unknown;
}

const summaryLength = 4096;
const day = 24 * 60 * 60 * 1000;

/** Reads the name and the date of a conversation without its pictures, which can take megabytes. */
export function parseSummary(start: string): IConversationSummary | undefined {
	const groups = /^\{"id":(?<id>"(?:[^"\\]|\\.)*"),"title":(?<title>"(?:[^"\\]|\\.)*"),"date":(?<date>\d+)/.exec(start)?.groups;
	return groups && { id: JSON.parse(groups.id), title: JSON.parse(groups.title), date: Number(groups.date) };
}

/** The conversations of a project, one file each. */
export class ConversationStore {

	constructor(readonly directory: string) { }

	async save({ id, title, date, ...rest }: IConversation): Promise<void> {
		await fs.mkdir(this.directory, { recursive: true });
		const file = this._file(id);
		await fs.writeFile(`${file}.tmp`, JSON.stringify({ id, title, date, ...rest }));
		await fs.rename(`${file}.tmp`, file);
	}

	async load(id: string): Promise<IConversation | undefined> {
		try {
			return JSON.parse(await fs.readFile(this._file(id), 'utf8')) as IConversation;
		} catch {
			return undefined;
		}
	}

	async delete(id: string): Promise<void> {
		await fs.rm(this._file(id), { force: true });
		await fs.rm(this.historyDirectory(id), { recursive: true, force: true });
	}

	/** Where the files of the project are kept as they were before a conversation, see `FileHistory`. */
	historyDirectory(id: string): string {
		return path.join(this.directory, 'files', path.basename(id));
	}

	/** The latest first. */
	async list(): Promise<IConversationSummary[]> {
		const names = (await fs.readdir(this.directory).catch(() => [])).filter(name => name.endsWith('.json'));
		const summaries = await Promise.all(names.map(name => this._readSummary(path.basename(name, '.json'))));
		return summaries.filter(summary => !!summary).sort((a, b) => b.date - a.date);
	}

	/** What a conversation takes on the disk, in bytes, with the files it keeps to undo its changes. */
	async measure(id: string): Promise<number> {
		const directory = this.historyDirectory(id);
		const files = [this._file(id), ...(await fs.readdir(directory).catch(() => [])).map(name => path.join(directory, name))];
		const sizes = await Promise.all(files.map(file => fs.stat(file).then(stat => stat.size, () => 0)));
		return sizes.reduce((sum, size) => sum + size, 0);
	}

	private async _readSummary(id: string): Promise<IConversationSummary | undefined> {
		try {
			const handle = await fs.open(this._file(id));
			try {
				const { buffer, bytesRead } = await handle.read(Buffer.alloc(summaryLength), 0, summaryLength, 0);
				const summary = parseSummary(buffer.toString('utf8', 0, bytesRead));
				if (summary) {
					return summary;
				}
			} finally {
				await handle.close();
			}
		} catch {
			return undefined;
		}
		const conversation = await this.load(id);
		return conversation && { id: conversation.id, title: conversation.title, date: conversation.date };
	}

	private _file(id: string): string {
		return path.join(this.directory, `${path.basename(id)}.json`);
	}
}

/** A conversation that was not used for too long, in the project of its store. */
export interface IExpiredConversation {
	readonly store: ConversationStore;
	readonly id: string;
}

/** The conversations of every project of this computer. */
export class ConversationArchive {

	/**
	 * @param _workspaces where the editor keeps what belongs to each project, one directory each.
	 * @param _extension name of the directory of this extension in them.
	 * @param _own the store of this window.
	 */
	constructor(private readonly _workspaces: string, private readonly _extension: string, private readonly _own: ConversationStore) { }

	async measure(): Promise<IStorageUse> {
		let count = 0;
		let bytes = 0;
		for (const store of await this._findStores()) {
			const conversations = await store.list();
			count += conversations.length;
			bytes += (await Promise.all(conversations.map(({ id }) => store.measure(id)))).reduce((sum, size) => sum + size, 0);
		}
		return { count, bytes };
	}

	/**
	 * Finds what was not used for a number of days.
	 * @param open the conversations that are open in this window, which stay.
	 */
	async findExpired(days: number, open: ReadonlySet<string>): Promise<IExpiredConversation[]> {
		const limit = Date.now() - days * day;
		const expired: IExpiredConversation[] = [];
		for (const store of days > 0 ? await this._findStores() : []) {
			expired.push(...(await store.list()).filter(({ id, date }) => date < limit && !open.has(id)).map(({ id }) => ({ store, id })));
		}
		return expired;
	}

	private async _findStores(): Promise<ConversationStore[]> {
		const names = await fs.readdir(this._workspaces).catch(() => []);
		const directories = new Set([this._own.directory, ...names.map(name => path.join(this._workspaces, name, this._extension, path.basename(this._own.directory)))]);
		return [...directories].map(directory => new ConversationStore(directory));
	}
}
