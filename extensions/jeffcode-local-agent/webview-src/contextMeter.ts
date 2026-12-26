/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ContextKind, IContextView, IPanelState } from '../src/protocol';
import type { Strings } from '../src/strings';
import { format, h, icon, svg } from './dom';
import { closeMenu, openPopover } from './menu';

const radius = 6;
const length = 2 * Math.PI * radius;

function percents(ratio: number): string {
	const value = ratio * 100;
	return `${value > 0 && value < 10 ? value.toFixed(1) : Math.round(value)}%`;
}

function thousands(tokens: number): string {
	return tokens < 1000 ? String(tokens) : `${(tokens / 1000).toFixed(tokens < 100_000 ? 1 : 0)}k`;
}

/** A circle that fills up with the context of the model; it opens what the context is made of. */
export class ContextMeter {

	readonly element = h('button', 'context-button');
	private readonly _fill = svg('circle', { class: 'ring-fill', cx: 8, cy: 8, r: radius, transform: 'rotate(-90 8 8)' });
	private readonly _value = h('span');
	private readonly _panel = h('div', 'popover context-panel');
	private _isOpen = false;
	private _state: IPanelState | undefined;
	private _context: IContextView | undefined;

	constructor(private readonly _strings: Strings, private readonly _read: () => void, private readonly _compact: () => void) {
		this.element.type = 'button';
		this.element.setAttribute('aria-haspopup', 'dialog');
		this.element.setAttribute('aria-expanded', 'false');
		this.element.append(svg('svg', { class: 'ring', viewBox: '0 0 16 16', 'aria-hidden': 'true' }, svg('circle', { class: 'ring-track', cx: 8, cy: 8, r: radius }), this._fill), this._value);
		this.element.addEventListener('click', () => this._toggle());
		this._panel.setAttribute('role', 'dialog');
		this._panel.setAttribute('aria-label', _strings.contextTitle);
	}

	update(state: IPanelState): void {
		const wasBusy = !!this._state?.activity;
		this._state = state;
		const { usage } = state;
		const ratio = usage ? Math.min(1, usage.contextTokens / usage.contextLength) : 0;
		this._fill.style.strokeDasharray = `${ratio * length} ${length}`;
		this.element.dataset.level = ratio > 0.9 ? 'full' : ratio > 0.75 ? 'high' : '';
		this._value.textContent = usage ? percents(ratio) : '';
		const total = usage?.contextLength ?? state.settings?.contextLength ?? 0;
		this.element.title = usage ? format(this._strings.contextDetail, usage.contextTokens.toLocaleString(), total.toLocaleString()) : this._strings.contextTitle;
		this.element.setAttribute('aria-label', `${this._strings.contextTitle} ${this._value.textContent}`);
		if (this._isOpen) {
			this._render();
			if (wasBusy && !state.activity) {
				this._read();
			}
		}
	}

	show(context: IContextView): void {
		this._context = context;
		if (this._isOpen) {
			this._render();
		}
	}

	private _toggle(): void {
		if (this._isOpen) {
			closeMenu();
			return;
		}
		this._context = undefined;
		this._render();
		openPopover(this.element, this._panel, () => this._isOpen = false);
		this._isOpen = true;
		this._read();
	}

	private _render(): void {
		const { _state: state, _context: context, _strings: strings } = this;
		const parts = (context?.parts ?? []).filter(part => part.tokens > 0);
		const names: Record<ContextKind, string> = {
			system: strings.partSystem, tools: strings.partTools, messages: strings.partMessages, files: strings.partFiles, pictures: strings.partPictures,
			summary: strings.partSummary, other: strings.partOther, reserved: strings.partReserved, free: strings.partFree,
		};
		const usage = state?.usage;
		const total = usage?.contextLength ?? context?.contextLength ?? state?.settings?.contextLength ?? 0;
		const used = usage?.contextTokens ?? parts.filter(({ kind }) => kind !== 'free' && kind !== 'reserved').reduce((sum, { tokens }) => sum + tokens, 0);
		const model = state?.models?.find(({ key }) => key === state.model)?.name ?? '';

		const bar = h('div', 'context-bar', ...parts.map(({ kind, tokens }) => {
			const part = h('span', `context-part part-${kind}`);
			part.style.flexGrow = String(tokens);
			return part;
		}));
		bar.setAttribute('aria-hidden', 'true');
		const rows = parts.map(({ kind, label, tokens }) => h('tr', '',
			h('td', '', h('span', `context-dot part-${kind}`), label ?? names[kind]), h('td', '', thousands(tokens)), h('td', '', percents(tokens / total))));
		const compacting = state?.activity?.kind === 'compacting';
		const compact = h('button', 'button', ...(compacting ? [icon('loading')] : []), compacting ? strings.compacting : strings.compact);
		compact.firstElementChild?.classList.add('codicon-modifier-spin');
		compact.type = 'button';
		compact.disabled = !!state?.activity || !context?.canCompact;
		compact.addEventListener('click', () => this._compact());
		const heading = h('tr', '', ...[strings.columnPart, strings.columnTokens, '%'].map(name => h('th', '', name)));
		this._panel.replaceChildren(
			h('h2', '', strings.contextTitle),
			h('div', 'context-model', h('span', '', model), h('span', '', format(strings.contextTotal, thousands(used), thousands(total), percents(total ? used / total : 0)))),
			...(parts.length ? [bar, h('table', '', h('thead', '', heading), h('tbody', '', ...rows))] : [h('p', 'popover-note', context ? strings.contextUnknown : strings.contextReading)]),
			h('div', 'context-actions', compact),
			h('p', 'popover-note', strings.compactNote));
	}
}
