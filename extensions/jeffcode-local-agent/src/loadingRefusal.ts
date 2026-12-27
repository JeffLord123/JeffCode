/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { setTimeout as wait } from 'timers/promises';

/** Between two attempts, in ms. */
export const refusalDelay = 300;

/** The start of the loading of the largest models takes minutes: after that long, something else is wrong. */
export const refusalLimit = 10 * 60_000;

/** LM Studio refuses everything for a moment, because it starts to load a model. */
export class LoadingRefusal extends Error { }

/**
 * Whether LM Studio refuses because it starts to load a model, maybe for another conversation. It then answers
 * nothing at all, not even for the models in memory. A model that is really missing gets another status.
 */
export function isLoadingRefusal(status: number | undefined, text: string): boolean {
	return status === 500 && text.includes('Model does not exist.');
}

/** Asks LM Studio again for as long as it refuses because it starts to load a model. */
export async function askPatiently<T>(ask: () => Promise<T>, signal?: AbortSignal): Promise<T> {
	for (const start = Date.now(); ;) {
		try {
			return await ask();
		} catch (error) {
			if (!(error instanceof LoadingRefusal) || Date.now() - start > refusalLimit) {
				throw error;
			}
		}
		await wait(refusalDelay, undefined, { signal });
	}
}
