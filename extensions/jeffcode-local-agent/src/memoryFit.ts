/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IMemoryNeed, ISystemStats } from './protocol';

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
