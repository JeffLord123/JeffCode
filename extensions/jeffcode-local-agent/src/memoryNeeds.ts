/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { runLms } from './lmStudio';
import { readTableOutsideCard } from './modelFile';
import { IMemoryNeed } from './protocol';

/** Those kept under the first name counted tables that never go on the graphics card. */
const cacheKey = 'memoryNeeds.2';
const gibibyte = 1024 ** 3;

/** What to look for the need of: a model, with some settings. */
export interface IMemoryQuestion {
	readonly model: string;
	readonly contextLength: number;
	/** Share on the graphics card; when it is automatic, what all of it needs there. */
	readonly gpu: number | undefined;
}

/** Reads what `lms load --estimate-only` answers. */
export function parseEstimate(text: string): IMemoryNeed | undefined {
	const read = (label: string) => {
		const groups = new RegExp(`Estimated ${label} Memory:\\s*(?<value>[\\d.,]+)\\s*(?<unit>[KMGT])iB`, 'i').exec(text)?.groups;
		return groups && Number(groups.value.replace(/,/g, '')) * 1024 ** ('KMGT'.indexOf(groups.unit.toUpperCase()) + 1);
	};
	const gpu = read('GPU');
	const total = read('Total');
	return total === undefined ? undefined : { gpu: gpu ?? 0, total };
}

/**
 * How much memory the models need with their context. LM Studio works it out without loading them,
 * in about a second each: the answers are kept, and the questions are asked one at a time.
 */
export class MemoryNeeds {

	private readonly _known: Map<string, IMemoryNeed | null>;
	private _queue: IMemoryQuestion[] = [];
	private _isAsking = false;
	/** Those that wait for an answer, by question. */
	private readonly _waiting = new Map<string, (() => void)[]>();
	/** What each model keeps out of the graphics card. */
	private readonly _tables = new Map<string, Promise<number>>();

	constructor(private readonly _state: vscode.Memento, private readonly _onDidChange: () => void, private readonly _runLms = runLms, private readonly _readTable = readTableOutsideCard) {
		this._known = new Map(Object.entries(_state.get<Record<string, IMemoryNeed>>(cacheKey, {})));
	}

	/** What is known already. */
	get(question: IMemoryQuestion): IMemoryNeed | undefined {
		return this._known.get(this._toKey(question)) ?? undefined;
	}

	/** Whether LM Studio was asked already, even when it could not tell. */
	isAnswered(question: IMemoryQuestion): boolean {
		return this._known.has(this._toKey(question));
	}

	/** Waits for the answer, before the other questions; there is none when LM Studio cannot tell. */
	async find(question: IMemoryQuestion): Promise<IMemoryNeed | undefined> {
		if (!this.isAnswered(question)) {
			const key = this._toKey(question);
			const answered = new Promise<void>(resolve => this._waiting.set(key, [...this._waiting.get(key) ?? [], resolve]));
			this.ask([question]);
			await answered;
		}
		return this.get(question);
	}

	/** Finds out what is not known yet, the first questions first. */
	ask(questions: readonly IMemoryQuestion[]): void {
		const keys = new Set(questions.map(this._toKey));
		this._queue = [...questions, ...this._queue.filter(question => !keys.has(this._toKey(question)))].filter(question => !this._known.has(this._toKey(question)));
		if (!this._isAsking) {
			void this._run();
		}
	}

	dispose(): void {
		this._queue = [];
		for (const key of [...this._waiting.keys()]) {
			this._answer(key);
		}
	}

	private readonly _toKey = ({ model, contextLength, gpu }: IMemoryQuestion) => `${model}|${contextLength}|${gpu ?? 1}`;

	private _answer(key: string): void {
		const waiting = this._waiting.get(key);
		this._waiting.delete(key);
		waiting?.forEach(resolve => resolve());
	}

	private async _run(): Promise<void> {
		this._isAsking = true;
		for (let question = this._queue.shift(); question; question = this._queue.shift()) {
			if (this.isAnswered(question)) {
				continue; // It was asked again while LM Studio was answering.
			}
			let need: IMemoryNeed | undefined;
			try {
				need = parseEstimate(await this._runLms(['load', question.model, '--estimate-only', '-c', String(question.contextLength), '--gpu', String(question.gpu ?? 1), '-y'], 20_000));
				if (need?.gpu) {
					const table = this._tables.get(question.model) ?? this._readTable(question.model);
					this._tables.set(question.model, table);
					need = { gpu: Math.max(0, need.gpu - await table * (question.gpu ?? 1)), total: need.total };
				}
			} catch {
				// Its size is used instead.
			}
			// What failed is only asked again in the next session.
			const key = this._toKey(question);
			this._known.set(key, need ?? null);
			this._answer(key);
			this._onDidChange();
		}
		this._isAsking = false;
		await this._state.update(cacheKey, Object.fromEntries([...this._known].filter(([, need]) => !!need)));
	}
}

/** A guess for the models that LM Studio was not asked about yet: their file, and some room to work. */
export function guessNeed(size: number): IMemoryNeed {
	return { gpu: size + gibibyte, total: size + gibibyte };
}
