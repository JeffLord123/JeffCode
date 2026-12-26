/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { CountersView, IMeasure, ISystemStats } from '../src/protocol';
import type { Strings } from '../src/strings';
import { format, gigabytes, h, svg } from './dom';

/** One minute, read every two seconds. */
const maxSamples = 30;
const graph = { width: 100, height: 28 };
const gauge = { size: 64, radius: 25, sweep: 270 };
/** From this share on, what is left is not enough to load anything. */
const nearlyFull = 0.92;

type CounterId = 'gpu' | 'vram' | 'cpu' | 'ram';

interface ISample {
	readonly used: number;
	readonly agent: number;
}

interface ICounter {
	readonly id: CounterId;
	readonly label: string;
	readonly name: string;
	readonly value: string;
	readonly title: string;
	readonly measure: IMeasure;
}

/** The parts of a counter that change; they are kept so that the needles and the arcs move. */
interface ICounterView {
	readonly element: HTMLElement;
	readonly label: HTMLElement;
	readonly value: HTMLElement;
	update(samples: readonly ISample[]): void;
}

function createGraph(): { readonly element: SVGElement; update(samples: readonly ISample[]): void } {
	const rest = svg('path', { class: 'counter-rest' });
	const agent = svg('path', { class: 'counter-agent' });
	const line = svg('path', { class: 'counter-line' });
	const element = svg('svg', { class: 'graph', viewBox: `0 0 ${graph.width} ${graph.height}`, preserveAspectRatio: 'none' }, rest, agent, line);
	return {
		element, update: samples => {
			const x = (index: number) => graph.width - (samples.length - 1 - index) * graph.width / (maxSamples - 1);
			const y = (ratio: number) => 1 + (graph.height - 1) * (1 - ratio);
			const points = (read: (sample: ISample) => number) => samples.map((sample, index) => `${x(index).toFixed(1)},${y(read(sample)).toFixed(1)}`);
			const top = points(sample => sample.used);
			const middle = points(sample => sample.used - sample.agent);
			const right = `${graph.width},${graph.height}`;
			const left = `${x(0).toFixed(1)},${graph.height}`;
			rest.setAttribute('d', `M${left} L${middle.join(' L')} L${right} Z`);
			agent.setAttribute('d', `M${middle.join(' L')} L${[...top].reverse().join(' L')} Z`);
			line.setAttribute('d', `M${top.join(' L')}`);
		}
	};
}

function createGauge(): { readonly element: SVGElement; update(samples: readonly ISample[]): void } {
	const { size, radius, sweep } = gauge;
	const center = size / 2;
	const length = 2 * Math.PI * radius * sweep / 360;
	// The circle starts at the bottom left, and leaves room for the number at the bottom.
	const arc = (name: string) => svg('circle', { class: name, cx: center, cy: center, r: radius, transform: `rotate(135 ${center} ${center})`, 'stroke-dasharray': `${length} 1000` });
	const rest = arc('gauge-arc gauge-rest');
	const agent = arc('gauge-arc gauge-agent');
	const needle = svg('g', { class: 'gauge-needle' }, svg('path', { d: `M${center - 1.6},${center} L${center},${center - radius + 6} L${center + 1.6},${center} Z` }), svg('circle', { cx: center, cy: center, r: 2.6 }));
	const element = svg('svg', { class: 'gauge', viewBox: `0 0 ${size} ${size - 8}` }, arc('gauge-arc gauge-track'), rest, agent, needle);
	return {
		element, update: samples => {
			const { used, agent: share } = samples[samples.length - 1];
			const others = (used - share) * length;
			rest.style.strokeDasharray = `${others} 1000`;
			agent.style.strokeDasharray = `${share * length} 1000`;
			agent.style.strokeDashoffset = `${-others}`;
			needle.style.transform = `rotate(${used * sweep - sweep / 2}deg)`;
		}
	};
}

/** Shows how much of the computer is used, and what the local model takes of it. */
export class Counters {

