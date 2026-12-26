/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IContentBlock, IMessage } from './messages';
import { ContextKind, IContextPart } from './protocol';

/** Characters per token, on the safe side for code. */
const charactersPerToken = 3;
/** What a picture takes, whatever its size: they are reduced before they are sent. */
const imageCharacters = 1500 * charactersPerToken;
/** The last messages are never shortened: the agent is working with them. */
const keptMessages = 6;
const removed = '[Removed to save room. Use the tool again if you need it.]';

function measureBlock(block: IContentBlock): number {
	if (block.type === 'image') {
		return imageCharacters;
	}
	const content = typeof block.content === 'string' ? block.content.length : (block.content ?? []).reduce((sum, part) => sum + measureBlock(part), 0);
	return (block.text?.length ?? 0) + content + (block.input ? JSON.stringify(block.input).length : 0);
}

function measure(message: IMessage): number {
	return typeof message.content === 'string' ? message.content.length : message.content.reduce((sum, block) => sum + measureBlock(block), 0);
}

/** What a session weighs before it is sent, in tokens. */
export function measureTokens(text: string): number {
	return Math.ceil(text.length / charactersPerToken);
}

/**
 * Tells what takes room in the context. The model only counts the whole, so the length of each part
 * gives its share of it.
 * @param used the tokens of the whole session when the model counted them.
 * @param reserved the room kept for the next answer.
 */
export function describeSession(parts: { readonly system: string; readonly tools: string; readonly summary: string; readonly messages: readonly IMessage[] }, contextLength: number, used: number | undefined, reserved: number): IContextPart[] {
	const lengths = new Map<ContextKind, number>([['system', parts.system.length], ['tools', parts.tools.length], ['summary', parts.summary.length], ['messages', 0], ['files', 0], ['pictures', 0]]);
	for (const { content } of parts.messages) {
		for (const block of typeof content === 'string' ? [{ type: 'text', text: content }] : content) {
			const kind = block.type === 'image' ? 'pictures' : block.type === 'tool_result' ? 'files' : 'messages';
			lengths.set(kind, lengths.get(kind)! + measureBlock(block));
		}
	}
	const total = [...lengths.values()].reduce((sum, length) => sum + length, 0);
	const tokens = Math.min(contextLength, used ?? total / charactersPerToken);
	const known = [...lengths].filter(([, length]) => length > 0).map(([kind, length]): IContextPart => ({ kind, tokens: Math.round(length / total * tokens) }));
	const kept = Math.min(reserved, contextLength - Math.round(tokens));
	return [...known, { kind: 'reserved', tokens: kept }, { kind: 'free', tokens: contextLength - Math.round(tokens) - kept }];
}

function isQuestion(message: IMessage): boolean {
	return message.role === 'user' && (typeof message.content === 'string' || !message.content.some(block => block.type === 'tool_result'));
}

/**
 * Makes a session fit in what the model can keep in mind: first without the old results of tools and
 * the old pictures, then without the oldest questions and their answers.
 */
export function fitMessages(messages: readonly IMessage[], maxTokens: number): IMessage[] {
	const room = maxTokens * charactersPerToken;
	const total = (list: readonly IMessage[]) => list.reduce((sum, message) => sum + measure(message), 0);
	let result = [...messages];
	for (let i = 0; i < result.length - keptMessages && total(result) > room; i++) {
		const { role, content } = result[i];
		if (typeof content !== 'string') {
			result[i] = {
				role, content: content.map(block => block.type === 'tool_result' ? { ...block, content: removed }
					: block.type === 'image' ? { type: 'text', text: '[A picture, removed to save room.]' } : block)
			};
		}
	}
	while (total(result) > room) {
		const next = result.findIndex((message, index) => index > 0 && isQuestion(message));
		if (next < 0) {
			break; // Only the current question is left.
		}
		result = result.slice(next);
	}
	return result;
}
