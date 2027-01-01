/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ChildProcess, spawn } from 'child_process';
import { randomUUID } from 'crypto';
import * as path from 'path';
import { createInterface } from 'readline';
import * as vscode from 'vscode';
import { chatOnlyNote, IHarness, IReadyModel, ITurn, ITurnSink, IWorkspace } from './harness';
import { languageName, languageReminder } from './language';
import { diffLines } from './lineDiff';
import { IContentBlock } from './messages';
import { isPossible, needsApproval } from './policy';
import { killTree } from './processes';
import { ContextKind, IContextPart, IToolView, ToolAction } from './protocol';
import { Effort } from './thinking';
import { toolLabel } from './toolLabels';

const maxOutputTokens = 8192;
/** Describing every tool of Claude Code would fill a good part of the context of a local model. */
const tools = ['Bash', 'Read', 'Edit', 'Write', 'Glob', 'Grep'];
const webTool = 'WebFetch';
const actions: { readonly [name: string]: ToolAction | undefined } = { Bash: 'command', Read: 'read', Edit: 'edit', Write: 'write', Glob: 'list', Grep: 'search', [webTool]: 'web' };
const contextKinds: { readonly [id: string]: ContextKind | undefined } = { system_prompt: 'system', system_tools: 'tools', messages: 'messages', autocompact_buffer: 'reserved', free_space: 'free' };
const describeTimeout = 10_000;
const maxShownOutput = 20_000;
const stopTimeout = 3000;

export interface IClaudeCode {
	/** The program of the Claude Code extension. */
	readonly file: string;
	/** Address and password of the server that adapts its requests, see `AdapterServer`. */
	readonly url: string;
	readonly token: string;
	/** Where it runs when no project is open. */
	readonly emptyFolder: string;
	/** Sets how hard a model thinks for its next requests. */
	setEffort(model: string, effort: Effort | undefined): void;
}

/** What Claude Code answers when it is asked how it fills its context. */
interface IContextUsage {
	readonly categories?: readonly { readonly id?: string; readonly name: string; readonly tokens: number; readonly kind?: string }[];
}

/** A line Claude Code writes; only what is used here is described. */
interface IClaudeMessage {
	readonly type: string;
	readonly subtype?: string;
	readonly session_id?: string;
	readonly uuid?: string;
	readonly event?: { readonly type: string; readonly content_block?: { readonly type: string }; readonly delta?: { readonly text?: string; readonly thinking?: string }; readonly usage?: { readonly input_tokens?: number; readonly output_tokens?: number; readonly cache_read_input_tokens?: number } };
	readonly message?: { readonly content?: string | readonly IContentBlock[] };
	readonly is_error?: boolean;
	readonly result?: string;
	readonly errors?: readonly string[];
	readonly request_id?: string;
	/** What it says when it starts to summarize the session. */
	readonly status?: string | null;
	readonly response?: { readonly request_id?: string; readonly response?: IContextUsage };
	readonly request?: { readonly subtype: string; readonly tool_name?: string; readonly input?: object; readonly tool_use_id?: string };
}

/** What is kept of a conversation; the first version only kept the id of the session. */
interface ISession {
	readonly id: string | undefined;
	/** The last message of Claude Code. */
	readonly last: string | undefined;
	/** The message to go on from, when those after it were undone. */
	readonly resumeAt: string | undefined;
	/** The last message of Claude Code before each message of the user. */
	readonly turns: readonly { readonly id: string; readonly before: string | undefined }[];
}

function describeTool(id: string, name: string, input: object, folder: string): IToolView {
	const values = new Map<string, unknown>(Object.entries(input));
	const text = (key: string) => {
		const value = values.get(key);
		return typeof value === 'string' ? value : '';
	};
	const action = actions[name] ?? 'other';
	const file = text('file_path') ? path.resolve(folder, text('file_path')) : undefined;
	const relative = file && path.relative(folder, file);
	return {
		id, action, file, status: 'running',
		label: action === 'other' ? name : toolLabel(action),
		target: relative ? relative.startsWith('..') ? file : relative : text('command') || text('pattern') || text('url'),
		diff: action === 'edit' ? diffLines(text('old_string'), text('new_string')) : action === 'write' ? diffLines('', text('content')) : undefined,
	};
}

