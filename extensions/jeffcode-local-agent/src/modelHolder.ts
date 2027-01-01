/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { IReadyModel } from './harness';
import { ILocalModel, listModels, loadModel, unloadModel } from './lmStudio';
import { ModelLeases } from './modelLeases';
import { IModelSettingsView } from './protocol';

/** A model in memory for the conversations of this window. */
interface IHeldModel {
	readonly key: string;
	/** What it was loaded with. */
	readonly settings: string;
	readonly model: IReadyModel;
	/** The graphics memory it takes, or 0 when it was not measured. */
	readonly vram: number;
	/** How many conversations wait for an answer of it now. */
	users: number;
	idleTimer?: NodeJS.Timeout;
}

/** Keeps the models of the conversations in memory while they are used, and frees them after that. */
export class ModelHolder {

	private _held: IHeldModel[] = [];
	/** One model is prepared at a time: two conversations that start together share it. */
	private _queue: Promise<void> = Promise.resolve();
	private _preparing = 0;
	/** Resolved as soon as a conversation is done with its model, for those that wait for the room. */
	private _nextDone = createSignal();

	/**
	 * @param _readVram the graphics memory in use, which tells what a model takes once it is loaded.
	 * @param _chooseShare the share to put on the graphics card when the user leaves it automatic; LM Studio chooses when there is none.
	 * @param _fits whether a model has room next to the ones in memory; if not, those that do nothing leave.
	 */
	constructor(
		private readonly _leases: ModelLeases,
		private readonly _readVram: () => Promise<number | undefined>,
		private readonly _chooseShare: (key: string, settings: IModelSettingsView) => Promise<number | undefined>,
		private readonly _fits: (key: string, settings: IModelSettingsView) => boolean,
		private readonly _onDidChange: () => void,
	) {
		this._leases.sweep(freeModel).catch(() => { /* The next window tries again. */ });
	}

	/** Whether there is something to free now, or once the agents are done. */
	get isHolding(): 'no' | 'idle' | 'busy' {
		const own = this._held.filter(({ model }) => !!model.lease);
		return !own.length ? 'no' : own.some(({ users }) => !users) ? 'idle' : 'busy';
	}

	get held(): readonly { readonly key: string; readonly vram: number }[] {
		return this._held;
	}

	/**
	 * Gives a model, loaded if needed. `done` is to be called once the conversation got its answer.
	 * Waits for the other conversations when there is no room for one more model: it would slow down the whole computer.
	 */
	async acquire(key: string, settings: IModelSettingsView, onStep: (step: 'loading' | 'queued') => void, signal: AbortSignal): Promise<IReadyModel> {
		for (; ;) {
			const nextDone = this._nextDone.promise;
			const ready = await this._acquireInTurn(key, settings, () => onStep('loading'), signal);
			if (ready) {
				return ready;
			}
			onStep('queued');
			await untilAborted(nextDone, signal);
		}
	}

	private async _acquireInTurn(key: string, settings: IModelSettingsView, onLoad: () => void, signal: AbortSignal): Promise<IReadyModel | undefined> {
		const before = this._queue;
		let finish = () => { };
		this._queue = new Promise(resolve => finish = resolve);
		if (this._preparing++) {
			onLoad();
		}
		try {
			await untilAborted(before, signal);
			return await this._acquire(key, settings, onLoad, signal);
		} finally {
			this._preparing--;
			void before.then(finish);
		}
	}

	/** Frees the memory of the model once nobody has used it for a while. */
	done(model: IReadyModel): void {
		const held = this._held.find(candidate => candidate.model === model);
		if (held && !--held.users) {
			clearTimeout(held.idleTimer);
			const minutes = vscode.workspace.getConfiguration('jeffcode.localAgent').get<number>('freeMemoryAfter', 15);
			if (minutes > 0) {
				held.idleTimer = setTimeout(() => this._release(held), minutes * 60_000);
			}
			const { resolve } = this._nextDone;
			this._nextDone = createSignal();
			resolve();
			this._onDidChange();
		}
	}

