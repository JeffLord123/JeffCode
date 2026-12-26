/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { runLms } from './lmStudio';
import { IMemoryNeed } from './protocol';

const cacheKey = 'memoryNeeds';
const gibibyte = 1024 ** 3;

/** What to look for the need of: a model, with some settings. */
export interface IMemoryQuestion {
	readonly model: string;
	readonly contextLength: number;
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

	constructor(private readonly _state: vscode.Memento, private readonly _onDidChange: () => void) {
		this._known = new Map(Object.entries(_state.get<Record<string, IMemoryNeed>>(cacheKey, {})));
	}

	/** What is known already. */
	get(question: IMemoryQuestion): IMemoryNeed | undefined {
		return this._known.get(this._toKey(question)) ?? undefined;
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
	}

	private readonly _toKey = ({ model, contextLength, gpu }: IMemoryQuestion) => `${model}|${contextLength}|${gpu ?? ''}`;

	private async _run(): Promise<void> {
		this._isAsking = true;
		for (let question = this._queue.shift(); question; question = this._queue.shift()) {
			let need: IMemoryNeed | undefined;
			try {
				need = parseEstimate(await runLms(['load', question.model, '--estimate-only', '-c', String(question.contextLength), ...(question.gpu === undefined ? [] : ['--gpu', String(question.gpu)]), '-y'], 20_000));
			} catch {
				// Its size is used instead.
			}
			// What failed is only asked again in the next session.
			this._known.set(this._toKey(question), need ?? null);
			if (need) {
				this._onDidChange();
			}
		}
		this._isAsking = false;
		await this._state.update(cacheKey, Object.fromEntries([...this._known].filter(([, need]) => !!need)));
	}
}

/** A guess for the models that LM Studio was not asked about yet: their file, and some room to work. */
export function guessNeed(size: number): IMemoryNeed {
	return { gpu: size + gibibyte, total: size + gibibyte };
}
