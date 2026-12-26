/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { ILocalModel } from './lmStudio';
import { HarnessId, IModelSettingsView } from './protocol';
import { Effort, pickEffort } from './thinking';

const settingsKey = 'modelSettings';
/** Claude Code summarizes the session again and again in less than this. */
export const claudeMinContext = 65_536;
const minContext = 8192;

/** What the user chose for a model; what is missing is left to the defaults. */
interface IModelSettings {
	readonly contextLength?: number;
	/** Share of the model on the graphics card, from 0 to 1. Left to LM Studio when missing. */
	readonly gpu?: number;
	readonly effort?: Effort;
}

/** The sizes of context to choose from: doubled each time, up to what the model supports. */
export function contextSteps(max: number): number[] {
	const steps: number[] = [];
	for (let size = minContext; size < max; size *= 2) {
		steps.push(size);
	}
	return [...steps, max];
}

/** What the user chose for each model. */
export class ModelSettings {

	constructor(private readonly _state: vscode.Memento) { }

	get(model: ILocalModel, harness: HarnessId): IModelSettingsView {
		const { contextLength, gpu, effort } = this._read()[model.key] ?? {};
		const max = model.maxContextLength || claudeMinContext;
		const wanted = Math.min(max, contextLength ?? vscode.workspace.getConfiguration('jeffcode.localAgent').get<number>('contextLength', claudeMinContext));
		const min = harness === 'claude' ? Math.min(max, claudeMinContext) : 0;
		return {
			contextLength: Math.max(min, wanted), contextSteps: contextSteps(max).filter(size => size >= min),
			gpu, efforts: model.efforts, effort: pickEffort(model.efforts, effort),
			tooSmall: harness === 'claude' && max < claudeMinContext,
		};
	}

	async change(model: string, change: IModelSettings): Promise<void> {
		const all = this._read();
		await this._state.update(settingsKey, { ...all, [model]: { ...all[model], ...change } });
	}

	private _read(): Record<string, IModelSettings> {
		return this._state.get<Record<string, IModelSettings>>(settingsKey, {});
	}
}
