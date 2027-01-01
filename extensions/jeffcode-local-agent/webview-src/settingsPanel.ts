/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { checkFit } from '../src/memoryFit';
import type { IPanelState, ISettingsChange, IStorageUse, ISystemStats, MessageFromPanel } from '../src/protocol';
import type { Strings } from '../src/strings';
import { format, gigabytes, h, icon, iconButton, segments } from './dom';
import { closeMenu, openPopover } from './menu';

const freeAfterChoices = [5, 15, 30, 60, 0];
/** In days. */
const keepChoices = [30, 90, 365, 0];
const defaultShare = 0.5;

/** `65536` as `64k`. */
export function formatContext(tokens: number): string {
	return `${Math.round(tokens / 1024)}k`;
}

/** Bytes as a file manager would tell them. */
function formatSize(bytes: number): string {
	const megabytes = bytes / 1024 ** 2;
	return megabytes < 0.1 ? `${Math.ceil(bytes / 1024)} KB` : megabytes >= 1024 ? `${(megabytes / 1024).toFixed(1)} GB` : `${megabytes.toFixed(megabytes < 10 ? 1 : 0)} MB`;
}

export function effortLabel(effort: string, strings: Strings): string {
	const labels: Readonly<Record<string, string>> = {
		off: strings.effortOff, on: strings.effortOn, minimal: strings.effortMinimal, low: strings.effortLow, medium: strings.effortMedium, high: strings.effortHigh, xhigh: strings.effortVeryHigh, max: strings.effortMax,
	};
	return labels[effort] ?? effort;
}

/** Every setting of the local agents, over the panel. */
export class SettingsPanel {

	readonly button: HTMLButtonElement;
	private readonly _element = h('div', 'popover settings');
	private _isOpen = false;
	private _isSliding = false;
	private _state: IPanelState | undefined;
	private _stats: ISystemStats | undefined;
	private _storage: IStorageUse | undefined;

	constructor(private readonly _strings: Strings, private readonly _post: (message: MessageFromPanel) => void) {
		this.button = iconButton('settings-gear', _strings.settings, () => this._toggle());
		this.button.setAttribute('aria-haspopup', 'dialog');
		this._element.setAttribute('role', 'dialog');
		this._element.setAttribute('aria-label', _strings.settings);
	}

	update(state: IPanelState): void {
		this._state = state;
		this._refresh();
	}

	updateStats(stats: ISystemStats): void {
		this._stats = stats;
		const old = this._element.querySelector('.fit');
		if (this._isOpen && old) {
			old.replaceWith(this._createFit());
		}
	}

	showStorage(use: IStorageUse): void {
		this._storage = use;
		this._refresh();
	}

	private _change(change: ISettingsChange): void {
		this._post({ type: 'configure', change });
	}

	private _toggle(): void {
		if (this._isOpen) {
			closeMenu();
			return;
		}
		this._render();
		openPopover(this.button, this._element, () => {
			this._isOpen = false;
			this._isSliding = false;
		});
		this._isOpen = true;
		this._post({ type: 'measureStorage' });
		this._element.querySelector<HTMLElement>('input, button, select')?.focus();
	}

	/** Shows the new state without taking a slider away from the hand, nor the focus from where it is. */
	private _refresh(): void {
		if (!this._isOpen || this._isSliding) {
			return;
		}
		const focused = [...this._element.querySelectorAll('input, button, select')].indexOf(document.activeElement ?? this._element);
		const { scrollTop } = this._element;
		this._render();
		this._element.scrollTop = scrollTop;
		this._element.querySelectorAll<HTMLElement>('input, button, select')[focused]?.focus({ preventScroll: true });
	}

	private _render(): void {
		const { _state: state, _strings: strings } = this;
		if (!state) {
			return;
		}
		const model = state.models?.find(({ key }) => key === state.model);
		this._element.replaceChildren(
			h('h2', '', strings.settings),
			...(model && state.settings ? [h('h3', '', model.name), ...this._createModel(state.settings)] : []),
			h('h3', '', strings.agent),
			this._createInternet(state.internet),
			this._createField(strings.counters, segments(strings.counters, [{ id: 'graphs', label: strings.graphs }, { id: 'gauges', label: strings.gauges }], state.counters, counters => this._change({ counters }))),
			this._createField(strings.freeAfter, this._createSelect(strings.freeAfter, freeAfterChoices.includes(state.freeAfter) ? freeAfterChoices : [state.freeAfter, ...freeAfterChoices],
				state.freeAfter, minutes => minutes ? format(strings.minutes, minutes) : strings.never, freeAfter => this._change({ freeAfter }))),
			this._createField(strings.dictationLanguage, this._createSelect(strings.dictationLanguage, ['', ...state.languages.map(({ code }) => code), 'auto'], state.dictationLanguage,
				code => code === '' ? strings.sameLanguage : code === 'auto' ? strings.anyLanguage : state.languages.find(language => language.code === code)?.name ?? code, dictationLanguage => this._change({ dictationLanguage }))),
			h('h3', '', strings.conversations),
			this._createField(strings.keepFor, this._createSelect(strings.keepFor, keepChoices.includes(state.keepConversations) ? keepChoices : [state.keepConversations, ...keepChoices],
				state.keepConversations, days => this._formatDays(days), keepConversations => this._change({ keepConversations })), strings.keepNote),
			this._createStorage());
	}

	private _formatDays(days: number): string {
		const { _strings: strings } = this;
		return !days ? strings.always : days === 365 ? strings.year : days % 30 ? format(strings.days, days) : days === 30 ? strings.month : format(strings.months, days / 30);
	}

