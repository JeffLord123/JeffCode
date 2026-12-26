/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { randomBytes, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { AdapterServer } from './adapterServer';
import { checkMentions, convertDropped, createPrompt, openMention, ProjectFiles, readDropped } from './attachments';
import { ClaudeHarness } from './claudeHarness';
import { ConversationStore } from './conversationStore';
import { Dictation } from './dictation';
import { FileHistory } from './fileHistory';
import { IHarness, ITurnSink, IWorkspace } from './harness';
import { autoLanguage, detectLanguage, languageCodes, languageName, readSystemLanguage } from './language';
import { ILocalModel, listModels, lmStudioUrl, startServer } from './lmStudio';
import { findMentions, rankFiles } from './mentions';
import { ModelHolder } from './modelHolder';
import { ModelLeases } from './modelLeases';
import { NativeHarness } from './nativeHarness';
import { ActivityKind, ApprovalAnswer, CountersView, HarnessId, IActivity, IDraft, IImage, IModelSettingsView, IPanelState, ISettingsChange, IUsage, IUserItem, MessageFromPanel, MessageToPanel, ModelOrder, PermissionMode, TranscriptItem } from './protocol';
import { getStrings } from './strings';
import { IAgentLoad, readVram, SystemStats } from './systemStats';
import { MemoryNeeds, guessNeed } from './memoryNeeds';
import { ModelSettings } from './modelSettings';
import { createTitle } from './titles';

export const viewId = 'jeffcode.localAgent.view';
const claudeCodeExtension = 'anthropic.claude-code';
const lastModelKey = 'lastModel';
const harnessKey = 'harness';
const modeKey = 'mode';
const modelOrderKey = 'modelOrder';
const countersKey = 'counters';
/** The language each model last answered in, for those that do not follow the one they are told. */
const otherLanguagesKey = 'otherLanguages';
const maxFoundFiles = 30;
const maxRecap = 20_000;
/** The speed is shown again after this many ms while the model writes. */
const speedInterval = 500;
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
	private readonly _stats = new SystemStats(() => this._agentLoad, stats => this._post({ type: 'stats', stats }));
	private readonly _settings: ModelSettings;
	private readonly _needs: MemoryNeeds;
	private _view: vscode.WebviewView | undefined;

	private _installed: readonly ILocalModel[] | undefined;
	private _modelsError: string | undefined;
	private _listing: Promise<void> | undefined;
	private _model: string | undefined;
	private _harnessId: HarnessId;
	private _mode: PermissionMode;

	private _systemLanguage = 'en';
	private readonly _projectFiles = new ProjectFiles();

	private _conversationId: string = randomUUID();
	private _title: string | undefined;
	private _fileHistory: FileHistory;
	private _naming: AbortController | undefined;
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
		this._models = new ModelHolder(new ModelLeases(path.join(storage, 'leases')), readVram, () => this._postState());
		this._settings = new ModelSettings(_context.globalState);
		this._needs = new MemoryNeeds(_context.globalState, () => this._postState());
		this._dictation = new Dictation(path.join(storage, 'dictation'));
		this._store = new ConversationStore(path.join((_context.storageUri ?? _context.globalStorageUri).fsPath, 'conversations'));
		this._fileHistory = new FileHistory(this._store.historyDirectory(this._conversationId));
		void readSystemLanguage().then(language => {
			this._systemLanguage = language;
			this._postState();
		});
		void fs.rm(this._picturesDirectory, { recursive: true, force: true });
		this._model = _context.globalState.get<string>(lastModelKey);
		this._harnessId = _context.globalState.get<HarnessId>(harnessKey, 'jeffcode');
		this._mode = _context.workspaceState.get<PermissionMode>(modeKey, 'ask');
		this._disposables.push(
			this._adapter, this._stats, this._dictation, this._needs,
			vscode.workspace.onDidChangeWorkspaceFolders(() => this._postState()),
			vscode.workspace.onDidChangeConfiguration(event => event.affectsConfiguration('jeffcode.localAgent') && this._postState()),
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
		const toView = (code: string) => ({ code, name: code === autoLanguage ? '' : languageName(code, vscode.env.language) });
		const otherLanguage = this._model && this._context.globalState.get<Record<string, string>>(otherLanguagesKey)?.[this._model];
		const settings = this._modelSettings;
		if (this._model && settings) {
			this._needs.ask([{ model: this._model, ...settings }]);
		}
		const state: IPanelState = {
			title: this._shownTitle,
			modelOrder: this._context.globalState.get<ModelOrder>(modelOrderKey, 'size'),
			language: toView(this._language),
			languages: [...new Set([this._systemLanguage, ...languageCodes])].map(toView),
			otherLanguage: otherLanguage && otherLanguage !== this._language ? languageName(otherLanguage, vscode.env.language) : undefined,
			models: this._installed?.map(model => ({
				key: model.key, name: model.name, size: model.size, seesImages: model.seesImages, usesTools: model.usesTools, loaded: model.loaded.length > 0,
				need: this._needs.get({ model: model.key, ...this._settings.get(model, this._harnessId) }) ?? guessNeed(model.size),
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
			settings, internet: this._internet,
			counters: this._context.globalState.get<CountersView>(countersKey, 'graphs'),
			freeAfter: this._configuration.get<number>('freeMemoryAfter', 15),
			dictationLanguage: this._configuration.get<string>('dictationLanguage', ''),
		};
		this._post({ type: 'state', state });
	}

	private get _modelSettings(): IModelSettingsView | undefined {
		const model = this._installed?.find(candidate => candidate.key === this._model);
		return model && this._settings.get(model, this._harnessId);
	}

	/** Whether the user lets the agent look on the web; a project cannot turn it on. */
	private get _internet(): boolean {
		return this._configuration.get<boolean>('internet', false);
	}

	/** Whether the agent can look at the project by itself. */
	private get _canRead(): boolean {
		return this._mode !== 'chat';
	}

	private get _agentLoad(): IAgentLoad {
		const { held } = this._models;
		const vram = held && (held.vram || this._installed?.filter(model => model.key === held.key).map(model => this._needs.get({ model: model.key, ...this._settings.get(model, this._harnessId) })?.gpu ?? 0)[0]);
		const kind = this._activity?.kind;
		const isWorking = this._adapter.isBusy || !!this._naming || kind === 'reading' || kind === 'thinking' || kind === 'writing' || kind === 'compacting';
		return { vram: vram ?? 0, holdsModel: !!held, isWorking };
	}

	private async _configure(change: ISettingsChange): Promise<void> {
		const { contextLength, gpu, effort, internet, counters, freeAfter, dictationLanguage } = change;
		const update = (key: string, value: boolean | number | string) => this._configuration.update(key, value, vscode.ConfigurationTarget.Global);
		if (this._model) {
			// The model is loaded again with them for the next message.
			await this._settings.change(this._model, {
				...(contextLength === undefined ? {} : { contextLength }), ...(effort === undefined ? {} : { effort }),
				...(gpu === undefined ? {} : { gpu: gpu === 'auto' ? undefined : gpu }),
			});
		}
		if (internet !== undefined) {
			await update('internet', internet);
		}
		if (freeAfter !== undefined) {
			await update('freeMemoryAfter', freeAfter);
		}
		if (dictationLanguage !== undefined) {
			await update('dictationLanguage', dictationLanguage);
		}
		if (counters) {
			await this._context.globalState.update(countersKey, counters);
		}
		this._postState();
	}

	private _createWorkspace(model: IWorkspace['model'], language: string | undefined): IWorkspace {
		return { model, language, folder: this._folder?.uri.fsPath, mode: () => this._mode, internet: () => this._internet, effort: this._modelSettings?.effort };
	}

	private async _postContext(): Promise<void> {
		const contextLength = this._usage?.contextLength ?? this._modelSettings?.contextLength ?? 0;
		this._post({ type: 'context', context: { contextLength, parts: await this._harness?.describeContext(contextLength) ?? [], canCompact: !this._turn && this._items.some(item => item.kind === 'text') } });
	}

	private async _compact(): Promise<void> {
		const { _model: model, _modelSettings: settings } = this;
		if (this._turn || !model || !settings || !this._items.length) {
			return;
		}
		const abort = new AbortController();
		let finish = () => { };
		this._turn = { abort, done: new Promise<void>(resolve => finish = resolve) };
		this._naming?.abort();
		this._setActivity('compacting');
		try {
			const harness = this._harness ??= await this._createHarness();
			const ready = await this._models.acquire(model, settings, () => this._setActivity('loading'), abort.signal);
			await harness.compact(this._createWorkspace(ready, this._language === autoLanguage ? undefined : this._language), this._createSink(ready.contextLength), abort.signal);
			if (!abort.signal.aborted) {
				const before = this._usage?.contextTokens;
				const parts = await harness.describeContext(ready.contextLength);
				const contextTokens = parts?.filter(({ kind }) => kind !== 'free' && kind !== 'reserved').reduce((sum, { tokens }) => sum + tokens, 0);
				this._usage = contextTokens === undefined ? undefined : { contextTokens, contextLength: ready.contextLength, tokensPerSecond: this._usage?.tokensPerSecond };
				const count = (tokens: number) => tokens.toLocaleString(vscode.env.language);
				this._notice(before && contextTokens !== undefined && contextTokens < before
					? vscode.l10n.t("The conversation was summarized for the model: {0} tokens instead of {1}. You still see all of it here.", count(contextTokens), count(before))
					: vscode.l10n.t("The conversation was summarized for the model. You still see all of it here."), false);
			}
		} catch (error) {
			if (!abort.signal.aborted) {
				this._notice(toMessage(error), true);
			}
		} finally {
			this._turn = undefined;
			this._setActivity(undefined);
			this._models.startIdleTimer();
			await this._save().catch(() => { /* The conversation goes on, it is only missing from the history. */ });
			finish();
			await this._postContext();
		}
	}

	/** The language of the answers: the one that was chosen, or the one of the system. */
	private get _language(): string {
		return this._configuration.get<string>('language') || this._systemLanguage;
	}

	private get _configuration(): vscode.WorkspaceConfiguration {
		return vscode.workspace.getConfiguration('jeffcode.localAgent');
	}

	/** Pictures opened in the editor, which needs a file. Emptied at each start. */
	private get _picturesDirectory(): string {
		return path.join((this._context.storageUri ?? this._context.globalStorageUri).fsPath, 'pictures');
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
				await this._send(message.draft);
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
				this._post({ type: 'dropped', ...await readDropped(message.uris, this._folder?.uri.fsPath) });
				break;
			case 'convert': {
				const image = await convertDropped(message.file.name, message.file.data);
				this._post({ type: 'dropped', images: image ? [image] : [], files: [], paths: [], refused: image ? [] : [message.file.name] });
				break;
			}
			case 'findFiles': {
				const folder = this._folder?.uri.fsPath;
				const files = folder ? await this._projectFiles.list(folder) : [];
				this._post({ type: 'files', query: message.query, paths: rankFiles(files, message.query, maxFoundFiles, this._canRead) });
				break;
			}
			case 'checkMentions':
				this._post({ type: 'mentions', asked: message.paths, found: await checkMentions(message.paths, this._folder?.uri.fsPath, this._canRead) });
				break;
			case 'attachFile': {
				const folder = this._folder;
				this._post({ type: 'dropped', ...await readDropped(folder ? [vscode.Uri.joinPath(folder.uri, message.path).toString()] : [], folder?.uri.fsPath) });
				break;
			}
			case 'openMention':
				if (this._folder) {
					await openMention(this._folder.uri.fsPath, message.path);
				}
				break;
			case 'undo':
				await this._undo(message.id, message.files);
				break;
			case 'configure':
				await this._configure(message.change);
				break;
			case 'measureModels':
				this._needs.ask(this._installed?.map(model => ({ model: model.key, ...this._settings.get(model, this._harnessId) })) ?? []);
				break;
			case 'readContext':
				await this._postContext();
				break;
			case 'compact':
				await this._compact();
				break;
			case 'modelOrder':
				await this._context.globalState.update(modelOrderKey, message.order);
				this._postState();
				break;
			case 'language':
				await this._configuration.update('language', message.code, vscode.ConfigurationTarget.Global);
				break;
			case 'openImage':
				await this._openImage(message.image);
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

	private async _openImage(image: IImage): Promise<void> {
		const name = path.basename(image.name ?? '').replace(/\.[^.]*$|[<>:"|?*]/g, '') || vscode.l10n.t("Picture");
		const directory = path.join(this._picturesDirectory, randomUUID());
		const file = path.join(directory, `${name}.${image.mediaType === 'image/jpeg' ? 'jpg' : 'png'}`);
		await fs.mkdir(directory, { recursive: true });
		await fs.writeFile(file, Buffer.from(image.data, 'base64'));
		await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(file));
	}

	/** Goes back to before a message of the user, and gives it back to be changed. */
	private async _undo(id: string, files: boolean): Promise<void> {
		await this._stop();
		const index = this._items.findIndex(item => item.id === id);
		const message = this._items[index];
		if (message?.kind !== 'user') {
			return;
		}
		const turns = new Set(this._items.slice(index).filter(item => item.kind === 'user').map(item => item.id));
		if (files && !await this._restoreFiles(turns)) {
			return;
		}
		const previous = this._items.slice(0, index).findLast(item => item.kind === 'user');
		await this._fileHistory.merge(turns, previous?.id);
		const harness = this._harness ??= await this._createHarness();
		harness.undo(turns);
		this._naming?.abort();
		this._items = this._items.slice(0, index);
		this._usage = undefined;
		this._post({ type: 'transcript', items: this._items });
		this._postState();
		this._post({ type: 'draft', draft: { text: message.text, images: message.images, documents: message.documents ?? [] } });
		if (this._items.length) {
			await this._save();
		} else {
			await this._store.delete(this._conversationId);
			this._reset();
		}
	}

	/** Returns whether the files are as they were before these messages. */
	private async _restoreFiles(turns: ReadonlySet<string>): Promise<boolean> {
		const plan = await this._fileHistory.plan(turns);
		const names = (list: readonly string[]) => list.map(file => vscode.workspace.asRelativePath(file, false)).join('\n');
		const touched = new Set(plan.files.map(({ file }) => vscode.Uri.file(file).toString()));
		const unsaved = vscode.workspace.textDocuments.filter(document => document.isDirty && touched.has(document.uri.toString()));
		if (unsaved.length) {
			void vscode.window.showWarningMessage(vscode.l10n.t("Save or close these files first, they have changes that are not saved:"), { modal: true, detail: names(unsaved.map(document => document.uri.fsPath)) });
			return false;
		}
		if (plan.changedSince.length) {
			const confirm = vscode.l10n.t("Undo Anyway");
			const choice = await vscode.window.showWarningMessage(vscode.l10n.t("These files also changed after the agent. Those changes will be lost:"), { modal: true, detail: names(plan.changedSince) }, confirm);
			if (choice !== confirm) {
				return false;
			}
		}
		await this._fileHistory.restore(plan, turns);
		return true;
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
		this._naming?.abort();
		this._setConversation(randomUUID());
		this._title = undefined;
		this._items = [];
		this._usage = undefined;
		this._post({ type: 'transcript', items: [] });
		this._postState();
	}

	private _setConversation(id: string): void {
		this._conversationId = id;
		this._fileHistory = new FileHistory(this._store.historyDirectory(id));
	}

	private async _openConversation(id: string): Promise<void> {
		const conversation = await this._store.load(id);
		if (!conversation || id === this._conversationId) {
			return;
		}
		await this._stop();
		this._reset();
		this._setConversation(conversation.id);
		this._title = conversation.title;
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

	private async _send(draft: IDraft): Promise<void> {
		if (this._turn) {
			return;
		}
		const { text, images, documents } = draft;
		const id = randomUUID();
		const since = Date.now();
		const abort = new AbortController();
		let finish = () => { };
		this._turn = { abort, done: new Promise<void>(resolve => finish = resolve) };
		this._naming?.abort();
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
			const history = this._fileHistory;
			const mentions = await checkMentions(findMentions(text), folder, this._canRead);
			this._show({ kind: 'user', id, text, images, documents, mentions, canUndo: true });
			started = true;
			const ready = await this._models.acquire(model.key, this._settings.get(model, this._harnessId), () => this._setActivity('loading'), abort.signal);
			const language = this._language === autoLanguage ? detectLanguage(text) : this._language;
			await harness.run({
				...this._createWorkspace(ready, language), id, recap: () => this._recap(id),
				text: await createPrompt(text, documents, folder, ready.contextLength, this._canRead),
				images: model.seesImages ? [...images, ...documents.flatMap(document => document.pages)] : images,
				beforeChange: file => history.before(id, file), afterChange: file => history.after(file),
			}, this._createSink(ready.contextLength), abort.signal);
			await this._checkLanguage(model.key, id, language);
			if (!abort.signal.aborted) {
				void this._name(ready.id, language, model.efforts.length > 0);
			}
		} catch (error) {
			if (!abort.signal.aborted) {
				this._notice(toMessage(error), true);
			}
			if (!started) {
				this._post({ type: 'draft', draft });
			}
		} finally {
			if (abort.signal.aborted && started) {
				this._notice(vscode.l10n.t("Stopped."), false);
			}
			this._turn = undefined;
			const message = this._items.find((item): item is IUserItem => item.kind === 'user' && item.id === id);
			if (message) {
				this._show({ ...message, duration: Date.now() - since });
			}
			this._setActivity(undefined);
			this._models.startIdleTimer();
			if (started) {
				await this._save().catch(() => { /* The conversation goes on, it is only missing from the history. */ });
			}
			finish();
			void this._listModels(false);
		}
	}

	/** The conversation before a message, without the work of the agent. */
	private _recap(id: string): string {
		return this._items.slice(0, this._items.findIndex(item => item.id === id))
			.flatMap(item => item.kind === 'user' ? [`User: ${item.text}`] : item.kind === 'text' ? [`You: ${item.text}`] : []).join('\n\n').slice(-maxRecap);
	}

	/** What the agent wrote since a message. */
	private _readAnswer(id: string): string {
		return this._items.slice(this._items.findIndex(item => item.id === id)).map(item => item.kind === 'text' ? item.text : '').join('\n');
	}

	/** Remembers the models that do not answer in the language they are told, to warn about them. */
	private async _checkLanguage(model: string, id: string, expected: string | undefined): Promise<void> {
		const language = detectLanguage(this._readAnswer(id));
		if (language && expected) {
			const { [model]: known, ...others } = this._context.globalState.get<Record<string, string>>(otherLanguagesKey, {});
			const other = language === expected ? undefined : language;
			if (known !== other) {
				await this._context.globalState.update(otherLanguagesKey, other ? { ...others, [model]: other } : others);
				this._postState();
			}
		}
	}

	/** Lets the model name the conversation, once there is something to name. */
	private async _name(model: string, language: string | undefined, canThink: boolean): Promise<void> {
		const question = this._items.find((item): item is IUserItem => item.kind === 'user');
		const answer = question && this._readAnswer(question.id).trim();
		if (this._title || !question || !answer) {
			return;
		}
		const naming = this._naming = new AbortController();
		try {
			const title = await createTitle(model, question.text || question.documents?.[0]?.name || '', answer, language, canThink, naming.signal);
			if (title && !naming.signal.aborted) {
				this._title = title;
				this._postState();
				if (!this._turn) {
					await this._save();
				}
			}
		} catch {
			// The first words of the question are used until the next answer.
		} finally {
			if (this._naming === naming) {
				this._naming = undefined;
			}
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
		return new ClaudeHarness({ file, url: await this._adapter.start(), token: this._adapter.token, emptyFolder, setEffort: effort => this._adapter.effort = effort }, this._session);
	}

	private async _save(): Promise<void> {
		await this._store.save({
			id: this._conversationId, title: this._shownTitle ?? vscode.l10n.t("Picture"), date: Date.now(),
			harness: this._harnessId, items: this._items, session: this._harness?.save(),
		});
	}

	/** Until the model finds a name, the first words. */
	private get _shownTitle(): string | undefined {
		const question = this._items.find((item): item is IUserItem => item.kind === 'user');
		return this._title ?? (question?.text.replace(/\s+/g, ' ').trim().substring(0, 80) || undefined);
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
		// Models write about one token at a time, which tells their speed until they give it.
		let count = 0;
		let since = 0;
		let shown = 0;
		const measure = () => {
			const now = Date.now();
			if (!count++) {
				since = shown = now;
			} else if (now - shown >= speedInterval) {
				shown = now;
				this._post({ type: 'speed', tokensPerSecond: (count - 1) / (now - since) * 1000 });
			}
		};
		return {
			text: text => {
				measure();
				this._append('text', text);
			},
			thinking: text => {
				measure();
				this._append('thinking', text);
			},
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
				count = 0;
				// Answers of a few words are too short to be timed.
				this._usage = { contextTokens, contextLength, tokensPerSecond: tokensPerSecond ?? this._usage?.tokensPerSecond };
				this._postState();
			},
			notice: (text, error) => this._notice(text, error),
		};
	}

	private get _dictationLanguage(): string {
		return this._configuration.get<string>('dictationLanguage') || this._language;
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
				this._dictation.warmUp(this._dictationLanguage);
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
			text = recording ? await this._dictation.transcribe(Buffer.from(recording, 'base64'), this._dictationLanguage) : '';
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
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; font-src data: blob: ${webview.cspSource}; style-src ${webview.cspSource}; script-src 'nonce-${nonce}' ${webview.cspSource};">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<link rel="stylesheet" href="${resource('codicon.css')}">
	<link rel="stylesheet" href="${resource('panel.css')}">
</head>
<body data-pdf="${resource('pdf.js')}">
	<div id="app"></div>
	<script type="application/json" id="strings">${strings}</script>
	<script type="module" nonce="${nonce}" src="${resource('index.js')}"></script>
</body>
</html>`;
	}
}
