/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ITabView } from '../src/protocol';
import type { Strings } from '../src/strings';
import { h, icon, iconButton } from './dom';
import { TabDrag } from './tabDrag';

/** The conversations that are open, at the top of the panel. */
export class Tabs {

	readonly element = h('div', 'tabs');
	private _shown = '';
	private _rendered = '';
	private readonly _ids = new WeakMap<Element, string>();
	private readonly _drag: TabDrag;
	/** What came while a tab was in the hand. */
	private _held: { readonly tabs: readonly ITabView[]; readonly shown: string } | undefined;

	constructor(
		private readonly _strings: Strings, private readonly _onShow: (id: string, byMouse: boolean) => void, private readonly _onClose: (id: string) => void,
		/** Moves a tab before another one, or to the end. */
		private readonly _onMove: (id: string, before: string | undefined) => void,
	) {
		this._drag = new TabDrag(this.element, (tab, before) => {
			this._held = undefined; // The new order comes with the latest state.
			this._onMove(this._ids.get(tab)!, before && this._ids.get(before));
		}, () => {
			const held = this._held;
			this._held = undefined;
			if (held) {
				this.update(held.tabs, held.shown);
			}
		});
		this.element.setAttribute('role', 'tablist');
		this.element.setAttribute('aria-label', _strings.conversations);
		this.element.addEventListener('wheel', event => {
			// A mouse wheel only turns one way.
			if (!event.deltaX) {
				this.element.scrollLeft += event.deltaY;
				event.preventDefault();
			}
		}, { passive: false });
	}

	update(tabs: readonly ITabView[], shown: string): void {
		if (this._drag.isMoving) {
			this._held = { tabs, shown };
			return;
		}
		const key = JSON.stringify([tabs, shown]);
		if (key === this._rendered) {
			return; // Keeps the animations going, and the tab under the mouse.
		}
		this._rendered = key;
		this._drag.cancel(); // A press on a tab that is replaced leads nowhere.
		const hadFocus = this.element.contains(document.activeElement);
		const { scrollLeft } = this.element;
		this.element.replaceChildren(...tabs.map(tab => this._createTab(tab, tab.id === shown)));
		this.element.scrollLeft = scrollLeft;
		const selected = this.element.querySelector<HTMLElement>('[aria-selected="true"]');
		if (shown !== this._shown) {
			this._shown = shown;
			selected?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
		}
		if (hadFocus) {
			selected?.focus();
		}
	}

	private _createTab({ id, title, harness, status }: ITabView, isShown: boolean): HTMLElement {
		const { _strings: strings } = this;
		const name = title ?? strings.newConversation;
		const states = { idle: '', working: strings.tabWorking, waiting: strings.activityWaiting, done: strings.tabDone };
		const mark = status === 'idle' ? undefined : icon({ working: 'loading', waiting: 'question', done: 'circle-filled' }[status]);
		mark?.classList.add('tab-mark');
		mark?.classList.toggle('codicon-modifier-spin', status === 'working');
		const close = iconButton('close', strings.closeTab, () => this._onClose(id));
		close.tabIndex = -1; // The Delete key does it.
		close.addEventListener('click', event => event.stopPropagation());
		const tab = h('div', `tab ${status} ${harness}`, mark, h('span', 'tab-title', name), close);
		tab.title = [name, states[status]].filter(text => !!text).join('\n');
		tab.tabIndex = isShown ? 0 : -1;
		tab.setAttribute('role', 'tab');
		tab.setAttribute('aria-selected', String(isShown));
		tab.setAttribute('aria-label', tab.title.replace('\n', ', '));
		this._ids.set(tab, id);
		this._drag.add(tab);
		tab.addEventListener('click', event => this._onShow(id, event.detail > 0));
		tab.addEventListener('mousedown', event => {
			if (event.button === 1) {
				event.preventDefault(); // Would scroll with the mouse.
			}
		});
		tab.addEventListener('auxclick', event => {
			if (event.button === 1) {
				this._onClose(id);
			}
		});
		tab.addEventListener('keydown', event => {
			if (event.ctrlKey && event.shiftKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
				const before = event.key === 'ArrowLeft' ? tab.previousElementSibling : tab.nextElementSibling?.nextElementSibling;
				if (event.key === 'ArrowLeft' ? before : tab.nextElementSibling) {
					this._onMove(id, before ? this._ids.get(before) : undefined);
				}
				event.preventDefault();
				event.stopPropagation();
				return;
			}
			const next = event.key === 'ArrowRight' ? tab.nextElementSibling : event.key === 'ArrowLeft' ? tab.previousElementSibling : undefined;
			if (next instanceof HTMLElement) {
				next.focus();
				next.click();
			} else if (event.key === 'Enter' || event.key === ' ') {
				this._onShow(id, false);
			} else if (event.key === 'Delete') {
				this._onClose(id);
			} else {
				return;
			}
			event.preventDefault();
		});
		return tab;
	}
}
