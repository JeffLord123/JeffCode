/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** A part of a message of the Claude API; only what is needed here is described. */
export interface IContentBlock {
	readonly type: string;
	readonly text?: string;
	/** Of a `tool_result` block. */
	readonly content?: string | readonly IContentBlock[];
	/** Of a `tool_use` block. */
	readonly id?: string;
	readonly name?: string;
	readonly input?: object;
	/** Of a `tool_result` block. */
	readonly tool_use_id?: string;
	readonly is_error?: boolean;
	/** Of an `image` block. */
	readonly source?: { readonly type: 'base64'; readonly media_type: string; readonly data: string };
}

export interface IMessage {
	readonly role: string;
	readonly content: string | readonly IContentBlock[];
}

const reminderStart = '<system-reminder>';

function toBlocks(content: string | readonly IContentBlock[] | undefined): readonly IContentBlock[] {
	return typeof content === 'string' ? [{ type: 'text', text: content }] : content ?? [];
}

function isReminder(block: IContentBlock): boolean {
	return block.type === 'text' && !!block.text?.trimStart().startsWith(reminderStart);
}

/** A system message in the middle of a session, as the reminder Claude Code otherwise sends. */
function toReminder(block: IContentBlock): IContentBlock {
	return block.type !== 'text' || isReminder(block) ? block : { type: 'text', text: `${reminderStart}\n${block.text}\n</system-reminder>` };
}

/**
 * Rewrites a session so that the chat template of any local model accepts it. Claude Code sends
 * system messages in the middle of a session and several messages of the same role in a row; the
 * templates of many models, such as Qwen and Mistral, refuse the whole request for that. Those of
 * Mistral also refuse a message of the user right after the result of a tool.
 */
export function adaptMessages(messages: readonly IMessage[]): IMessage[] {
	const merged: { role: string; content: IContentBlock[] }[] = [];
	for (const message of messages) {
		const system = message.role === 'system';
		const role = system ? 'user' : message.role;
		const blocks = system ? toBlocks(message.content).map(toReminder) : toBlocks(message.content);
		const previous = merged.at(-1);
		if (previous?.role === role) {
			previous.content.push(...blocks);
		} else {
			merged.push({ role, content: [...blocks] });
		}
	}
	return merged.flatMap(message => message.role === 'user' ? splitToolResults(message.content) : [message]);
}

/** Leaves the results of tools alone in their message: reminders join the last result, and the rest follows a short answer. */
function splitToolResults(blocks: readonly IContentBlock[]): IMessage[] {
	const results = blocks.filter(block => block.type === 'tool_result');
	const last = results.pop();
	if (!last) {
		return [{ role: 'user', content: blocks }];
	}
	const others = blocks.filter(block => block.type !== 'tool_result');
	const reminders = others.filter(isReminder);
	const rest = others.filter(block => !isReminder(block));
	const messages: IMessage[] = [{
		role: 'user',
		content: [...results, reminders.length ? { ...last, content: [...toBlocks(last.content), ...reminders] } : last],
	}];
	if (rest.length) {
		messages.push({ role: 'assistant', content: [{ type: 'text', text: 'OK.' }] }, { role: 'user', content: rest });
	}
	return messages;
}
