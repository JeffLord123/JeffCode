/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IContentBlock, IMessage } from './messages';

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
