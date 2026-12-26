/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { randomBytes, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { AdapterServer } from './adapterServer';
import { ClaudeHarness } from './claudeHarness';
import { ConversationStore } from './conversationStore';
import { Dictation } from './dictation';
import { IHarness, ITurnSink } from './harness';
import { ILocalModel, listModels, lmStudioUrl, startServer } from './lmStudio';
import { ModelHolder } from './modelHolder';
import { ModelLeases } from './modelLeases';
import { NativeHarness } from './nativeHarness';
import { ActivityKind, ApprovalAnswer, HarnessId, IActivity, IImage, IPanelState, IUsage, MessageFromPanel, MessageToPanel, PermissionMode, TranscriptItem } from './protocol';
import { getStrings } from './strings';
import { SystemStats } from './systemStats';

export const viewId = 'jeffcode.localAgent.view';
const claudeCodeExtension = 'anthropic.claude-code';
const lastModelKey = 'lastModel';
const harnessKey = 'harness';
const modeKey = 'mode';
const imageTypes: { readonly [extension: string]: string | undefined } = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.avif': 'image/avif', '.bmp': 'image/bmp' };
const maxImageSize = 40_000_000;
/** Commands of the workbench, which can use the microphone; webviews cannot. */
const microphone = { start: '_jeffcode.microphone.start', stop: '_jeffcode.microphone.stop', cancel: '_jeffcode.microphone.cancel' };

function toMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** The Local Agent panel: one conversation at a time with a model of LM Studio. */
export class AgentPanel implements vscode.WebviewViewProvider, vscode.Disposable {

	private readonly _disposables: vscode.Disposable[] = [];
	private readonly _adapter = new AdapterServer(lmStudioUrl);
	private readonly _models: ModelHolder;
	private readonly _dictation: Dictation;
	private readonly _store: ConversationStore;
	private readonly _stats = new SystemStats(stats => this._post({ type: 'stats', stats }));
	private _view: vscode.WebviewView | undefined;

	private _installed: readonly ILocalModel[] | undefined;
	private _modelsError: string | undefined;
	private _listing: Promise<void> | undefined;
	private _model: string | undefined;
	private _harnessId: HarnessId;
	private _mode: PermissionMode;

	private _conversationId: string = randomUUID();
	private _items: TranscriptItem[] = [];
	private _session: unknown;
	private _harness: IHarness | undefined;
	private _turn: { readonly abort: AbortController; readonly done: Promise<void> } | undefined;
	private _activity: IActivity | undefined;
	private _usage: IUsage | undefined;
	private readonly _questions = new Map<string, (answer: ApprovalAnswer) => void>();
	private _isRecording = false;

	constructor(private readonly _context: vscode.ExtensionContext) {
		const storage = _context.globalStorageUri.fsPath;
		this._models = new ModelHolder(new ModelLeases(path.join(storage, 'leases')), () => this._postState());
		this._dictation = new Dictation(path.join(storage, 'dictation'));
		this._store = new ConversationStore(path.join((_context.storageUri ?? _context.globalStorageUri).fsPath, 'conversations'));
		this._model = _context.globalState.get<string>(lastModelKey);
		this._harnessId = _context.globalState.get<HarnessId>(harnessKey, 'jeffcode');
		this._mode = _context.workspaceState.get<PermissionMode>(modeKey, 'ask');
		this._disposables.push(
			this._adapter, this._stats, this._dictation,
			vscode.workspace.onDidChangeWorkspaceFolders(() => this._postState()),
		);
	}

	dispose(): void {
		this._harness?.dispose();
		vscode.Disposable.from(...this._disposables).dispose();
	}

	/** Stops the agent and frees the memory of its model. */
	async stopAll(): Promise<void> {
		await this._stop();
		await this._models.release();
	}

	async focus(): Promise<void> {
		await vscode.commands.executeCommand(`${viewId}.focus`);
		this._post({ type: 'focus' });
	}

	async startNew(): Promise<void> {
		await this._stop();
		this._reset();
		await this.focus();
	}

	resolveWebviewView(view: vscode.WebviewView): void {
		this._view = view;
		const media = vscode.Uri.joinPath(this._context.extensionUri, 'media');
		view.webview.options = { enableScripts: true, localResourceRoots: [media] };
		view.webview.html = this._createHtml(view.webview, media);
		const store = vscode.Disposable.from(
			view.webview.onDidReceiveMessage((message: MessageFromPanel) => this._handle(message).catch(error => this._notice(toMessage(error), true))),
			view.onDidChangeVisibility(() => {
				this._stats.setActive(view.visible);
				if (view.visible && !this._turn) {
					void this._listModels(false);
				}
			}),
		);
		view.onDidDispose(() => {
			store.dispose();
			this._view = undefined;
			this._stats.setActive(false);
		});
		this._stats.setActive(view.visible);
	}

	private _post(message: MessageToPanel): void {
		void this._view?.webview.postMessage(message);
	}

	private _postState(): void {
		const state: IPanelState = {
			models: this._installed?.map(model => ({
				key: model.key, name: model.name, size: model.size, seesImages: model.seesImages, usesTools: model.usesTools, loaded: model.loaded.length > 0,
				description: [model.parameters, model.quantization, vscode.l10n.t("{0} GB", (model.size / 1e9).toFixed(1))].filter(part => !!part).join(' · '),
			})),
			modelsError: this._modelsError,
			model: this._model,
			harness: this._harnessId,
			mode: this._mode,
			project: this._folder?.name,
			activity: this._activity,
			usage: this._usage,
			holdsModel: this._models.isHolding,
		};
		this._post({ type: 'state', state });
	}

	/** The project the agent works in: the one of the active file, or the first one. */
	private get _folder(): vscode.WorkspaceFolder | undefined {
		const folders = vscode.workspace.workspaceFolders?.filter(folder => folder.uri.scheme === 'file') ?? [];
		const active = vscode.window.activeTextEditor?.document.uri;
		const activeFolder = active && vscode.workspace.getWorkspaceFolder(active);
		return activeFolder && folders.includes(activeFolder) ? activeFolder : folders[0];
	}

	private async _handle(message: MessageFromPanel): Promise<void> {
		switch (message.type) {
			case 'ready':
				this._post({ type: 'transcript', items: this._items });
				this._postState();
				await this._listModels(false);
				break;
			case 'send':
				await this._send(message.text, message.images);
				break;
			case 'stop':
				await this._stop();
				break;
			case 'answer':
				this._questions.get(message.id)?.(message.answer);
				break;
			case 'new':
				await this._stop();
				this._reset();
				break;
			case 'model':
				if (!this._turn && message.key !== this._model) {
					this._model = message.key;
					this._usage = undefined;
					await this._context.globalState.update(lastModelKey, message.key);
					this._postState();
					await this._models.release();
				}
				break;
			case 'harness':
				if (!this._turn && message.harness !== this._harnessId) {
					this._harnessId = message.harness;
					await this._context.globalState.update(harnessKey, message.harness);
					// The sessions of the two are not made the same way.
					this._reset();
				}
				break;
			case 'mode':
				await this._setMode(message.mode);
				break;
			case 'refreshModels':
				await this._listModels(true);
				break;
			case 'freeMemory':
				if (!this._turn) {
					await this._models.release();
					await this._listModels(false);
				}
				break;
			case 'listHistory':
				this._post({ type: 'history', conversations: await this._store.list() });
				break;
			case 'openConversation':
				await this._openConversation(message.id);
				break;
			case 'deleteConversation':
				await this._store.delete(message.id);
				if (message.id === this._conversationId) {
					await this._stop();
					await this._store.delete(message.id);
					this._reset();
				}
				this._post({ type: 'history', conversations: await this._store.list() });
				break;
			case 'dictate':
				await this._dictate(message.action);
				break;
			case 'drop':
				await this._readDropped(message.uris);
				break;
			case 'openFile':
				await vscode.window.showTextDocument(vscode.Uri.file(message.path), { preview: true });
				break;
			case 'openLink':
				if (/^https?:/i.test(message.url)) {
					await vscode.env.openExternal(vscode.Uri.parse(message.url, true));
				}
				break;
		}
	}

	/** Files dragged from the explorer come as addresses, which the page cannot read. */
	private async _readDropped(uris: readonly string[]): Promise<void> {
		const images: IImage[] = [];
		const paths: string[] = [];
		for (const uri of uris.map(text => vscode.Uri.parse(text)).filter(uri => uri.scheme === 'file').slice(0, 20)) {
			const mediaType = imageTypes[path.extname(uri.fsPath).toLowerCase()];
			if (mediaType && (await fs.stat(uri.fsPath)).size <= maxImageSize) {
				images.push({ mediaType, data: (await fs.readFile(uri.fsPath)).toString('base64') });
			} else {
				paths.push(vscode.workspace.asRelativePath(uri, false));
			}
		}
		this._post({ type: 'dropped', images, paths });
	}

	private async _setMode(mode: PermissionMode): Promise<void> {
		this._mode = mode;
		this._postState();
		await this._context.workspaceState.update(modeKey, mode);
	}

	private _reset(): void {
		this._harness?.dispose();
		this._harness = undefined;
		this._session = undefined;
		this._conversationId = randomUUID();
		this._items = [];
		this._usage = undefined;
		this._post({ type: 'transcript', items: [] });
		this._postState();
	}

	private async _openConversation(id: string): Promise<void> {
		const conversation = await this._store.load(id);
		if (!conversation || id === this._conversationId) {
			return;
		}
		await this._stop();
		this._reset();
		this._conversationId = conversation.id;
		this._harnessId = conversation.harness;
		this._items = [...conversation.items];
		this._session = conversation.session;
		this._post({ type: 'transcript', items: this._items });
		this._postState();
	}

	/** @param start whether to start the server of LM Studio when it is not running. */
	private _listModels(start: boolean): Promise<void> {
		this._listing ??= this._readModels(start).finally(() => this._listing = undefined);
		return this._listing;
	}

	private async _readModels(start: boolean): Promise<void> {
		try {
			let models = await listModels();
			if (!models && start) {
				if (!await startServer()) {
					throw new Error(vscode.l10n.t("LM Studio was not found on this computer. Install it, open it once, then try again."));
				}
				models = await listModels();
			}
			this._installed = models;
			this._modelsError = !models ? vscode.l10n.t("LM Studio is not running.")
				: models.length ? undefined : vscode.l10n.t("No model is installed in LM Studio yet. Download one there, then try again.");
			if (models?.length && !models.some(model => model.key === this._model)) {
				this._model = (models.find(model => model.loaded.length) ?? models.find(model => model.usesTools) ?? models[0]).key;
			}
		} catch (error) {
			this._installed = undefined;
			this._modelsError = toMessage(error);
		}
		this._postState();
	}

	private async _stop(): Promise<void> {
		const turn = this._turn;
		if (turn) {
			turn.abort.abort();
			for (const answer of [...this._questions.values()]) {
				answer('deny');
			}
			await turn.done;
		}
	}

	private async _send(text: string, images: readonly IImage[]): Promise<void> {
		if (this._turn) {
			return;
		}
		const giveBack = () => this._post({ type: 'draft', text, images });
		const abort = new AbortController();
		let finish = () => { };
		this._turn = { abort, done: new Promise<void>(resolve => finish = resolve) };
		this._setActivity('reading');
		let started = false;
		try {
			if (!this._installed) {
				await this._listModels(true);
			}
			const model = this._installed?.find(candidate => candidate.key === this._model);
			if (!model) {
				throw new Error(this._modelsError ?? vscode.l10n.t("Choose a model first."));
			}
			if (images.length && !model.seesImages) {
				throw new Error(vscode.l10n.t("{0} cannot see pictures. Choose a model with the eye icon, or remove the picture.", model.name));
			}
			const harness = this._harness ??= await this._createHarness();
			const folder = this._folder?.uri.fsPath;
			this._show({ kind: 'user', id: randomUUID(), text, images });
			started = true;
			const ready = await this._models.acquire(model.key, () => this._setActivity('loading'), abort.signal);
			await harness.run({ text, images, model: ready, mode: () => this._mode, folder }, this._createSink(ready.contextLength), abort.signal);
		} catch (error) {
			if (!abort.signal.aborted) {
				this._notice(toMessage(error), true);
			}
			if (!started) {
				giveBack();
			}
		} finally {
			if (abort.signal.aborted && started) {
				this._notice(vscode.l10n.t("Stopped."), false);
			}
			this._turn = undefined;
			this._setActivity(undefined);
			this._models.startIdleTimer();
			if (started) {
				await this._save().catch(() => { /* The conversation goes on, it is only missing from the history. */ });
			}
			finish();
			void this._listModels(false);
		}
	}

	private async _createHarness(): Promise<IHarness> {
		if (this._harnessId === 'jeffcode') {
			return new NativeHarness(this._session);
		}
		const extension = vscode.extensions.getExtension(claudeCodeExtension);
		const file = extension && path.join(extension.extensionPath, 'resources', 'native-binary', process.platform === 'win32' ? 'claude.exe' : 'claude');
		if (!file || !await fs.stat(file).then(stat => stat.isFile(), () => false)) {
			void vscode.commands.executeCommand('workbench.extensions.search', `@id:${claudeCodeExtension}`);
			throw new Error(vscode.l10n.t("Install or update the Claude Code extension to use it here, or choose the JeffCode agent."));
		}
		const emptyFolder = path.join(this._context.globalStorageUri.fsPath, 'no-project');
		await fs.mkdir(emptyFolder, { recursive: true });
		return new ClaudeHarness({ file, url: await this._adapter.start(), token: this._adapter.token, emptyFolder }, this._session);
	}

	private async _save(): Promise<void> {
		const question = this._items.find(item => item.kind === 'user');
		const title = question?.kind === 'user' ? question.text.replace(/\s+/g, ' ').trim().substring(0, 80) : '';
		await this._store.save({
			id: this._conversationId, title: title || vscode.l10n.t("Picture"), date: Date.now(),
			harness: this._harnessId, items: this._items, session: this._harness?.save(),
		});
	}

	private _setActivity(kind: ActivityKind | undefined): void {
		if (this._activity?.kind !== kind) {
			this._activity = kind && { kind, since: Date.now() };
			this._postState();
		}
	}

	private _notice(text: string, error: boolean): void {
		this._show({ kind: 'notice', id: randomUUID(), text, error });
	}

	private _show(item: TranscriptItem): void {
		const index = this._items.findIndex(other => other.id === item.id);
		if (index < 0) {
			this._items.push(item);
		} else {
			this._items[index] = item;
		}
		this._post({ type: 'item', item });
	}

	private _append(kind: 'text' | 'thinking', text: string): void {
		const last = this._items.at(-1);
		if (last?.kind === kind) {
			this._items[this._items.length - 1] = { ...last, text: last.text + text };
			this._post({ type: 'append', id: last.id, text });
		} else if (text.trim()) {
			this._show({ kind, id: randomUUID(), text });
		}
	}

	private _createSink(contextLength: number): ITurnSink {
		return {
			text: text => this._append('text', text),
			thinking: text => this._append('thinking', text),
			tool: tool => this._show({ kind: 'tool', id: tool.id, tool }),
			ask: tool => new Promise<boolean>(resolve => {
				if (this._turn?.abort.signal.aborted) {
					resolve(false);
					return;
				}
				this._questions.set(tool.id, answer => {
					this._questions.delete(tool.id);
					if (answer === 'allowEdits') {
						void this._setMode('edits');
					}
					resolve(answer !== 'deny');
				});
			}),
			activity: kind => this._setActivity(kind),
			usage: (contextTokens, tokensPerSecond) => {
				this._usage = { contextTokens, contextLength, tokensPerSecond };
				this._postState();
			},
			notice: (text, error) => this._notice(text, error),
		};
	}

	private async _dictate(action: 'start' | 'stop' | 'cancel'): Promise<void> {
		if (action === 'start') {
			if (this._isRecording) {
				return;
			}
			this._post({ type: 'dictation', state: 'starting' });
			try {
				if (!await this._dictation.install()) {
					this._post({ type: 'dictation', state: 'idle' });
					return;
				}
				await vscode.commands.executeCommand(microphone.start);
				this._isRecording = true;
				this._dictation.warmUp();
				this._post({ type: 'dictation', state: 'recording' });
			} catch (error) {
				this._post({ type: 'dictation', state: 'idle' });
				void vscode.window.showErrorMessage(vscode.l10n.t("The microphone could not be used: {0}", toMessage(error)));
			}
			return;
		}
		if (!this._isRecording) {
			return;
		}
		this._isRecording = false;
		if (action === 'cancel') {
			this._post({ type: 'dictation', state: 'idle' });
			await vscode.commands.executeCommand(microphone.cancel);
			return;
		}
		this._post({ type: 'dictation', state: 'transcribing' });
		let text = '';
		try {
			const recording = await vscode.commands.executeCommand<string | undefined>(microphone.stop);
			text = recording ? await this._dictation.transcribe(Buffer.from(recording, 'base64')) : '';
			if (!text) {
				void vscode.window.showInformationMessage(vscode.l10n.t("No speech was heard. Check which microphone your system uses."));
			}
		} catch (error) {
			void vscode.window.showErrorMessage(vscode.l10n.t("The dictation failed: {0}", toMessage(error)));
		}
		this._post({ type: 'dictation', state: 'idle', text });
	}

	private _createHtml(webview: vscode.Webview, media: vscode.Uri): string {
		const nonce = randomBytes(16).toString('hex');
		const resource = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(media, name)).toString();
		const strings = JSON.stringify(getStrings()).replace(/</g, '\\u003c');
		return `<!DOCTYPE html>
<html>
<head>
	<meta charset="UTF-8">
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; font-src data: ${webview.cspSource}; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<link rel="stylesheet" href="${resource('codicon.css')}">
	<link rel="stylesheet" href="${resource('panel.css')}">
</head>
<body>
	<div id="app"></div>
	<script type="application/json" id="strings">${strings}</script>
	<script type="module" nonce="${nonce}" src="${resource('index.js')}"></script>
</body>
</html>`;
	}
}