function readResult(content: string | readonly IContentBlock[] | undefined): string {
	const text = typeof content === 'string' ? content : (content ?? []).map(block => block.text ?? '').join('\n');
	return text.length > maxShownOutput ? `${text.substring(0, maxShownOutput)}…` : text;
}

/** Runs Claude Code in the background, on a local model, and shows what it does in the panel. */
export class ClaudeHarness implements IHarness {

	private _session: ISession;
	private _process: ChildProcess | undefined;
	/** What the process was started with: another model or folder needs another one. */
	private _startedWith = '';
	private _listener: ((message: IClaudeMessage) => void) | undefined;
	/** What waits for an answer about the session. */
	private readonly _answers = new Map<string, (usage: IContextUsage | undefined) => void>();

	constructor(private readonly _claude: IClaudeCode, saved: unknown) {
		const id = typeof saved === 'string' ? saved : undefined;
		this._session = saved && !id ? saved as ISession : { id, last: undefined, resumeAt: undefined, turns: [] };
	}

	save(): ISession {
		return this._session;
	}

	undo(ids: ReadonlySet<string>): void {
		const { turns } = this._session;
		const index = turns.findIndex(turn => ids.has(turn.id));
		if (index >= 0) {
			this.dispose(); // Only a new process can go back.
			const last = turns[index].before;
			this._session = { id: last && this._session.id, last, resumeAt: last, turns: turns.slice(0, index) };
		}
	}

	dispose(): void {
		if (this._process) {
			killTree(this._process);
			this._process = undefined;
		}
	}

	async compact(workspace: IWorkspace, sink: ITurnSink, signal: AbortSignal): Promise<void> {
		if (!this._session.id) {
			throw new Error(vscode.l10n.t("There is nothing to summarize yet."));
		}
		const turn: ITurn = { ...workspace, id: '', text: '/compact', images: [], recap: () => '', beforeChange: async () => { }, afterChange: async () => { }, beforeCommand: async () => async () => { } };
		await this._run(turn, sink, signal, true);
	}

	async describeContext(): Promise<readonly IContextPart[] | undefined> {
		const child = this._process;
		if (!child) {
			return undefined;
		}
		const id = `context-${randomUUID()}`;
		const usage = await new Promise<IContextUsage | undefined>(resolve => {
			const timer = setTimeout(() => resolve(undefined), describeTimeout);
			this._answers.set(id, answer => {
				clearTimeout(timer);
				resolve(answer);
			});
			this._write(child, { type: 'control_request', request_id: id, request: { subtype: 'get_context_usage' } });
		});
		this._answers.delete(id);
		return usage?.categories?.map(({ id: category, name, tokens, kind }): IContextPart => {
			const known = contextKinds[category ?? ''] ?? (kind === 'free' ? 'free' : kind === 'buffer' ? 'reserved' : 'other');
			return { kind: known, label: known === 'other' ? name : undefined, tokens };
		});
	}

	async run(turn: ITurn, sink: ITurnSink, signal: AbortSignal): Promise<void> {
		const { resumeAt } = this._session;
		try {
			await this._run(turn, sink, signal);
		} catch (error) {
			if (!resumeAt || !(error instanceof Error) || !/No message found/i.test(error.message)) {
				throw error;
			}
			// It summarized the session since then, and cannot go back to before that: starts again with what was said.
			this.dispose();
			this._session = { id: undefined, last: undefined, resumeAt: undefined, turns: this._session.turns.filter(({ id }) => id !== turn.id) };
			await this._run({ ...turn, text: `<conversation_until_now>\n${turn.recap()}\n</conversation_until_now>\n\n${turn.text}` }, sink, signal);
		}
	}

