/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IDraft, IQueueView } from './protocol';

interface IQueuedMessage {
	readonly id: string;
	readonly draft: IDraft;
}

/** The messages written while the agent works, which leave one after the other once it is done. */
export class MessageQueue {

	private _messages: readonly IQueuedMessage[] = [];
	private _edited: string | undefined;
	/** Set once the agent was stopped or failed: nothing leaves until the user sends something. */
	isHeld = false;

	constructor(private readonly _createId: () => string) { }

	get isEmpty(): boolean {
		return !this._messages.length;
	}

	get length(): number {
		return this._messages.length;
	}

	/** Without the content of the files, which would be heavy to show again and again. */
	get view(): IQueueView {
		return { isHeld: this.isHeld, messages: this._messages.map(({ id, draft: { text, images, documents } }) => ({ id, text, files: [...images.map(({ name }) => name ?? ''), ...documents.map(({ name }) => name)] })) };
	}

	add(draft: IDraft): void {
		this._messages = [...this._messages, { id: this._createId(), draft }];
	}

	/** Puts back a message that could not leave. */
	addFirst(draft: IDraft): void {
		this._messages = [{ id: this._createId(), draft }, ...this._messages];
	}

	/** Takes a message out. */
	take(id: string): IDraft | undefined {
		const message = this._messages.find(candidate => candidate.id === id);
		this._messages = this._messages.filter(candidate => candidate !== message);
		if (this._edited === id) {
			this._edited = undefined;
		}
		return message?.draft;
	}

	/** Takes the message to send now, if any: not one that the user is changing, nor those after it. */
	next(): IDraft | undefined {
		const first = this._messages.at(0);
		return first && !this.isHeld && first.id !== this._edited ? this.take(first.id) : undefined;
	}

	/** Keeps a message here until `endEdit`. */
	startEdit(id: string): void {
		this._edited = id;
	}

	/** @param text what the message becomes; it stays the same when missing, and goes away when nothing is left of it. */
	endEdit(id: string, text?: string): void {
		if (this._edited === id) {
			this._edited = undefined;
		}
		if (text !== undefined) {
			this._messages = this._messages.map(message => message.id === id ? { id, draft: { ...message.draft, text } } : message)
				.filter(message => message.id !== id || text || message.draft.images.length || message.draft.documents.length);
		}
	}

	/** To be called when the panel that showed the messages is gone. */
	stopEditing(): void {
		this._edited = undefined;
	}
}
