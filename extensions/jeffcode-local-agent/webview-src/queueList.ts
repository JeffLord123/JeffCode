/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IQueuedView, IQueueView, QueueAction } from '../src/protocol';
import type { Strings } from '../src/strings';
import { h, icon, iconButton } from './dom';

interface IRow {
	readonly element: HTMLElement;
	key: string;
	editor?: HTMLTextAreaElement;
}

/** The messages that wait for the agent, above the text field. */
export class QueueList {

	private readonly _title = h('span', 'queue-title');
	private readonly _rows = h('div', 'queue-rows');
	readonly element = h('div', 'queue', this._title, this._rows);
	private readonly _shown = new Map<string, IRow>();
	private _isHeld = false;

	constructor(private readonly _strings: Strings, private readonly _run: (id: string, action: QueueAction) => void, private readonly _onLeave: () => void) {
		this.element.hidden = true;
		this.element.setAttribute('role', 'region');
		this.element.setAttribute('aria-label', _strings.queue);
		this._rows.setAttribute('role', 'list');
	}

	/** Only touches the rows that change: one of them may be in the hands of the user. */
	update({ messages, isHeld }: IQueueView): void {
		this._isHeld = isHeld;
		this.element.hidden = !messages.length;
		this.element.classList.toggle('held', isHeld);
		const title = isHeld ? this._strings.queueHeld : this._strings.queue;
		if (this._title.textContent !== title) {
			this._title.textContent = title;
		}
		for (const [id, row] of this._shown) {
			if (!messages.some(message => message.id === id)) {
				const hadFocus = row.element.contains(document.activeElement);
				row.element.remove();
				this._shown.delete(id);
				if (hadFocus) {
					this._onLeave();
				}
			}
		}
		messages.forEach((message, index) => {
			let row = this._shown.get(message.id);
			if (!row) {
				row = { element: h('div', 'queue-row'), key: '' };
				row.element.setAttribute('role', 'listitem');
				this._shown.set(message.id, row);
				this._rows.insertBefore(row.element, this._rows.children[index] ?? null);
			}
			const key = JSON.stringify([message, isHeld]);
			if (row.key !== key && !row.editor) {
				row.key = key;
				this._showMessage(row, message);
			}
		});
	}

	/** Keeps what was being changed, before another conversation is shown. */
	leave(): void {
		for (const [id, { editor }] of this._shown) {
			if (editor) {
				this._run(id, { kind: 'save', text: editor.value.trim() });
			}
		}
		this._shown.clear();
		this._rows.replaceChildren();
	}

	private _showMessage(row: IRow, message: IQueuedView): void {
		const { _strings: strings } = this;
		const { id, text, files } = message;
		const content = h('button', 'queue-text', text || files.filter(name => !!name).join(', ') || strings.picture);
		content.type = 'button';
		content.title = strings.queueEdit;
		content.addEventListener('click', () => this._edit(row, message));
		const attached = text && files.length ? h('span', 'queue-files', icon('file-media'), String(files.length)) : undefined;
		if (attached) {
			attached.title = files.filter(name => !!name).join('\n');
		}
		row.element.replaceChildren(content, ...(attached ? [attached] : []),
			iconButton('edit', strings.queueEdit, () => this._edit(row, message)),
			iconButton('trash', strings.queueDelete, () => this._run(id, { kind: 'delete' })),
			iconButton('arrow-up', this._isHeld ? strings.queueSendHeld : strings.queueSend, () => this._run(id, { kind: 'send' })));
	}

	private _edit(row: IRow, message: IQueuedView): void {
		const { _strings: strings } = this;
		const editor = h('textarea', 'queue-editor');
		editor.value = message.text;
		editor.rows = 1;
		editor.setAttribute('aria-label', strings.queueEdit);
		const fit = () => {
			editor.style.height = 'auto';
			editor.style.height = `${editor.scrollHeight + 1}px`;
		};
		const end = (isSaved: boolean) => {
			const text = editor.value.trim();
			row.editor = undefined;
			this._showMessage(row, isSaved ? { ...message, text } : message); // Until the answer comes.
			row.key = '';
			this._run(message.id, isSaved ? { kind: 'save', text } : { kind: 'cancel' });
			this._onLeave();
		};
		editor.addEventListener('input', fit);
		editor.addEventListener('keydown', event => {
			if (event.isComposing) {
				return;
			}
			if (event.key === 'Escape' || event.key === 'Enter' && !event.shiftKey) {
				event.preventDefault();
				event.stopPropagation();
				end(event.key === 'Enter');
			}
		});
		row.editor = editor;
		row.element.replaceChildren(editor, iconButton('close', strings.queueCancel, () => end(false)), iconButton('check', strings.queueSave, () => end(true)));
		this._run(message.id, { kind: 'edit' });
		fit();
		editor.focus();
		editor.setSelectionRange(editor.value.length, editor.value.length);
	}
}
