/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'path';
import * as vscode from 'vscode';
import { fitMessages } from './contextWindow';
import { IHarness, ITurn, ITurnSink } from './harness';
import { languageName, languageReminder } from './language';
import { IContentBlock, IMessage } from './messages';
import { streamMessage } from './messageStream';
import { IPreparedTool, nativeTools, prepareTool } from './nativeTools';
import { needsApproval } from './policy';
import { IToolView } from './protocol';
import { toolLabel } from './toolLabels';

const maxSteps = 60;

/** What is kept of a conversation; the first version only kept the messages. */
interface ISession {
	readonly messages: IMessage[];
	/** Where each message of the user starts. */
	readonly turns: readonly { readonly id: string; readonly start: number }[];
}

function createSystem(folder: string | undefined, language: string | undefined): string {
	const date = new Date().toISOString().substring(0, 10);
	const languageRule = language ? `Always write to the user in ${languageName(language, 'en')}, even when the files are in another language. ${languageReminder(language)}` : 'Always write in the language of the last message of the user.';
	return folder
		? [
			`You are a coding agent in JeffCode, a code editor. You work in the project "${path.basename(folder)}", on ${process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux'}. Today is ${date}.`,
			'Use your tools to look at the project and to do what the user asks, rather than telling them how to do it. Look at the files before you answer about them. Only change what was asked.',
			'If the user refuses a tool, do not try it again: ask what they prefer.',
			'When you are done, say in a few words what you did.',
			languageRule,
		].join('\n')
		: `You are a helpful assistant in JeffCode, a code editor. You cannot see or change files here. Today is ${date}. ${languageRule}`;
}

/** The agent of JeffCode: the model, a few tools and nothing else. */
export class NativeHarness implements IHarness {

	private _messages: IMessage[];
	private _turns: ISession['turns'];

	constructor(saved: unknown) {
		const session: ISession | undefined = Array.isArray(saved) ? { messages: saved, turns: [] } : saved as ISession | undefined;
		this._messages = session?.messages ?? [];
		this._turns = session?.turns ?? [];
	}

	save(): ISession {
		return { messages: this._messages, turns: this._turns };
	}

	undo(ids: ReadonlySet<string>): void {
		const index = this._turns.findIndex(turn => ids.has(turn.id));
		if (index >= 0) {
			this._messages = this._messages.slice(0, this._turns[index].start);
			this._turns = this._turns.slice(0, index);
		}
	}

	dispose(): void { }

	async run(turn: ITurn, sink: ITurnSink, signal: AbortSignal): Promise<void> {
		const before = this._messages;
		const turnsBefore = this._turns;
		this._turns = [...turnsBefore, { id: turn.id, start: before.length }];
		this._messages = [...before, {
			role: 'user', content: [
				...turn.images.map((image): IContentBlock => ({ type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data } })),
				{ type: 'text', text: `${turn.text || 'Look at this picture.'}${turn.language ? `\n\n[${languageReminder(turn.language)}]` : ''}` },
			]
		}];
		let answered = false;
		try {
			for (let step = 0; step < maxSteps; step++) {
				const done = await this._step(turn, sink, signal);
				answered = true;
				if (done) {
					return;
				}
			}
			sink.notice(vscode.l10n.t("The agent stopped after {0} steps. Tell it to continue if it is on the right track.", maxSteps), false);
		} catch (error) {
			if (!answered) {
				this._messages = before; // The user sends the message again.
				this._turns = turnsBefore;
			}
			if (!signal.aborted) {
				throw error;
			}
		}
	}

	/** One message of the model, and the tools it asks for. Returns whether it is done. */
	private async _step(turn: ITurn, sink: ITurnSink, signal: AbortSignal): Promise<boolean> {
		const folder = turn.mode() === 'chat' ? undefined : turn.folder;
		const { contextLength } = turn.model;
		const maxTokens = Math.min(16_384, Math.floor(contextLength / 4));
		sink.activity('reading');
		const answer = await streamMessage({
			model: turn.model.id, system: createSystem(folder, turn.language), tools: folder ? nativeTools : [], maxTokens,
			messages: fitMessages(this._messages, contextLength - maxTokens - 1500),
		}, {
			text: text => {
				sink.activity('writing');
				sink.text(text);
			},
			thinking: text => {
				sink.activity('thinking');
				sink.thinking(text);
			},
			toolStart: () => sink.activity('writing'),
		}, signal);
		sink.usage(answer.inputTokens + answer.outputTokens, answer.duration > 200 ? answer.outputTokens / answer.duration * 1000 : undefined);

		const tools = answer.content.filter(block => block.type === 'tool_use');
		if (answer.content.length) {
			this._messages.push({ role: 'assistant', content: answer.content });
		}
		if (!tools.length) {
			if (answer.stopReason === 'max_tokens') {
				sink.notice(vscode.l10n.t("The answer was too long and was cut. Tell the agent to continue."), false);
			} else if (!answer.content.length) {
				sink.notice(vscode.l10n.t("The model did not answer anything. Try again, or choose another model."), false);
			}
			return true;
		}
		// Every tool gets a result, even once stopped: a session with a missing one is refused by the models.
		const results: IContentBlock[] = [];
		for (const [index, tool] of tools.entries()) {
			const { text, failed } = signal.aborted ? { text: 'The user stopped before this.', failed: true }
				: answer.invalid.has(tool.id!) ? { text: 'The parameters of the tool are not valid JSON.', failed: true }
					: await this._useTool(tool, turn, folder, sink, signal);
			// Small models go back to English after a few files in English, unless they are told again.
			const reminder = turn.language && index === tools.length - 1 ? `\n\n[${languageReminder(turn.language)}]` : '';
			results.push({ type: 'tool_result', tool_use_id: tool.id, content: text + reminder, ...(failed ? { is_error: true } : {}) });
		}
		this._messages.push({ role: 'user', content: results });
		return signal.aborted;
	}

	private async _useTool(tool: IContentBlock, turn: ITurn, folder: string | undefined, sink: ITurnSink, signal: AbortSignal): Promise<{ readonly text: string; readonly failed: boolean }> {
		const id = tool.id!;
		let view: IToolView = { id, action: 'other', label: toolLabel('other'), target: tool.name ?? '', status: 'running' };
		const show = (change: Partial<IToolView>) => sink.tool(view = { ...view, ...change });
		try {
			if (!folder) {
				throw new Error('Tools are turned off.');
			}
			const prepared: IPreparedTool = await prepareTool(tool.name ?? '', tool.input ?? {}, folder);
			show({ action: prepared.action, label: toolLabel(prepared.action), target: prepared.target, file: prepared.action === 'list' || prepared.action === 'search' ? undefined : prepared.file, diff: prepared.diff });
			if (await needsApproval(prepared.action, prepared.file, turn.mode(), folder)) {
				sink.activity('waiting');
				show({ status: 'asking' });
				if (!await sink.ask(view)) {
					show({ status: 'denied' });
					return { text: 'The user refused this.', failed: true };
				}
			}
			sink.activity('running');
			show({ status: 'running' });
			const changes = prepared.diff && prepared.file;
			if (changes) {
				await turn.beforeChange(changes);
			}
			const output = await prepared.run(signal);
			if (changes) {
				await turn.afterChange(changes);
			}
			show({ status: 'done', output: prepared.diff ? undefined : output });
			return { text: output, failed: false };
		} catch (error) {
			const text = error instanceof Error ? error.message : String(error);
			show({ status: 'failed', output: text });
			return { text, failed: true };
		}
	}
}
