/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { IReadyModel } from './harness';
import { ILocalModel, listModels, loadModel, unloadModel } from './lmStudio';
import { ModelLeases } from './modelLeases';
import { IModelSettingsView } from './protocol';

/** Keeps the model of the panel in memory while it is used, and frees it after that. */
export class ModelHolder {

	private _held: { readonly key: string; readonly settings: string; readonly model: IReadyModel; readonly vram: number } | undefined;
	private _idleTimer: NodeJS.Timeout | undefined;

	/** @param _readVram the graphics memory in use, which tells what a model takes once it is loaded. */
	constructor(private readonly _leases: ModelLeases, private readonly _readVram: () => Promise<number | undefined>, private readonly _onDidChange: () => void) {
		this._leases.sweep(freeModel).catch(() => { /* The next window tries again. */ });
	}

	get isHolding(): boolean {
		return !!this._held?.model.lease;
	}

	/** The model in memory, and the graphics memory it takes, or 0 when it was not measured. */
	get held(): { readonly key: string; readonly vram: number } | undefined {
		return this._held;
	}

	/** Gives the model, loaded if needed. The one held until then is freed first, to make room. */
	async acquire(key: string, { contextLength, gpu }: IModelSettingsView, onLoad: () => void, signal: AbortSignal): Promise<IReadyModel> {
		clearTimeout(this._idleTimer);
		const model = (await listModels())?.find(candidate => candidate.key === key);
		if (!model) {
			throw new Error(vscode.l10n.t("LM Studio does not have this model anymore."));
		}
		const settings = JSON.stringify([contextLength, gpu]);
		if (this._held?.key === key && this._held.settings === settings && model.loaded.some(instance => instance.id === this._held?.model.id)) {
			return this._held.model;
		}
		await this.release();
		const current = (await listModels())?.find(candidate => candidate.key === key) ?? model;
		let before: number | undefined;
		const ready = await this._load(current, contextLength, gpu, async () => {
			onLoad();
			before = await this._readVram();
		}, signal);
		const after = before === undefined ? undefined : await this._readVram();
		this._held = { key, settings, model: ready, vram: Math.max(0, (after ?? 0) - (before ?? 0)) };
		this._onDidChange();
		return ready;
	}

	/** Frees the memory once the model has not been used for a while. */
	startIdleTimer(): void {
		clearTimeout(this._idleTimer);
		const minutes = vscode.workspace.getConfiguration('jeffcode.localAgent').get<number>('freeMemoryAfter', 15);
		if (minutes > 0 && this._held) {
			this._idleTimer = setTimeout(() => this.release(), minutes * 60_000);
		}
	}

	async release(): Promise<void> {
		clearTimeout(this._idleTimer);
		const held = this._held;
		this._held = undefined;
		if (held) {
			await this._free(held.model);
			this._onDidChange();
		}
	}

	private async _free(model: IReadyModel): Promise<void> {
		if (model.lease) {
			await this._leases.release(model.id, model.lease, () => freeModel(model.id));
		}
	}

	/** Uses the copy of the model that is already in memory when it can hold a whole session, or loads one. */
	private async _load(model: ILocalModel, contextLength: number, gpu: number | undefined, onLoad: () => Promise<void>, signal: AbortSignal): Promise<IReadyModel> {
		const loaded = model.loaded.find(instance => instance.contextLength >= contextLength);
		if (loaded) {
			return { id: loaded.id, contextLength: loaded.contextLength, lease: await this._leases.join(loaded.id) };
		}
		await onLoad();
		const loading = loadModel(model.key, contextLength, gpu).then(async (id): Promise<IReadyModel> => ({ id, contextLength, lease: await this._leases.acquire(id) }));
		return new Promise<IReadyModel>((resolve, reject) => {
			const cancel = () => {
				// LM Studio cannot be interrupted: frees the memory as soon as it is done.
				loading.then(late => this._free(late), () => { /* Nothing was loaded. */ });
				reject(new Error('Cancelled'));
			};
			if (signal.aborted) {
				cancel();
				return;
			}
			signal.addEventListener('abort', cancel, { once: true });
			loading.then(ready => {
				signal.removeEventListener('abort', cancel);
				resolve(ready);
			}, reject);
		});
	}
}

async function freeModel(id: string): Promise<void> {
	try {
		await unloadModel(id);
	} catch {
		// LM Studio was closed, or the model was unloaded there: the memory is free already.
	}
}