	/** Frees the models that do nothing now, except those that are still wanted. */
	async releaseIdle(isWanted: (key: string) => boolean = () => false): Promise<void> {
		await Promise.all(this._held.filter(({ key, users }) => !users && !isWanted(key)).map(held => this._release(held)));
	}

	async releaseAll(): Promise<void> {
		await Promise.all(this._held.map(held => this._release(held)));
	}

	/** @returns nothing when another conversation has to finish first. */
	private async _acquire(key: string, settings: IModelSettingsView, onLoad: () => void, signal: AbortSignal): Promise<IReadyModel | undefined> {
		const { contextLength, gpu } = settings;
		const model = (await listModels(signal))?.find(candidate => candidate.key === key);
		if (!model) {
			throw new Error(vscode.l10n.t("LM Studio does not have this model anymore."));
		}
		const wanted = JSON.stringify([contextLength, gpu]);
		const known = this._held.find(held => held.key === key);
		if (known) {
			const isLoaded = model.loaded.some(instance => instance.id === known.model.id);
			// Settings that changed do not stop another conversation, unless it lacks context.
			if (isLoaded && (known.settings === wanted || known.users && known.model.contextLength >= contextLength)) {
				return this._use(known);
			}
			if (isLoaded && known.users) {
				return undefined;
			}
			await this._release(known);
		}
		if (!model.loaded.some(instance => instance.contextLength >= contextLength) && !this._fits(key, settings)) {
			await this.releaseIdle();
			if (this._held.length) {
				return undefined;
			}
		}
		const current = (await listModels(signal))?.find(candidate => candidate.key === key) ?? model;
		let before: number | undefined;
		const ready = await this._load(current, settings, async () => {
			onLoad();
			before = await this._readVram();
		}, signal);
		const after = before === undefined ? undefined : await this._readVram();
		const held: IHeldModel = { key, settings: wanted, model: ready, vram: Math.max(0, (after ?? 0) - (before ?? 0)), users: 0 };
		this._held.push(held);
		return this._use(held);
	}

	private _use(held: IHeldModel): IReadyModel {
		clearTimeout(held.idleTimer);
		held.users++;
		this._onDidChange();
		return held.model;
	}

	private async _release(held: IHeldModel): Promise<void> {
		clearTimeout(held.idleTimer);
		if (this._held.includes(held)) {
			this._held = this._held.filter(other => other !== held);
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
	private async _load(model: ILocalModel, settings: IModelSettingsView, onLoad: () => Promise<void>, signal: AbortSignal): Promise<IReadyModel> {
		const { contextLength, gpu } = settings;
		const loaded = model.loaded.find(instance => instance.contextLength >= contextLength);
		if (loaded) {
			return { id: loaded.id, contextLength: loaded.contextLength, lease: await this._leases.join(loaded.id) };
		}
		await onLoad();
		const share = gpu ?? await untilAborted(this._chooseShare(model.key, settings), signal);
		const loading = loadModel(model.key, contextLength, share).then(async (id): Promise<IReadyModel> => ({ id, contextLength, lease: await this._leases.acquire(id) }));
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

function createSignal(): { readonly promise: Promise<void>; readonly resolve: () => void } {
	let resolve = () => { };
	const promise = new Promise<void>(callback => resolve = callback);
	return { promise, resolve };
}

/** Stops waiting as soon as the user stops the agent. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	return new Promise((resolve, reject) => {
		const cancel = () => reject(new Error('Cancelled'));
		if (signal.aborted) {
			cancel();
			return;
		}
		signal.addEventListener('abort', cancel, { once: true });
		promise.then(value => {
			signal.removeEventListener('abort', cancel);
			resolve(value);
		}, reject);
	});
}

async function freeModel(id: string): Promise<void> {
	try {
		await unloadModel(id);
	} catch {
		// LM Studio was closed, or the model was unloaded there: the memory is free already.
	}
}