	readonly element = h('button', 'counters');
	private readonly _samples = new Map<CounterId, ISample[]>();
	private readonly _views = new Map<CounterId, ICounterView>();
	private _view: CountersView = 'graphs';
	private _stats: ISystemStats | undefined;

	constructor(private readonly _strings: Strings, onToggle: (view: CountersView) => void) {
		this.element.type = 'button';
		this.element.addEventListener('click', () => onToggle(this._view === 'graphs' ? 'gauges' : 'graphs'));
	}

	setView(view: CountersView): void {
		if (view !== this._view) {
			this._view = view;
			this._views.clear();
			this._render();
		}
	}

	update(stats: ISystemStats): void {
		this._stats = stats;
		for (const { id, measure } of this._list(stats)) {
			const total = measure.total || 1;
			const used = Math.min(1, Math.max(0, measure.used / total));
			this._samples.set(id, [...this._samples.get(id) ?? [], { used, agent: Math.min(used, measure.agent / total) }].slice(-maxSamples));
		}
		this._render();
	}

	private _list({ gpu, cpu, ram }: ISystemStats): ICounter[] {
		const memory = (id: CounterId, label: string, name: string, measure: IMeasure): ICounter => ({
			id, label, name, measure, value: `${gigabytes(measure.used)}/${Math.round(measure.total / 1024 ** 3)}`,
			title: format(this._strings.memoryDetail, name, gigabytes(measure.used), gigabytes(measure.total), gigabytes(measure.agent), gigabytes(measure.used - measure.agent)),
		});
		const load = (id: CounterId, label: string, name: string, measure: IMeasure, temperature?: number): ICounter => ({
			id, label, name, measure, value: `${Math.round(measure.used)}%${temperature === undefined ? '' : ` ${Math.round(temperature)}°`}`,
			title: format(this._strings.loadDetail, name, Math.round(measure.used), Math.round(measure.agent), Math.round(measure.used - measure.agent))
				+ (temperature === undefined ? '' : `\n${format(this._strings.temperature, Math.round(temperature))}`),
		});
		return [
			...(gpu?.load ? [load('gpu', this._strings.gpu, this._strings.gpuName, gpu.load, gpu.temperature)] : []),
			...(gpu ? [memory('vram', this._strings.vram, this._strings.vramName, gpu.vram)] : []),
			load('cpu', this._strings.cpu, this._strings.cpuName, cpu),
			memory('ram', this._strings.ram, this._strings.ramName, ram),
		];
	}

	private _render(): void {
		if (!this._stats) {
			return;
		}
		const list = this._list(this._stats);
		const isKnown = this._views.size === list.length && list.every(({ id }) => this._views.has(id));
		if (!isKnown) {
			this._views.clear();
			for (const { id } of list) {
				this._views.set(id, this._create());
			}
			this.element.className = `counters ${this._view}`;
			this.element.replaceChildren(...[...this._views.values()].map(view => view.element));
		}
		for (const { id, label, value, title, measure } of list) {
			const view = this._views.get(id)!;
			view.label.textContent = label;
			view.value.textContent = value;
			view.element.title = `${title}\n\n${this._view === 'graphs' ? this._strings.showGauges : this._strings.showGraphs}`;
			view.element.classList.toggle('full', (id === 'vram' || id === 'ram') && measure.used / measure.total > nearlyFull);
			view.update(this._samples.get(id) ?? []);
		}
		this.element.setAttribute('aria-label', [...list.map(({ name, value }) => `${name} ${value}`), this._view === 'graphs' ? this._strings.showGauges : this._strings.showGraphs].join(', '));
	}

	private _create(): ICounterView {
		const { element: drawing, update } = this._view === 'graphs' ? createGraph() : createGauge();
		drawing.setAttribute('aria-hidden', 'true');
		const label = h('span', 'counter-label');
		const value = h('span', 'counter-value');
		return { element: h('span', 'counter', ...(this._view === 'graphs' ? [label, value, drawing] : [drawing, value, label])), label, value, update };
	}
}
