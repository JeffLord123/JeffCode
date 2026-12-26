/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'fs';
import * as path from 'path';
import { HarnessId, IConversationSummary, TranscriptItem } from './protocol';

export interface IConversation {
	readonly id: string;
	readonly title: string;
	readonly date: number;
	readonly harness: HarnessId;
	readonly items: readonly TranscriptItem[];
	/** What the harness needs to go on, see `IHarness.save`. */
	readonly session: unknown;
}

const maxConversations = 100;

/** The conversations of a project, one file each. */
export class ConversationStore {

	constructor(private readonly _directory: string) { }

	async save(conversation: IConversation): Promise<void> {
		await fs.mkdir(this._directory, { recursive: true });
		const file = this._file(conversation.id);
		await fs.writeFile(`${file}.tmp`, JSON.stringify(conversation));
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
		return path.join(this._directory, 'files', path.basename(id));
	}

	/** The latest first; those beyond the limit are deleted. */
	async list(): Promise<IConversationSummary[]> {
		const names = (await fs.readdir(this._directory).catch(() => [])).filter(name => name.endsWith('.json'));
		const conversations = (await Promise.all(names.map(name => this.load(path.basename(name, '.json'))))).filter(conversation => !!conversation)
			.sort((a, b) => b.date - a.date).map(({ id, title, date }) => ({ id, title, date }));
		await Promise.all(conversations.slice(maxConversations).map(conversation => this.delete(conversation.id)));
		return conversations.slice(0, maxConversations);
	}

	private _file(id: string): string {
		return path.join(this._directory, `${path.basename(id)}.json`);
	}
}
