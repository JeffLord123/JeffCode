/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'child_process';
import * as os from 'os';
import { IMeasure, ISystemStats } from './protocol';

const interval = 2000;
/** The memory of the processes changes slowly, and takes longer to read: once in this many times. */
const processesEvery = 4;
const mebibyte = 1024 * 1024;
/** The program of LM Studio that runs the models. */
const engine = 'llama-server';

/** What the graphics cards say. */
export interface IGraphicsStats {
	readonly vramUsed: number;
	readonly vramTotal: number;
	readonly load: number | undefined;
	readonly temperature: number | undefined;
}

/** What the agent of this window does, to tell its share from the rest. */
export interface IAgentLoad {
	/** Graphics memory its model takes, 0 when there is none. */
	readonly vram: number;
	readonly holdsModel: boolean;
	/** Whether the model is reading or writing right now. */
	readonly isWorking: boolean;
}

/** Reads the answer of `nvidia-smi`; with several graphics cards, the memory of all of them is added up. */
export function parseNvidia(text: string): IGraphicsStats | undefined {
	const cards = text.split('\n').map(line => line.split(',').map(value => Number.parseFloat(value))).filter(([used, total]) => used >= 0 && total > 0);
	if (!cards.length) {
		return undefined;
	}
	const highest = (index: number) => {
		const values = cards.map(card => card[index]).filter(value => Number.isFinite(value));
		return values.length ? Math.max(...values) : undefined;
	};
	return {
		vramUsed: cards.reduce((sum, card) => sum + card[0], 0) * mebibyte,
		vramTotal: cards.reduce((sum, card) => sum + card[1], 0) * mebibyte,
		load: highest(2),
		temperature: highest(3),
	};
}

/** Memory in use on macOS, where what is called free leaves out what the system can take back at any time. */
export function parseVmStat(text: string): number | undefined {
	const pageSize = Number(/page size of (?<size>\d+) bytes/.exec(text)?.groups?.size);
	const pages = ['Pages active', 'Pages wired down', 'Pages occupied by compressor']
		.map(name => Number(new RegExp(`${name}:\\s+(?<count>\\d+)`).exec(text)?.groups?.count));
	const used = pages.reduce((sum, count) => sum + count, 0) * pageSize;
	return Number.isFinite(used) ? used : undefined;
}

/** The memory of the processes that run the models, from `tasklist` on Windows or `ps`. */
export function parseProcesses(text: string): number {
	let total = 0;
	for (const line of text.split('\n').filter(candidate => candidate.includes(engine))) {
		// `tasklist` writes thousands with the separator of the system: only its digits count.
		const cell = /"(?<memory>[^"]*)"\s*$/.exec(line)?.groups?.memory ?? /^\s*(?<memory>\d+)/.exec(line)?.groups?.memory;
		total += Number(cell?.replace(/\D/g, '') ?? 0) * 1024;
	}
	return total;
}

/**
 * Tells how much of a load comes from the model: what is above the usual load of the computer, which
 * is learned while the model rests.
 */
export class LoadSplitter {

	private _usual: number | undefined;

	split(load: number, isWorking: boolean): IMeasure {
		if (!isWorking) {
			this._usual = this._usual === undefined ? load : this._usual * 0.7 + load * 0.3;
		}
		return { used: load, agent: isWorking ? Math.max(0, load - (this._usual ?? 0)) : 0, total: 100 };
	}
}

function readCpuTimes(): { readonly idle: number; readonly total: number } {
	const times = os.cpus().map(cpu => cpu.times);
	return {
		idle: times.reduce((sum, time) => sum + time.idle, 0),
		total: times.reduce((sum, time) => sum + time.idle + time.user + time.sys + time.nice + time.irq, 0),
	};
}

function readGraphics(): Promise<string | undefined> {
	return run('nvidia-smi', ['--query-gpu=memory.used,memory.total,utilization.gpu,temperature.gpu', '--format=csv,noheader,nounits']);
}

/** The graphics memory in use and all there is, when it can be known. */
export async function readVram(): Promise<{ readonly used: number; readonly total: number } | undefined> {
	const text = process.platform === 'darwin' ? undefined : await readGraphics();
	const stats = text ? parseNvidia(text) : undefined;
	return stats && { used: stats.vramUsed, total: stats.vramTotal };
}

function run(file: string, args: readonly string[]): Promise<string | undefined> {
	return new Promise(resolve => execFile(file, args, { timeout: 5000, windowsHide: true }, (error, output) => resolve(error ? undefined : output)));
}

/** Reads the use of the memory and of the graphics card, only while someone looks at it. */
export class SystemStats {

	private _timer: NodeJS.Timeout | undefined;
	private _reading = false;
	/** Without a card of NVIDIA, its tool is not asked again after a few tries. */
	private _nvidiaTries = process.platform === 'darwin' ? 0 : 3;
	private readonly _cpuLoad = new LoadSplitter();
	private readonly _gpuLoad = new LoadSplitter();
	private _cpuTimes = readCpuTimes();
	private _engineMemory = 0;
	private _count = 0;

	constructor(private readonly _getAgent: () => IAgentLoad, private readonly _onRead: (stats: ISystemStats) => void) { }

	setActive(active: boolean): void {
		if (active === !!this._timer) {
			return;
		}
		if (active) {
			this._timer = setInterval(() => this._read(), interval);
			void this._read();
		} else {
			clearInterval(this._timer);
			this._timer = undefined;
		}
	}

	dispose(): void {
		this.setActive(false);
	}

	private async _read(): Promise<void> {
		if (this._reading) {
			return;
		}
		this._reading = true;
		const agent = this._getAgent();
		const readsProcesses = agent.holdsModel && this._count++ % processesEvery === 0;
		const [nvidia, vmStat, processes] = await Promise.all([
			this._nvidiaTries ? readGraphics() : undefined,
			process.platform === 'darwin' ? run('vm_stat', []) : undefined,
			!readsProcesses ? undefined : process.platform === 'win32' ? run('tasklist', ['/fi', `imagename eq ${engine}.exe`, '/fo', 'csv', '/nh']) : run('ps', ['-axo', 'rss=,comm=']),
		]);
		this._reading = false;
		if (!agent.holdsModel) {
			this._engineMemory = 0;
			this._count = 0;
		} else if (processes !== undefined) {
			this._engineMemory = parseProcesses(processes);
		}
		const gpu = nvidia ? parseNvidia(nvidia) : undefined;
		this._nvidiaTries = gpu ? 3 : Math.max(0, this._nvidiaTries - 1);
		if (this._timer) {
			const times = readCpuTimes();
			const elapsed = times.total - this._cpuTimes.total;
			const cpu = elapsed > 0 ? (1 - (times.idle - this._cpuTimes.idle) / elapsed) * 100 : 0;
			this._cpuTimes = times;
			const ramTotal = os.totalmem();
			const ramUsed = (vmStat && parseVmStat(vmStat)) || ramTotal - os.freemem();
			this._onRead({
				ram: { used: ramUsed, agent: Math.min(ramUsed, this._engineMemory), total: ramTotal },
				cpu: this._cpuLoad.split(cpu, agent.isWorking),
				gpu: gpu && {
					vram: { used: gpu.vramUsed, agent: Math.min(gpu.vramUsed, agent.vram), total: gpu.vramTotal },
					load: gpu.load === undefined ? undefined : this._gpuLoad.split(gpu.load, agent.isWorking),
					temperature: gpu.temperature,
				},
			});
		}
	}
}
