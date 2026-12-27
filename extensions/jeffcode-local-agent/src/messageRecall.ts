/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Walks through the previous messages of the user with the arrow keys, and back to what was being written. */
export class MessageRecall {

	private _texts: readonly string[] = [];
	private _index = -1;
	private _draft = '';

	/** Whether a previous message is in the text field, untouched. */
	get isActive(): boolean {
		return this._index >= 0;
	}

	/**
	 * @param texts the previous messages, the latest first.
	 * @returns the latest one, or nothing when there is none.
	 */
	start(texts: readonly string[], draft: string): string | undefined {
		this._texts = texts;
		this._draft = draft;
		this._index = -1;
		return this._move(1);
	}

	/**
	 * @param step 1 for the message before, -1 for the one after.
	 * @returns what to write, or nothing at either end.
	 */
	move(step: 1 | -1): string | undefined {
		return this.isActive ? this._move(step) : undefined;
	}

	/** The user changed the text: it is a new message now. */
	stop(): void {
		this._index = -1;
	}

	private _move(step: 1 | -1): string | undefined {
		const index = this._index + step;
		if (index >= this._texts.length) {
			return undefined;
		}
		this._index = index;
		return index < 0 ? this._draft : this._texts[index];
	}
}
