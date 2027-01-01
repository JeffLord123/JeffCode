/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IMemoryNeed, ISystemStats } from './protocol';

/** The memory of a model that was just freed can still be counted for a moment: how often to look again, and how long to wait in between, in ms. */
const freeingTries = 5;
const freeingDelay = 500;

/** Whether a model has room: entirely on the graphics card, partly in the memory of the computer, or not at all. */
export type Fit = 'fits' | 'slow' | 'impossible';

/**
 * Compares what a model needs with what is free right now. What the current model takes counts as
 * free: it leaves before another one is loaded. Without a graphics card of its own, as on a Mac,
 * the memory of the computer is what counts.
 */
export function checkFit(need: IMemoryNeed, { gpu, ram }: ISystemStats): { readonly fit: Fit; readonly needed: number; readonly free: number } {
	const freeRam = ram.total - ram.used + ram.agent;
	if (!gpu) {
		return { fit: need.total <= freeRam ? 'fits' : 'impossible', needed: need.total, free: freeRam };
	}
	const free = gpu.vram.total - gpu.vram.used + gpu.vram.agent;
	if (need.total > free + freeRam || need.total - need.gpu > freeRam) {
		return { fit: 'impossible', needed: need.total, free: free + freeRam };
	}
	return { fit: need.gpu <= free ? 'fits' : 'slow', needed: need.gpu, free };
}

/**
 * The share of a model to put on the graphics card when the user leaves it automatic: all of it when
 * it has room with its context. If not, or when that is not known, LM Studio chooses. It does not
 * choose well on its own: a share that it saved for a model goes first, even when all of it has room.
 */
export async function chooseShare(
	need: IMemoryNeed | undefined,
	readMemory: () => Promise<{ readonly used: number; readonly total: number } | undefined>,
	wait = (delay: number) => new Promise<void>(resolve => setTimeout(resolve, delay)),
): Promise<number | undefined> {
	for (let tries = 1; need; tries++) {
		const memory = await readMemory();
		if (!memory || need.gpu > memory.total) {
			return undefined;
		}
		if (need.gpu <= memory.total - memory.used) {
			return 1;
		}
		if (tries === freeingTries) {
			return undefined;
		}
		await wait(freeingDelay);
	}
	return undefined;
}
