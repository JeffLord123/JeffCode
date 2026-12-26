/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { findMentions, splitMentions } from '../src/mentions';
import { h } from './dom';

/**
 * Colors the files that are mentioned in the message being written, once they are known to exist. A
 * text field cannot do it: the same text is laid out behind it, and only its marks are seen.
 */
export class MentionMarks {

	readonly element: HTMLElement;
	private readonly _back = h('div', 'input-marks');
	private readonly _found = new Set<string>();
	/** Asked about, and not answered yet. */
	private readonly _asked = new Set<string>();

	constructor(private readonly _input: HTMLTextAreaElement, private readonly _check: (paths: readonly string[]) => void) {
		this._back.setAttribute('aria-hidden', 'true');
		this.element = h('div', 'input-box', this._back, _input);
		_input.addEventListener('scroll', () => this._align());
		new ResizeObserver(() => this._align()).observe(_input);
		_input.addEventListener('keydown', event => this._onKeyDown(event));
	}

	/** To call when the text changes. */
	update(): void {
		const unknown = findMentions(this._input.value).filter(path => !this._found.has(path) && !this._asked.has(path));
		if (unknown.length) {
			unknown.forEach(path => this._asked.add(path));
			this._check(unknown);
		}
		this._render();
	}

	/** Those that do not exist are asked about again when the text changes: they may be created. */
	setFound(asked: readonly string[], found: readonly string[]): void {
		asked.forEach(path => this._asked.delete(path));
		found.forEach(path => this._found.add(path));
		this._render();
	}

	/** Forgets what is known, when the agent no longer sees the same files. */
	reset(): void {
		this._found.clear();
		this._asked.clear();
		this.update();
	}

	private _render(): void {
		// The last character keeps the height of an empty last line.
		this._back.replaceChildren(...splitMentions(this._input.value).map(({ text, path }) => path && this._found.has(path) ? h('mark', '', text) : text), '\u200b');
		this._align();
	}

	private _align(): void {
		this._back.style.width = `${this._input.clientWidth}px`; // Without the scrollbar.
		this._back.scrollTop = this._input.scrollTop;
	}

	/** Deletes a file at once, like the badge it looks like. */
	private _onKeyDown(event: KeyboardEvent): void {
		const { selectionStart: caret, selectionEnd, value } = this._input;
		if (event.key !== 'Backspace' || event.isComposing || caret !== selectionEnd) {
			return;
		}
		let end = 0;
		for (const { text, path } of splitMentions(value)) {
			end += text.length;
			if (end === caret && path && this._found.has(path)) {
				this._input.setSelectionRange(end - text.length, end); // The key then deletes it, and can be undone.
			}
		}
	}
}
