/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'fs';
import * as path from 'path';

/**
 * Remembers which agents use the models that JeffCode loaded, across all its windows, so that the
 * last one to stop frees the memory. Models loaded by someone else have no lease and are left alone.
 *
 * A lease is an empty file named after the model, the process of the window and a number. Those of a
 * window that crashed, or was closed before it could free the memory, are recognized by their dead
 * process: see {@link sweep}.
 */
export class ModelLeases {

	private _count = 0;

	constructor(private readonly _directory: string) { }

	/** Adds an agent to a model that JeffCode loaded, and returns the way to remove it. */
	async acquire(model: string): Promise<string> {
		await fs.mkdir(this._directory, { recursive: true });
		const lease = path.join(this._directory, `${encodeURIComponent(model)}.${process.pid}.${++this._count}`);
		await fs.writeFile(lease, '');
		return lease;
	}

	/**
	 * Adds an agent to a model that was already in memory. Returns `undefined` when it has no lease,
	 * not even of a dead process: it was then loaded by someone else.
	 */
	async join(model: string): Promise<string | undefined> {
		// Joins before looking: an agent that stops at the same time then leaves the model in memory.
		const lease = await this.acquire(model);
		if ((await this._read(model)).some(other => other.file !== lease)) {
			return lease;
		}
		await fs.rm(lease, { force: true });
		return undefined;
	}

	/**
	 * Removes an agent from a model, and calls `unload` when it was the last one. The lease goes last,
	 * so that the model is not forgotten if this process is stopped in the meantime.
	 */
	async release(model: string, lease: string, unload: () => Promise<void>): Promise<void> {
		try {
			if (!await this._isUsed(model, lease)) {
				await unload();
			}
		} finally {
			await fs.rm(lease, { force: true });
		}
	}

	/** Frees the models whose agents are all gone without having done it. */
	async sweep(unload: (model: string) => Promise<void>): Promise<void> {
		const models = new Set((await this._readNames()).map(name => decodeURIComponent(name.replace(/\.\d+\.\d+$/, ''))));
		for (const model of models) {
			const leases = await this._read(model);
			if (leases.length && !leases.some(lease => isRunning(lease.pid))) {
				await unload(model);
				await Promise.all(leases.map(lease => fs.rm(lease.file, { force: true })));
			}
		}
	}

	private async _isUsed(model: string, except?: string): Promise<boolean> {
		for (const lease of await this._read(model)) {
			if (lease.file === except) {
				continue;
			}
			if (isRunning(lease.pid)) {
				return true;
			}
			await fs.rm(lease.file, { force: true });
		}
		return false;
	}

	private async _read(model: string): Promise<{ readonly file: string; readonly pid: number }[]> {
		const prefix = `${encodeURIComponent(model)}.`;
		return (await this._readNames()).flatMap(name => {
			const pid = name.startsWith(prefix) ? /^(?<pid>\d+)\.\d+$/.exec(name.substring(prefix.length))?.groups?.pid : undefined;
			return pid ? [{ file: path.join(this._directory, name), pid: Number(pid) }] : [];
		});
	}

	private async _readNames(): Promise<string[]> {
		try {
			return await fs.readdir(this._directory);
		} catch {
			return []; // No model was ever loaded.
		}
	}
}

function isRunning(pid: number): boolean {
	try {
		process.kill(pid, 0); // Signal 0 only checks that the process exists.
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === 'EPERM';
	}
}