	/** What the conversations take on the disk, and where they are. */
	private _createStorage(): HTMLElement {
		const { _strings: strings, _storage: storage } = this;
		const show = h('button', 'link-button', strings.showFolder);
		show.type = 'button';
		show.addEventListener('click', () => this._post({ type: 'showStorage' }));
		const text = !storage ? strings.measuring : format(storage.count === 1 ? strings.conversationUse : strings.conversationsUse, storage.count.toLocaleString(), formatSize(storage.bytes));
		return h('div', 'field', h('div', 'field-row storage', h('span', '', text), show));
	}

	private _createModel({ contextLength, contextSteps, gpu, effort, efforts, tooSmall }: NonNullable<IPanelState['settings']>): HTMLElement[] {
		const { _strings: strings } = this;
		const steps = [...new Set([...contextSteps, contextLength])].sort((a, b) => a - b);
		const context = this._createSlider(strings.contextSize, 0, steps.length - 1, 1, steps.indexOf(contextLength), index => formatContext(steps[index]), index => this._change({ contextLength: steps[index] }));
		const isAuto = gpu === undefined;
		return [
			this._createField(strings.contextSize, context, tooSmall ? strings.contextTooSmall : this._state?.harness === 'claude' ? strings.contextClaude : strings.contextNote),
			...(this._stats && !this._stats.gpu ? [] : [this._createField(strings.gpuShare, h('div', 'field-stack',
				segments(strings.gpuShare, [{ id: 'auto', label: strings.automatic }, { id: 'custom', label: strings.custom }], isAuto ? 'auto' : 'custom', id => this._change({ gpu: id === 'auto' ? 'auto' : gpu ?? defaultShare })),
				isAuto ? undefined : this._createSlider(strings.gpuShare, 0, 100, 5, Math.round(gpu * 100), value => `${value}%`, value => this._change({ gpu: value / 100 }))))]),
			this._createFit(),
			this._createField(strings.effort, efforts.length ? segments(strings.effort, efforts.map(id => ({ id, label: effortLabel(id, strings) })), effort, id => this._change({ effort: id })) : undefined, efforts.length ? strings.effortNote : strings.effortNone),
			h('p', 'popover-note', strings.lmStudioNote),
		];
	}

	/** What the model needs with these settings, next to what is free now. */
	private _createFit(): HTMLElement {
		const { _strings: strings, _stats: stats, _state: state } = this;
		const model = state?.models?.find(({ key }) => key === state.model);
		if (!stats || !model) {
			return h('p', 'fit');
		}
		if (model.isMeasuring) {
			return h('p', 'fit', icon('dashboard'), h('span', '', strings.measuring));
		}
		const { fit, needed, free } = checkFit(model.need, stats);
		const text = format({ fits: strings.fits, slow: strings.fitsPartly, impossible: strings.fitsNot }[fit], gigabytes(needed), gigabytes(free));
		return h('p', `fit ${fit}`, icon(fit === 'fits' ? 'pass' : 'warning'), h('span', '', text));
	}

	private _createInternet(isOn: boolean): HTMLElement {
		const { _strings: strings } = this;
		const button = h('button', 'switch', h('span', 'switch-thumb'));
		button.type = 'button';
		button.setAttribute('role', 'switch');
		button.setAttribute('aria-checked', String(isOn));
		button.setAttribute('aria-label', strings.internet);
		button.addEventListener('click', () => this._change({ internet: !isOn }));
		return this._createField(strings.internet, button, isOn ? this._state?.harness === 'claude' ? strings.internetOnClaude : strings.internetOnDetail : strings.internetOffDetail);
	}

	private _createField(label: string, control: HTMLElement | undefined, note?: string): HTMLElement {
		return h('div', 'field', h('div', 'field-row', h('span', 'field-label', label), control), note ? h('p', 'popover-note', note) : undefined);
	}

	private _createSlider(label: string, min: number, max: number, step: number, value: number, toText: (value: number) => string, onChange: (value: number) => void): HTMLElement {
		const slider = h('input');
		slider.type = 'range';
		slider.min = String(min);
		slider.max = String(max);
		slider.step = String(step);
		slider.value = String(value);
		slider.setAttribute('aria-label', label);
		const text = h('span', 'slider-value');
		const show = () => {
			text.textContent = toText(Number(slider.value));
			slider.setAttribute('aria-valuetext', text.textContent);
			slider.style.setProperty('--ratio', String(max > min ? (Number(slider.value) - min) / (max - min) : 1));
		};
		show();
		slider.addEventListener('input', () => {
			this._isSliding = true;
			show();
		});
		slider.addEventListener('change', () => {
			this._isSliding = false;
			onChange(Number(slider.value));
		});
		// A slider that is let go where it was does not change: shows what was held back meanwhile.
		slider.addEventListener('pointerup', () => setTimeout(() => {
			if (this._isSliding) {
				this._isSliding = false;
				this._refresh();
			}
		}));
		return h('div', 'slider', slider, text);
	}

	private _createSelect<T extends string | number>(label: string, choices: readonly T[], current: T, toText: (choice: T) => string, onChange: (choice: T) => void): HTMLElement {
		const select = h('select', 'select', ...choices.map((choice, index) => {
			const option = h('option', '', toText(choice));
			option.value = String(index);
			option.selected = choice === current;
			return option;
		}));
		select.setAttribute('aria-label', label);
		select.addEventListener('change', () => onChange(choices[Number(select.value)]));
		return select;
	}
}