	/** @param isCommand whether the text is a command of Claude Code, and not a message of the user. */
	private _run(turn: ITurn, sink: ITurnSink, signal: AbortSignal, isCommand = false): Promise<void> {
		const folder = turn.folder ?? this._claude.emptyFolder;
		const child = this._start(turn, folder);
		this._claude.setEffort(turn.model.id, turn.effort);
		if (!isCommand) {
			this._session = { ...this._session, turns: [...this._session.turns, { id: turn.id, before: this._session.last }] };
		}
		const shown = new Map<string, IToolView>();
		const show = (view: IToolView) => {
			shown.set(view.id, view);
			sink.tool(view);
		};
		// What to call once each tool that may change files stopped, by id.
		const changing = new Map<string, () => Promise<void>>();
		const changed: Promise<void>[] = [];
		const didChange = (id: string) => {
			const finishTool = changing.get(id);
			if (finishTool) {
				changing.delete(id);
				changed.push(finishTool().catch(() => { /* Undoing asks before it replaces this file. */ }));
			}
		};
		let firstWord: number | undefined;
		let inputTokens = 0;
		sink.activity(isCommand ? 'compacting' : 'reading');

		return new Promise<void>((resolve, reject) => {
			let stopTimer: NodeJS.Timeout | undefined;
			const finish = (error?: Error) => {
				clearTimeout(stopTimer);
				signal.removeEventListener('abort', stop);
				child.off('exit', onExit);
				this._listener = undefined;
				for (const view of shown.values()) {
					if (view.status === 'running' || view.status === 'asking') {
						sink.tool({ ...view, status: 'failed' });
					}
				}
				// Those that were stopped may have changed files too, and the user can undo right after.
				for (const id of [...changing.keys()]) {
					didChange(id);
				}
				void Promise.all(changed).then(() => {
					if (error && !signal.aborted) {
						reject(error);
					} else {
						resolve();
					}
				});
			};
			const onExit = () => finish(new Error(vscode.l10n.t("Claude Code stopped unexpectedly.")));
			const stop = () => {
				this._write(child, { type: 'control_request', request_id: `stop-${Date.now()}`, request: { subtype: 'interrupt' } });
				stopTimer = setTimeout(() => {
					this.dispose();
					finish();
				}, stopTimeout);
			};
			child.once('exit', onExit);
			signal.addEventListener('abort', stop);

			this._listener = message => {
				if (message.type === 'assistant' || message.type === 'result' && !message.is_error) {
					// Before that, there is nothing to come back to.
					this._session = {
						...this._session, id: message.session_id || this._session.id, resumeAt: undefined,
						last: message.type === 'assistant' && message.uuid || this._session.last,
					};
				}
				switch (message.type) {
					case 'system':
						if (message.subtype === 'status' && message.status === 'compacting') {
							sink.activity('compacting');
						} else if (message.subtype === 'compact_boundary' && !isCommand) {
							sink.notice(vscode.l10n.t("The start of the conversation was summarized, to make room."), false);
						}
						break;
					case 'stream_event': {
						if (isCommand) {
							break; // The summary is for the model.
						}
						const event = message.event;
						if (event?.type === 'message_start') {
							firstWord = undefined;
							sink.activity('reading');
						} else if (event?.type === 'content_block_start') {
							firstWord ??= Date.now();
						} else if (event?.delta?.thinking) {
							sink.activity('thinking');
							sink.thinking(event.delta.thinking);
						} else if (event?.delta?.text) {
							sink.activity('writing');
							sink.text(event.delta.text);
						} else if (event?.type === 'message_delta' && event.usage) {
							inputTokens = (event.usage.input_tokens ?? 0) + (event.usage.cache_read_input_tokens ?? 0);
							const output = event.usage.output_tokens ?? 0;
							const duration = firstWord === undefined ? 0 : Date.now() - firstWord;
							sink.usage(inputTokens + output, duration > 200 ? output / duration * 1000 : undefined);
						}
						break;
					}
					case 'assistant':
						// Its text was already shown while it was written.
						for (const block of typeof message.message?.content === 'string' ? [] : message.message?.content ?? []) {
							if (block.type === 'tool_use' && block.id && !shown.has(block.id)) {
								sink.activity('running');
								show(describeTool(block.id, block.name ?? '', block.input ?? {}, folder));
							}
						}
						break;
					case 'user':
						for (const block of typeof message.message?.content === 'string' ? [] : message.message?.content ?? []) {
							const view = block.type === 'tool_result' && block.tool_use_id ? shown.get(block.tool_use_id) : undefined;
							if (view && view.status !== 'denied') {
								show({ ...view, status: block.is_error ? 'failed' : 'done', output: view.diff && !block.is_error ? undefined : readResult(block.content) });
								didChange(view.id);
							}
						}
						break;
					case 'control_request':
						void this._answer(child, message, turn, folder, sink, shown, show, changing, signal);
						break;
					case 'result':
						finish(message.is_error ? new Error(message.result || message.errors?.join('\n') || vscode.l10n.t("Claude Code could not answer.")) : undefined);
						break;
				}
			};

			// Claude Code tells the model a few things about the project by itself, from which it would guess the rest.
			const note = turn.folder && turn.mode() === 'chat' ? `\n\n[${chatOnlyNote()}]` : '';
			this._write(child, {
				type: 'user', session_id: '', parent_tool_use_id: null, message: {
					role: 'user', content: [
						...turn.images.map(image => ({ type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data } })),
						{ type: 'text', text: isCommand ? turn.text : `${turn.text || 'Look at this picture.'}${note}${turn.language ? `\n\n[${languageReminder(turn.language)}]` : ''}` },
					]
				}
			});
		});
	}

	/** Claude Code asks whether it can use a tool. */
	private async _answer(child: ChildProcess, message: IClaudeMessage, turn: ITurn, folder: string, sink: ITurnSink, shown: ReadonlyMap<string, IToolView>, show: (view: IToolView) => void, changing: Map<string, () => Promise<void>>, signal: AbortSignal): Promise<void> {
		const { request, request_id } = message;
		const reply = (response: object) => this._write(child, { type: 'control_response', response: { subtype: 'success', request_id, response } });
		if (request?.subtype !== 'can_use_tool') {
			this._write(child, { type: 'control_response', response: { subtype: 'error', request_id, error: 'Not supported.' } });
			return;
		}
		const id = request.tool_use_id ?? request_id ?? '';
		const view = shown.get(id) ?? describeTool(id, request.tool_name ?? '', request.input ?? {}, folder);
		let allowed = false;
		try {
			if (view.action === 'web' ? !turn.internet() : view.action !== 'other' && !isPossible(view.action, turn.mode())) {
				throw new Error(); // It was turned off since Claude Code started.
			}
			// Whatever Claude Code asks for goes to the user, except the changes they already agreed to.
			const isChange = view.action === 'edit' || view.action === 'write';
			if (isChange && !await needsApproval(view.action, view.file, turn.mode(), folder)) {
				allowed = true;
			} else {
				sink.activity('waiting');
				show({ ...view, status: 'asking' });
				allowed = await sink.ask(view);
			}
			const { file } = view;
			if (allowed && isChange && file && !signal.aborted) {
				await turn.beforeChange(file);
				changing.set(view.id, () => turn.afterChange(file));
			} else if (allowed && view.action === 'command' && !signal.aborted) {
				changing.set(view.id, await turn.beforeCommand());
			}
		} catch {
			allowed = false; // Without an answer, or a way back, the tool is not used.
		}
		if (signal.aborted) {
			allowed = false;
		} else if (allowed) {
			sink.activity('running');
		}
		show({ ...view, status: allowed ? 'running' : 'denied' });
		reply(allowed ? { behavior: 'allow', updatedInput: request.input ?? {} } : { behavior: 'deny', message: 'The user refused this. Ask what they prefer.' });
	}

	private _write(child: ChildProcess, message: object): void {
		if (child.stdin?.writable) {
			child.stdin.write(`${JSON.stringify(message)}\n`);
		}
	}

	private _start(turn: ITurn, folder: string): ChildProcess {
		const mode = turn.mode();
		const allowedTools = [...(turn.folder ? tools.filter(name => isPossible(actions[name] ?? 'other', mode)) : []), ...(turn.internet() ? [webTool] : [])].join(',');
		const instructions = [
			...(turn.language ? [`Always write to the user in ${languageName(turn.language, 'en')}, even when the files are in another language.`] : []),
			...(turn.folder && mode === 'read' ? ['The user only lets you read the project: you cannot change files nor run commands now. Look at the files before you answer about them, and never guess what they hold.'] : []),
		].join('\n');
		const startedWith = JSON.stringify([turn.model.id, turn.model.contextLength, folder, allowedTools]);
		if (this._process && this._process.exitCode === null && this._startedWith === startedWith) {
			return this._process;
		}
		this.dispose();
		// Its context is small, so MCP servers and the plugins of the user are left out.
		const child = spawn(this._claude.file, [
			'--print', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json', '--include-partial-messages',
			'--permission-prompt-tool', 'stdio', '--permission-mode', 'default', '--model', turn.model.id,
			'--strict-mcp-config', '--setting-sources', 'project,local', '--tools', allowedTools,
			// Whatever the project allows, changes are asked for: it is when they are kept to be undone.
			// Pages are read from here: their address is not sent to Anthropic to be checked first.
			'--settings', JSON.stringify({ permissions: { ask: ['Edit', 'Write', webTool] }, skipWebFetchPreflight: true }),
			...(instructions ? ['--append-system-prompt', instructions] : []),
			...(this._session.id ? ['--resume', this._session.id] : []),
			...(this._session.id && this._session.resumeAt ? ['--resume-session-at', this._session.resumeAt] : []),
		], { cwd: folder, env: createEnvironment(turn.model, this._claude), windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'ignore'] });
		child.on('error', () => child.emit('exit', 1, null));
		child.on('exit', () => {
			if (this._process === child) {
				this._process = undefined;
			}
		});
		child.stdin.on('error', () => { /* It stopped: `exit` tells it. */ });
		createInterface({ input: child.stdout }).on('line', line => {
			if (this._process !== child || !line.startsWith('{')) {
				return;
			}
			let message: IClaudeMessage;
			try {
				message = JSON.parse(line) as IClaudeMessage;
			} catch {
				return;
			}
			if (message.type === 'control_response') {
				this._answers.get(message.response?.request_id ?? '')?.(message.response?.response);
				return;
			}
			this._listener?.(message);
		});
		this._process = child;
		this._startedWith = startedWith;
		return child;
	}
}

