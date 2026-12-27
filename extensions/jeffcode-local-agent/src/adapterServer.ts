/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { randomBytes } from 'crypto';
import * as http from 'http';
import { AddressInfo } from 'net';
import { pipeline } from 'stream';
import { isLoadingRefusal, refusalDelay, refusalLimit } from './loadingRefusal';
import { adaptMessages, IMessage } from './messages';
import { Effort, thinkingParameters } from './thinking';

const host = '127.0.0.1';

/**
 * Stands between the agents of this window and LM Studio, for this computer only, to send it
 * sessions that every model accepts; see {@link adaptMessages}. Answers go through untouched,
 * except when LM Studio refuses because it starts to load a model: it is asked again.
 */
export class AdapterServer {

	/** Only the agents started here know it. */
	readonly token = randomBytes(24).toString('hex');

	/** How hard each model thinks, whatever its agent asks for: agents do not know what a local model can do. */
	readonly efforts = new Map<string, Effort | undefined>();

	private _server: http.Server | undefined;
	private _url: Promise<string> | undefined;
	private _running = 0;

	/** Whether the model answers an agent now, also for what the agent does behind the scenes. */
	get isBusy(): boolean {
		return this._running > 0;
	}

	constructor(private readonly _target: string) { }

	/** Starts the server the first time, and returns its address. */
	start(): Promise<string> {
		this._url ??= new Promise<string>((resolve, reject) => {
			const server = this._server = http.createServer((request, response) => this._handle(request, response));
			// A model can think for minutes before its first word.
			server.requestTimeout = 0;
			server.once('error', error => {
				this._url = undefined;
				reject(error);
			});
			server.listen(0, host, () => resolve(`http://${host}:${(server.address() as AddressInfo).port}`));
		});
		return this._url;
	}

	dispose(): void {
		this._server?.close();
		this._server?.closeAllConnections();
	}

	private _handle(request: http.IncomingMessage, response: http.ServerResponse): void {
		if (request.headers.authorization !== `Bearer ${this.token}`) {
			response.writeHead(401).end();
			return;
		}
		const chunks: Buffer[] = [];
		request.on('data', chunk => chunks.push(chunk));
		request.on('error', () => response.destroy());
		request.on('end', () => this._forward(request, adaptBody(Buffer.concat(chunks), this.efforts), response));
	}

	private _forward(request: http.IncomingMessage, body: Buffer, response: http.ServerResponse): void {
		this._running++;
		response.once('close', () => this._running--);
		const headers = { ...request.headers, 'content-length': String(body.length) };
		delete headers.host;
		delete headers.authorization;
		delete headers['transfer-encoding'];
		const since = Date.now();
		let forwarded: http.ClientRequest;
		let retry: NodeJS.Timeout | undefined;
		const fail = (error: Error) => {
			if (response.headersSent) {
				response.destroy();
				return;
			}
			response.writeHead(502, { 'content-type': 'application/json' });
			response.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: `LM Studio does not answer: ${error.message}` } }));
		};
		const forward = () => {
			forwarded = http.request(new URL(request.url ?? '/', this._target), { method: request.method, headers }, answer => {
				if (answer.statusCode !== 500) {
					response.writeHead(answer.statusCode ?? 502, answer.headers);
					pipeline(answer, response, () => { /* Either side stopped: the other one is closed too. */ });
					return;
				}
				const chunks: Buffer[] = [];
				answer.on('data', chunk => chunks.push(chunk));
				answer.on('error', fail);
				answer.on('end', () => {
					const content = Buffer.concat(chunks);
					if (response.destroyed) {
						return;
					}
					if (isLoadingRefusal(answer.statusCode, content.toString('utf8')) && Date.now() - since < refusalLimit) {
						retry = setTimeout(forward, refusalDelay);
						return;
					}
					response.writeHead(500, answer.headers);
					response.end(content);
				});
			});
			forwarded.on('error', fail);
			forwarded.end(body);
		};
		// Interrupting the agent must also stop the model.
		response.on('close', () => {
			clearTimeout(retry);
			forwarded.destroy();
		});
		forward();
	}
}

function adaptBody(body: Buffer, efforts: ReadonlyMap<string, Effort | undefined>): Buffer {
	try {
		const content = JSON.parse(body.toString('utf8')) as { model?: string; messages?: readonly IMessage[]; tools?: readonly object[]; thinking?: object; output_config?: object; max_tokens?: number };
		if (!Array.isArray(content.messages)) {
			return body;
		}
		const { thinking, output_config, ...rest } = content;
		const effort = efforts.get(content.model ?? '');
		// Without tools, it is a small job behind the scenes, such as the digest of a page: nobody sees these thoughts, only the wait.
		const parameters = effort ? thinkingParameters(content.tools?.length ? effort : 'off', content.max_tokens ?? 0) : { thinking, output_config };
		return Buffer.from(JSON.stringify({ ...rest, ...parameters, messages: adaptMessages(content.messages) }));
	} catch {
		return body; // Not a session: LM Studio answers what it wants to it.
	}
}
