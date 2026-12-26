/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isAttached } from '../src/mentions';
import { h, icon } from './dom';

/** The `@` being written before the caret, if any. */
function findMention(input: HTMLTextAreaElement): { readonly start: number; readonly query: string } | undefined {
	if (input.selectionStart !== input.selectionEnd) {
		return undefined;
	}
	const match = /(?:^|[\s(])@(?:"(?<quoted>[^"\n]*)|(?<plain>[^\s"]*))$/.exec(input.value.substring(0, input.selectionStart));
	if (!match) {
		return undefined;
	}
	return { start: match.index + match[0].indexOf('@'), query: match.groups?.quoted ?? match.groups?.plain ?? '' };
}

export function writeMention(path: string): string {
	return /\s/.test(path) ? `@"${path}"` : `@${path}`;
}

/** Offers the files of the project while the user writes `@`. */
export class MentionList {

	readonly element = h('div', 'mentions');
	private _paths: readonly string[] = [];
	private _selected = 0;
	private _asked: string | undefined;
	/** Where a list was closed with Escape: it stays closed for this `@`. */
	private _dismissed = -1;

	constructor(private readonly _input: HTMLTextAreaElement, label: string, private readonly _find: (query: string) => void, private readonly _attach: (path: string) => void, private readonly _onDidInsert: () => void) {
		this.element.setAttribute('role', 'listbox');
		this.element.setAttribute('aria-label', label);
		this.element.hidden = true;
		this._input.addEventListener('input', () => this._update());
		this._input.addEventListener('click', () => this._update());
		this._input.addEventListener('blur', () => this._close());
		// Before the message is sent.
		this._input.addEventListener('keydown', event => this._onKeyDown(event), true);
		this.element.addEventListener('pointerdown', event => event.preventDefault());
	}

	show(query: string, paths: readonly string[]): void {
		if (query !== this._asked) {
			return;
		}
		this._paths = paths;
		this._selected = 0;
		this._render();
	}

	private _update(): void {
		const mention = findMention(this._input);
		if (!mention) {
			this._dismissed = -1;
			this._close();
		} else if (mention.start !== this._dismissed && mention.query !== this._asked) {
			this._asked = mention.query;
			this._find(mention.query);
		}
	}

	private _close(): void {
		this._asked = undefined;
		this._paths = [];
		this._render();
	}

	private _onKeyDown(event: KeyboardEvent): void {
		if (!this._paths.length || event.isComposing) {
			return;
		}
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			this._selected = (this._selected + (event.key === 'ArrowDown' ? 1 : -1) + this._paths.length) % this._paths.length;
			this._render();
		} else if (event.key === 'Enter' && !event.shiftKey || event.key === 'Tab') {
			this._insert(this._paths[this._selected]);
		} else if (event.key === 'Escape') {
			this._dismissed = findMention(this._input)?.start ?? -1;
			this._close();
		} else {
			return;
		}
		event.preventDefault();
		event.stopImmediatePropagation();
	}

	private _insert(path: string): void {
		const mention = findMention(this._input);
		if (mention) {
			const attached = isAttached(path);
			this._input.setRangeText(attached ? '' : `${writeMention(path)} `, mention.start, this._input.selectionStart, 'end');
			if (attached) {
				this._attach(path);
			}
		}
		this._close();
		this._onDidInsert();
	}

	private _render(): void {
		this.element.hidden = !this._paths.length;
		this.element.replaceChildren(...this._paths.map((path, index) => {
			const folder = path.endsWith('/');
			const clean = folder ? path.slice(0, -1) : path;
			const name = clean.substring(clean.lastIndexOf('/') + 1);
			const option = h('div', 'mention', icon(folder ? 'folder' : /\.pdf$/i.test(path) ? 'file-pdf' : isAttached(path) ? 'file-media' : 'file'), h('span', 'mention-name', name), h('span', 'mention-path', clean.substring(0, clean.length - name.length - 1)));
			option.setAttribute('role', 'option');
			option.setAttribute('aria-selected', String(index === this._selected));
			option.title = path;
			option.addEventListener('click', () => this._insert(path));
			return option;
		}));
		this.element.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
	}
}
