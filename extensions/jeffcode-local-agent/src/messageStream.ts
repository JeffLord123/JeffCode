/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as http from 'http';
import { lmStudioUrl } from './lmStudio';
import { askPatiently, isLoadingRefusal, LoadingRefusal } from './loadingRefusal';
import { adaptMessages, IContentBlock, IMessage } from './messages';
import { Effort, thinkingParameters } from './thinking';

export interface IToolDefinition {
	readonly name: string;
	readonly description: string;
	readonly input_schema: object;
}

export interface IMessageRequest {
	readonly model: string;
	readonly system: string;
	readonly messages: readonly IMessage[];
	readonly tools: readonly IToolDefinition[];
	readonly maxTokens: number;
	readonly effort?: Effort;
}

export interface IAnswer {
	/** Without what the model thought, which it does not need to read again. */
	readonly content: readonly IContentBlock[];
	/** Tools the model described with something that is not JSON, by id. */
	readonly invalid: ReadonlySet<string>;
	readonly stopReason: string | undefined;
	readonly inputTokens: number;
	readonly outputTokens: number;
	/** Time spent writing, in ms. */
	readonly duration: number;
}

export interface IAnswerListener {
	text(text: string): void;
	thinking(text: string): void;
	toolStart(): void;
}

/** The events of a streamed message; only what is used here is described. */
interface IStreamEvent {
	readonly type: string;
	readonly index?: number;
	readonly message?: { readonly usage?: { readonly input_tokens?: number } };
	readonly content_block?: { readonly type: string; readonly id?: string; readonly name?: string };
	readonly delta?: { readonly type?: string; readonly text?: string; readonly thinking?: string; readonly partial_json?: string; readonly stop_reason?: string };
	readonly usage?: { readonly input_tokens?: number; readonly output_tokens?: number };
	readonly error?: { readonly message?: string } | string;
}

function errorMessage(error: IStreamEvent['error']): string {
	return (typeof error === 'string' ? error : error?.message) ?? 'LM Studio stopped answering.';
}

/** Puts the events of a stream back together. */
export class AnswerBuilder {

	private readonly _blocks = new Map<number, { type: string; id?: string; name?: string; text: string }>();
	private _stopReason: string | undefined;
	private _inputTokens = 0;
	private _outputTokens = 0;
	private _firstWord: number | undefined;

	constructor(private readonly _listener: IAnswerListener) { }

	accept(event: IStreamEvent): void {
		switch (event.type) {
			case 'message_start':
				this._inputTokens = event.message?.usage?.input_tokens ?? 0;
				break;
			case 'content_block_start':
				this._firstWord ??= Date.now();
				this._blocks.set(event.index ?? 0, { type: event.content_block?.type ?? 'text', id: event.content_block?.id, name: event.content_block?.name, text: '' });
				if (event.content_block?.type === 'tool_use') {
					this._listener.toolStart();
				}
				break;
			case 'content_block_delta': {
				const block = this._blocks.get(event.index ?? 0);
				if (event.delta?.thinking) {
					this._listener.thinking(event.delta.thinking);
				} else if (block && event.delta?.text) {
					block.text += event.delta.text;
					this._listener.text(event.delta.text);
				} else if (block && event.delta?.partial_json) {
					block.text += event.delta.partial_json;
				}
				break;
			}
			case 'message_delta':
				this._stopReason = event.delta?.stop_reason ?? this._stopReason;
				this._inputTokens = event.usage?.input_tokens ?? this._inputTokens;
				this._outputTokens = event.usage?.output_tokens ?? this._outputTokens;
				break;
			case 'error':
				throw new Error(errorMessage(event.error));
		}
	}

	build(): IAnswer {
		const invalid = new Set<string>();
		const content = [...this._blocks.values()].flatMap((block): IContentBlock[] => {
			if (block.type === 'text') {
				return block.text.trim() ? [{ type: 'text', text: block.text }] : [];
			}
			if (block.type !== 'tool_use' || !block.id) {
				return [];
			}
			let input: object = {};
			try {
				const parsed: unknown = JSON.parse(block.text || '{}');
				if (typeof parsed !== 'object' || !parsed) {
					throw new Error();
				}
				input = parsed;
			} catch {
				invalid.add(block.id);
			}
			return [{ type: 'tool_use', id: block.id, name: block.name, input }];
		});
		return {
			content, invalid, stopReason: this._stopReason, inputTokens: this._inputTokens, outputTokens: this._outputTokens,
			duration: this._firstWord === undefined ? 0 : Date.now() - this._firstWord,
		};
	}
}

/** Asks a model of LM Studio for the next message of a session. */
export function streamMessage(request: IMessageRequest, listener: IAnswerListener, signal: AbortSignal): Promise<IAnswer> {
	return askPatiently(() => streamMessageOnce(request, listener, signal), signal);
}

function streamMessageOnce(request: IMessageRequest, listener: IAnswerListener, signal: AbortSignal): Promise<IAnswer> {
	return new Promise<IAnswer>((resolve, reject) => {
		const body = Buffer.from(JSON.stringify({
			model: request.model, system: request.system, max_tokens: request.maxTokens, stream: true,
			messages: adaptMessages(request.messages),
			...(request.tools.length ? { tools: request.tools } : {}),
			...thinkingParameters(request.effort, request.maxTokens),
		}));
		const builder = new AnswerBuilder(listener);
		// `http` rather than `fetch`, which gives up when a model thinks for minutes before its first word.
		const sent = http.request(new URL('/v1/messages', lmStudioUrl), {
			method: 'POST', signal, headers: { 'content-type': 'application/json', 'content-length': body.length },
		}, response => {
			response.setEncoding('utf8');
			let rest = '';
			response.on('data', (chunk: string) => {
				rest += chunk;
				if (response.statusCode !== 200) {
					return;
				}
				const lines = rest.split('\n');
				rest = lines.pop() ?? '';
				try {
					for (const line of lines) {
						if (line.startsWith('data:')) {
							builder.accept(JSON.parse(line.substring(5)) as IStreamEvent);
						}
					}
				} catch (error) {
					reject(error);
					sent.destroy();
				}
			});
			response.on('error', reject);
			response.on('end', () => {
				if (response.statusCode === 200) {
					resolve(builder.build());
					return;
				}
				let message = `HTTP ${response.statusCode}`;
				try {
					message = errorMessage((JSON.parse(rest) as IStreamEvent).error);
				} catch { /* Not an answer of LM Studio. */ }
				reject(isLoadingRefusal(response.statusCode, rest) ? new LoadingRefusal(message) : new Error(message));
			});
		});
		sent.on('error', reject);
		sent.end(body);
	});
}
