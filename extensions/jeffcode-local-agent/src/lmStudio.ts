/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'child_process';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';

const host = '127.0.0.1';
const port = 1234;

/** Where LM Studio answers; it also understands the API of Claude under this address. */
export const lmStudioUrl = `http://${host}:${port}`;

/** A model in memory. */
export interface ILoadedModel {
	/** Name to give to use this copy of the model. */
	readonly id: string;
	readonly contextLength: number;
}

/** A language model installed in LM Studio. */
export interface ILocalModel {
	readonly key: string;
	readonly name: string;
	/** Number of parameters, such as `27B`. */
	readonly parameters: string | undefined;
	readonly quantization: string | undefined;
	readonly size: number;
	readonly maxContextLength: number;
	/** Whether the model was trained to use tools, without which an agent can only talk. */
	readonly usesTools: boolean;
	readonly seesImages: boolean;
	readonly loaded: readonly ILoadedModel[];
}

/** The part of the answer of `GET /api/v1/models` that is used here. */
interface IModelsResponse {
	readonly models: readonly {
		readonly type: string;
		readonly key: string;
		readonly display_name?: string;
		readonly params_string?: string | null;
		readonly quantization?: { readonly name?: string | null } | null;
		readonly size_bytes?: number;
		readonly max_context_length?: number;
		readonly capabilities?: { readonly trained_for_tool_use?: boolean; readonly vision?: boolean } | null;
		readonly loaded_instances?: readonly { readonly id: string; readonly config?: { readonly context_length?: number } }[];
	}[];
}

/** LM Studio answered with an error; the message is its own. */
export class LmStudioError extends Error { }

/** Uses `http` rather than `fetch`, which gives up after five minutes: loading a large model can take longer. */
function request<T>(method: 'GET' | 'POST', route: string, body?: object, timeout?: number): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const payload = body && JSON.stringify(body);
		const req = http.request({
			// A connection that is used again keeps its short idle timeout, which would stop a model being loaded.
			host, port, method, path: route, timeout, agent: false,
			headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
		}, res => {
			const chunks: Buffer[] = [];
			res.on('data', chunk => chunks.push(chunk));
			res.on('error', reject);
			res.on('end', () => {
				const text = Buffer.concat(chunks).toString('utf8');
				if (res.statusCode !== 200) {
					reject(new LmStudioError(readError(text) ?? `HTTP ${res.statusCode}`));
					return;
				}
				try {
					resolve(JSON.parse(text));
				} catch (error) {
					reject(error);
				}
			});
		});
		req.on('timeout', () => req.destroy(new Error('LM Studio did not answer in time.')));
		req.on('error', reject);
		req.end(payload);
	});
}

function readError(text: string): string | undefined {
	try {
		const error = JSON.parse(text).error;
		return typeof error === 'string' ? error : error?.message;
	} catch {
		return undefined;
	}
}

/** The language models installed in LM Studio, or `undefined` when its server is not running. */
export async function listModels(): Promise<ILocalModel[] | undefined> {
	let response: IModelsResponse;
	try {
		response = await request<IModelsResponse>('GET', '/api/v1/models', undefined, 10_000);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ECONNREFUSED') {
			return undefined;
		}
		throw error;
	}
	return response.models.filter(model => model.type === 'llm').map(model => ({
		key: model.key,
		name: model.display_name || model.key,
		parameters: model.params_string ?? undefined,
		quantization: model.quantization?.name ?? undefined,
		size: model.size_bytes ?? 0,
		maxContextLength: model.max_context_length ?? 0,
		usesTools: model.capabilities?.trained_for_tool_use === true,
		seesImages: model.capabilities?.vision === true,
		loaded: (model.loaded_instances ?? []).map(instance => ({ id: instance.id, contextLength: instance.config?.context_length ?? 0 })),
	}));
}

/**
 * Starts the server of LM Studio, for this computer only.
 * @returns whether LM Studio is installed.
 */
export async function startServer(): Promise<boolean> {
	const lms = path.join(os.homedir(), '.lmstudio', 'bin', process.platform === 'win32' ? 'lms.exe' : 'lms');
	try {
		await promisify(execFile)(lms, ['server', 'start', '--bind', host, '-p', String(port)], { timeout: 60_000, windowsHide: true });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			return false;
		}
		throw error;
	}
	return true;
}

/** Loads a model in memory, which can take minutes, and returns the name of the loaded copy. */
export async function loadModel(key: string, contextLength: number): Promise<string> {
	const response = await request<{ readonly instance_id: string }>('POST', '/api/v1/models/load', { model: key, context_length: contextLength });
	return response.instance_id;
}

export async function unloadModel(id: string): Promise<void> {
	await request('POST', '/api/v1/models/unload', { instance_id: id }, 30_000);
}