/** Makes Claude Code use the local model for everything it does, never one of its own. */
function createEnvironment(model: IReadyModel, claude: IClaudeCode): NodeJS.ProcessEnv {
	const environment: NodeJS.ProcessEnv = { ...process.env };
	for (const name of Object.keys(environment)) {
		if (/^(ANTHROPIC_|CLAUDECODE$|CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|SESSION|USE_|OAUTH))/i.test(name)) {
			delete environment[name]; // Those of the session that started JeffCode, if any.
		}
	}
	return {
		...environment,
		ANTHROPIC_BASE_URL: claude.url,
		ANTHROPIC_AUTH_TOKEN: claude.token,
		ANTHROPIC_DEFAULT_OPUS_MODEL: model.id,
		ANTHROPIC_DEFAULT_SONNET_MODEL: model.id,
		ANTHROPIC_DEFAULT_HAIKU_MODEL: model.id,
		ANTHROPIC_DEFAULT_FABLE_MODEL: model.id,
		ANTHROPIC_SMALL_FAST_MODEL: model.id,
		CLAUDE_CODE_SUBAGENT_MODEL: model.id,
		// Claude Code does not know the model: without its real size, a session would grow past it
		// instead of being summarized in time.
		CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(model.contextLength),
		CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(maxOutputTokens),
		// Changes with every request, which would make the model read the whole session again each time.
		CLAUDE_CODE_ATTRIBUTION_HEADER: '0',
		CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
		// LM Studio does not know the formats Claude Code is trying out.
		CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1',
		CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: '1',
	};
}
