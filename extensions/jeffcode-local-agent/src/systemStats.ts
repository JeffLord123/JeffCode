/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'child_process';
import * as os from 'os';
import { ISystemStats } from './protocol';

const interval = 2000;
const mebibyte = 1024 * 1024;

/** Reads the answer of `nvidia-smi`; with several graphics cards, the memory of all of them is added up. */
export function parseNvidia(text: string): ISystemStats['gpu'] {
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

function run(file: string, args: readonly string[]): Promise<string | undefined> {
	return new Promise(resolve => execFile(file, args, { timeout: 5000, windowsHide: true }, (error, output) => resolve(error ? undefined : output)));
}

/** Reads the use of the memory and of the graphics card, only while someone looks at it. */
export class SystemStats {

	private _timer: NodeJS.Timeout | undefined;
	private _reading = false;
	/** Without a card of NVIDIA, its tool is not asked again after a few tries. */
	private _nvidiaTries = process.platform === 'darwin' ? 0 : 3;

	constructor(private readonly _onRead: (stats: ISystemStats) => void) { }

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
		const [nvidia, vmStat] = await Promise.all([
			this._nvidiaTries ? run('nvidia-smi', ['--query-gpu=memory.used,memory.total,utilization.gpu,temperature.gpu', '--format=csv,noheader,nounits']) : undefined,
			process.platform === 'darwin' ? run('vm_stat', []) : undefined,
		]);
		this._reading = false;
		const gpu = nvidia ? parseNvidia(nvidia) : undefined;
		this._nvidiaTries = gpu ? 3 : Math.max(0, this._nvidiaTries - 1);
		if (this._timer) {
			const ramTotal = os.totalmem();
			this._onRead({ ramTotal, ramUsed: (vmStat && parseVmStat(vmStat)) || ramTotal - os.freemem(), gpu });
		}
	}
}
