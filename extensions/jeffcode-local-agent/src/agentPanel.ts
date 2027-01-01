/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { randomBytes, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { AdapterServer } from './adapterServer';
import { checkMentions, convertDropped, openMention, ProjectFiles, readDropped } from './attachments';
import { ClaudeHarness } from './claudeHarness';
import { Conversation, IConversationHost, IConversationOptions, toMessage } from './conversation';
import { ConversationArchive, ConversationStore } from './conversationStore';
import { Dictation } from './dictation';
import { IHarness } from './harness';
import { autoLanguage, languageCodes, languageName, readSystemLanguage } from './language';
import { ILocalModel, listModels, lmStudioUrl, startServer } from './lmStudio';
import { rankFiles } from './mentions';
import { ModelHolder } from './modelHolder';
import { ModelLeases } from './modelLeases';
import { NativeHarness } from './nativeHarness';
import { CountersView, HarnessId, IImage, IMemoryNeed, IModelSettingsView, IPanelState, ISettingsChange, ISystemStats, MessageFromPanel, MessageToPanel, ModelOrder, PermissionMode } from './protocol';
import { getStrings } from './strings';
import { IAgentLoad, readVram, SystemStats } from './systemStats';
import { moveBefore } from './tabOrder';
import { chooseShare } from './memoryFit';
import { MemoryNeeds, guessNeed } from './memoryNeeds';
import { ModelSettings } from './modelSettings';

export const viewId = 'jeffcode.localAgent.view';
const claudeCodeExtension = 'anthropic.claude-code';
const lastModelKey = 'lastModel';
const harnessKey = 'harness';
const modeKey = 'mode';
const modelOrderKey = 'modelOrder';
const countersKey = 'counters';
/** The language each model last answered in, for those that do not follow the one they are told. */
const otherLanguagesKey = 'otherLanguages';
/** The conversations that were open, to open them again with the project. */
const tabsKey = 'tabs';
const maxFoundFiles = 30;
/** Old conversations are looked for this long after the start, in ms: it can wait. */
const cleanDelay = 60_000;
/** What was read of the graphics card is not trusted for longer, in ms. */
const statsLife = 5000;
/** Commands of the workbench, which can use the microphone; webviews cannot. */
const microphone = { start: '_jeffcode.microphone.start', stop: '_jeffcode.microphone.stop', cancel: '_jeffcode.microphone.cancel' };

interface ISavedTabs {
	readonly tabs: readonly { readonly id: string; readonly title: string }[];
	/** The one that was on the screen. */
	readonly shown: string | undefined;
}

/** The Local Agent panel: conversations with models of LM Studio, one tab each. */
export class AgentPanel implements vscode.WebviewViewProvider, vscode.Disposable, IConversationHost {

	private readonly _disposables: vscode.Disposable[] = [];
	private readonly _adapter = new AdapterServer(lmStudioUrl);
	readonly models: ModelHolder;
	private readonly _dictation: Dictation;
	readonly store: ConversationStore;
	private readonly _archive: ConversationArchive;
	private readonly _stats = new SystemStats(() => this._agentLoad, stats => {
		this._lastStats = { stats, date: Date.now() };
		this._post({ type: 'stats', stats });
	});
	private _lastStats: { readonly stats: ISystemStats; readonly date: number } | undefined;
	private readonly _settings: ModelSettings;
	private readonly _needs: MemoryNeeds;
	private _view: vscode.WebviewView | undefined;

	private _installed: readonly ILocalModel[] | undefined;
	private _modelsError: string | undefined;
	private _listing: Promise<void> | undefined;
	private _defaultModel: string | undefined;

	private _systemLanguage = 'en';
	private readonly _projectFiles = new ProjectFiles();

	private _conversations: Conversation[];
	/** The conversation on the screen. */
	private _shown: Conversation;
	private _savedTabs = '';
	private _isRecording = false;

	constructor(private readonly _context: vscode.ExtensionContext) {
		const storage = _context.globalStorageUri.fsPath;
		this.models = new ModelHolder(new ModelLeases(path.join(storage, 'leases')), async () => (await readVram())?.used, (key, settings) => this._chooseShare(key, settings), (key, settings) => this._hasRoom(key, settings), () => this._postState());
		this._settings = new ModelSettings(_context.globalState);
		this._needs = new MemoryNeeds(_context.globalState, () => this._postState());
		this._dictation = new Dictation(path.join(storage, 'dictation'));
		this.store = new ConversationStore(path.join((_context.storageUri ?? _context.globalStorageUri).fsPath, 'conversations'));
		const workspaces = _context.storageUri ? path.dirname(path.dirname(_context.storageUri.fsPath)) : path.join(path.dirname(path.dirname(storage)), 'workspaceStorage');
		this._archive = new ConversationArchive(workspaces, path.basename(storage), this.store);
		void readSystemLanguage().then(language => {
			this._systemLanguage = language;
			this._postState();
		});
		void fs.rm(this._picturesDirectory, { recursive: true, force: true });
		this._defaultModel = _context.globalState.get<string>(lastModelKey);
		const saved = _context.workspaceState.get<ISavedTabs>(tabsKey);
		this._conversations = (saved?.tabs ?? []).map(tab => this._create({ saved: tab }));
		this._shown = this._conversations.find(({ id }) => id === saved?.shown) ?? this._conversations[0] ?? this._create();
		if (!this._conversations.length) {
			this._conversations.push(this._shown);
		}
		const cleaning = setTimeout(() => this._clean(false).catch(() => { /* The next window tries again. */ }), cleanDelay);
		this._disposables.push(
			this._adapter, this._stats, this._dictation, this._needs, new vscode.Disposable(() => clearTimeout(cleaning)),
			vscode.workspace.onDidChangeWorkspaceFolders(() => this._postState()),
			vscode.workspace.onDidChangeConfiguration(event => event.affectsConfiguration('jeffcode.localAgent') && this._postState()),
		);
	}

	dispose(): void {
		vscode.Disposable.from(...this._disposables).dispose();
	}

	/** Stops the agents and frees the memory of their models. */
	async stopAll(): Promise<void> {
		await Promise.all(this._conversations.map(conversation => conversation.close()));
		await this.models.releaseAll();
	}

	async focus(): Promise<void> {
		await vscode.commands.executeCommand(`${viewId}.focus`);
		this._post({ type: 'focus' });
	}

	async startNew(): Promise<void> {
		await this._openNew();
		await this.focus();
	}

	resolveWebviewView(view: vscode.WebviewView): void {
		this._view = view;
		const media = vscode.Uri.joinPath(this._context.extensionUri, 'media');
		view.webview.options = { enableScripts: true, localResourceRoots: [media] };
		view.webview.html = this._createHtml(view.webview, media);
		const store = vscode.Disposable.from(
			view.webview.onDidReceiveMessage((message: MessageFromPanel) => this._handle(message).catch(error => this._shown.notice(toMessage(error), true))),
			view.onDidChangeVisibility(() => {
				this._stats.setActive(view.visible);
				if (view.visible && !this._shown.isRunning) {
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
		const conversation = this._shown;
		const { model, harness } = conversation;
		const otherLanguage = model && this._context.globalState.get<Record<string, string>>(otherLanguagesKey)?.[model];
		const settings = this.getSettings(model, harness);
		if (model && settings) {
			this._needs.ask([{ model, ...settings }]);
		}
		const state: IPanelState = {
			tabs: this._conversations.map(({ view }) => view), conversation: conversation.id,
			modelOrder: this._context.globalState.get<ModelOrder>(modelOrderKey, 'size'),
			language: toView(this.language),
			languages: [...new Set([this._systemLanguage, ...languageCodes])].map(toView),
			otherLanguage: otherLanguage && otherLanguage !== this.language ? languageName(otherLanguage, vscode.env.language) : undefined,
			models: this._installed?.map(installed => ({
				key: installed.key, name: installed.name, size: installed.size, seesImages: installed.seesImages, usesTools: installed.usesTools, loaded: installed.loaded.length > 0,
				need: this._getNeed(installed, this._settings.get(installed, harness)),
				isMeasuring: installed.key === model && !!settings && !this._needs.isAnswered({ model, ...settings }),
				description: [installed.parameters, installed.quantization, vscode.l10n.t("{0} GB", (installed.size / 1e9).toFixed(1))].filter(part => !!part).join(' · '),
			})),
			modelsError: this._modelsError,
			model, harness,
			mode: conversation.mode,
			project: this._folder?.name,
			activity: conversation.activity,
			queue: conversation.queue.view,
			usage: conversation.usage,
			holdsModel: this.models.isHolding,
			settings, internet: this.internet,
			counters: this._context.globalState.get<CountersView>(countersKey, 'graphs'),
			freeAfter: this._configuration.get<number>('freeMemoryAfter', 15),
			dictationLanguage: this._configuration.get<string>('dictationLanguage', ''),
			keepConversations: this._keepDays,
		};
		this._post({ type: 'state', state });
		this._saveTabs();
	}

	getSettings(key: string | undefined, harness: HarnessId): IModelSettingsView | undefined {
		const model = this._installed?.find(candidate => candidate.key === key);
		return model && this._settings.get(model, harness);
	}

	private _getNeed(model: ILocalModel, settings: IModelSettingsView): IMemoryNeed {
		return this._needs.get({ model: model.key, ...settings }) ?? guessNeed(model.size);
	}

	/** How much of a model goes on the graphics card when it is left automatic. */
	private async _chooseShare(model: string, settings: IModelSettingsView): Promise<number | undefined> {
		return chooseShare(await this._needs.find({ model, ...settings }), readVram);
	}

	/** Whether a model fits next to those in memory, on the graphics card and beside it. When it is not known, it is said not to. */
	private _hasRoom(key: string, settings: IModelSettingsView): boolean {
		const model = this._installed?.find(candidate => candidate.key === key);
		const { stats, date } = this._lastStats ?? {};
		if (!model || !stats?.gpu || !date || Date.now() - date >= statsLife) {
			return false;
		}
		const { gpu, total } = this._getNeed(model, settings);
		return gpu < stats.gpu.vram.total - stats.gpu.vram.used && total - gpu < stats.ram.total - stats.ram.used;
	}

	/** Whether the user lets the agent look on the web; a project cannot turn it on. */
	get internet(): boolean {
		return this._configuration.get<boolean>('internet', false);
	}

	private get _agentLoad(): IAgentLoad {
		const { held } = this.models;
		const vram = held.map(({ key, vram }) => {
			const settings = this.getSettings(key, 'jeffcode');
			return vram || settings && this._needs.get({ model: key, ...settings })?.gpu || 0;
		});
		return {
			vram: vram.reduce((sum, size) => sum + size, 0), holdsModel: held.length > 0,
			isWorking: this._adapter.isBusy || this._conversations.some(({ isWorking }) => isWorking),
		};
	}

	private async _configure(change: ISettingsChange): Promise<void> {
		const { contextLength, gpu, effort, internet, counters, freeAfter, dictationLanguage, keepConversations } = change;
		const { model } = this._shown;
		const update = (key: string, value: boolean | number | string) => this._configuration.update(key, value, vscode.ConfigurationTarget.Global);
		if (model) {
			// The model is loaded again with them for the next message.
			await this._settings.change(model, {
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
		if (keepConversations !== undefined && await this._clean(true, keepConversations)) {
			await update('keepConversations', keepConversations);
		}
		if (counters) {
			await this._context.globalState.update(countersKey, counters);
		}
		this._postState();
	}

	/** The language of the answers: the one that was chosen, or the one of the system. */
	get language(): string {
		return this._configuration.get<string>('language') || this._systemLanguage;
	}

	private get _configuration(): vscode.WorkspaceConfiguration {
		return vscode.workspace.getConfiguration('jeffcode.localAgent');
	}

	/** Pictures opened in the editor, which needs a file. Emptied at each start. */
	private get _picturesDirectory(): string {
		return path.join((this._context.storageUri ?? this._context.globalStorageUri).fsPath, 'pictures');
	}

	get folder(): string | undefined {
		return this._folder?.uri.fsPath;
	}

	/** The project the agent works in: the one of the active file, or the first one. */
	private get _folder(): vscode.WorkspaceFolder | undefined {
		const folders = vscode.workspace.workspaceFolders?.filter(folder => folder.uri.scheme === 'file') ?? [];
		const active = vscode.window.activeTextEditor?.document.uri;
		const activeFolder = active && vscode.workspace.getWorkspaceFolder(active);
		return activeFolder && folders.includes(activeFolder) ? activeFolder : folders[0];
	}

	private async _handle(message: MessageFromPanel): Promise<void> {
		const shown = this._shown;
		switch (message.type) {
			case 'ready':
				this._conversations.forEach(({ queue }) => queue.stopEditing());
				await this._show(this._shown);
				await this._listModels(false);
				break;
			case 'send':
				await shown.send(message.draft);
				break;
			case 'stop':
				await shown.stop();
				break;
			case 'queue':
				await this._conversations.find(({ id }) => id === message.conversation)?.changeQueue(message.id, message.action);
				break;
			case 'answer':
				shown.answer(message.id, message.answer);
				break;
			case 'new':
				await this._openNew();
				break;
			case 'showTab': {
				const conversation = this._conversations.find(({ id }) => id === message.id);
				if (conversation) {
					await this._show(conversation);
				}
				break;
			}
			case 'moveTab':
				this._conversations = moveBefore(this._conversations, message.id, message.before);
				this._postState();
				break;
			case 'closeTab':
				await this._closeTab(message.id);
				break;
			case 'model':
				if (!shown.isRunning && message.key !== shown.model) {
					this._defaultModel = message.key;
					shown.setModel(message.key);
					await this._context.globalState.update(lastModelKey, message.key);
					await this.models.releaseIdle(key => this._conversations.some(({ model }) => model === key));
				}
				break;
			case 'harness':
				if (!shown.isRunning && message.harness !== shown.harness) {
					await this._context.globalState.update(harnessKey, message.harness);
					if (shown.isEmpty) {
						shown.setHarness(message.harness);
					} else {
						await this._add(this._create());
					}
				}
				break;
			case 'mode':
				await shown.setMode(message.mode);
				break;
			case 'refreshModels':
				await this._listModels(true);
				break;
			case 'freeMemory':
				await this.models.releaseIdle();
				await this._listModels(false);
				break;
			case 'listHistory':
				this._post({ type: 'history', conversations: await this.store.list() });
				break;
			case 'openConversation':
				await this._openConversation(message.id, message.keepTab);
				break;
			case 'deleteConversation':
				await this._deleteConversation(message.id);
				this._post({ type: 'history', conversations: await this.store.list() });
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
				this._post({ type: 'files', query: message.query, paths: rankFiles(files, message.query, maxFoundFiles, shown.canRead) });
				break;
			}
			case 'checkMentions':
				this._post({ type: 'mentions', asked: message.paths, found: await checkMentions(message.paths, this.folder, shown.canRead) });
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
				await shown.undo(message.id, message.files);
				break;
			case 'readPrevious': {
				// Those of this conversation first, then those of the other tabs.
				const written = [shown, ...this._conversations.filter(other => other !== shown)].flatMap(({ items }) => items.flatMap(item => item.kind === 'user' && item.text ? [item.text] : []).reverse());
				this._post({ type: 'previous', conversation: shown.id, texts: [...new Set(written)] });
				break;
			}
			case 'configure':
				await this._configure(message.change);
				break;
			case 'measureModels':
				this._needs.ask(this._installed?.map(model => ({ model: model.key, ...this._settings.get(model, shown.harness) })) ?? []);
				break;
			case 'readContext':
				await shown.postContext();
				break;
			case 'compact':
				await shown.compact();
				break;
			case 'measureStorage':
				this._post({ type: 'storage', use: await this._archive.measure() });
				break;
			case 'showStorage':
				await fs.mkdir(this.store.directory, { recursive: true });
				await vscode.env.openExternal(vscode.Uri.file(this.store.directory));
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

	post(conversation: Conversation, message: MessageToPanel): void {
		if (this.isShown(conversation)) {
			this._post(message);
		}
	}

	isShown(conversation: Conversation): boolean {
		return conversation === this._shown;
	}

	didChange(): void {
		this._postState();
	}

	async didChangeMode(mode: PermissionMode): Promise<void> {
		await this._context.workspaceState.update(modeKey, mode);
	}

	get defaultModel(): string | undefined {
		return this._defaultModel;
	}

	async findModel(key: string | undefined): Promise<ILocalModel> {
		if (!this._installed) {
			await this._listModels(true);
		}
		const find = (wanted: string | undefined) => this._installed?.find(candidate => candidate.key === wanted);
		const model = find(key) ?? find(this._defaultModel);
		if (!model) {
			throw new Error(this._modelsError ?? vscode.l10n.t("Choose a model first."));
		}
		return model;
	}

	private _create(options?: Pick<IConversationOptions, 'saved'>): Conversation {
		return new Conversation(this, {
			harness: this._context.globalState.get<HarnessId>(harnessKey, 'jeffcode'),
			mode: this._context.workspaceState.get<PermissionMode>(modeKey, 'ask'), ...options,
		});
	}

	/** Puts a conversation on the screen. The others go on behind. */
	private async _show(conversation: Conversation): Promise<void> {
		this._shown = conversation;
		if (!await conversation.load()) {
			await this._remove(conversation); // It was deleted from another window.
			return;
		}
		if (this.isShown(conversation)) { // Another tab may have been chosen in the meantime.
			this._forgetMissingModels();
			this._post({ type: 'transcript', conversation: conversation.id, items: conversation.items });
			conversation.didShow();
			this._postState();
		}
	}

	/** Adds a tab next to the one on the screen. */
	private async _add(conversation: Conversation): Promise<void> {
		this._conversations.splice(this._conversations.indexOf(this._shown) + 1, 0, conversation);
		await this._show(conversation);
	}

	private async _openNew(): Promise<void> {
		const empty = this._conversations.find(({ isEmpty }) => isEmpty);
		await (empty ? this._show(empty) : this._add(this._create()));
	}

	private async _openConversation(id: string, keepTab: boolean): Promise<void> {
		const open = this._conversations.find(conversation => conversation.id === id);
		if (open) {
			await this._show(open);
			return;
		}
		const summary = (await this.store.list()).find(candidate => candidate.id === id);
		if (summary) {
			const replaced = this._shown.isEmpty && !keepTab ? this._shown : undefined;
			await this._add(this._create({ saved: summary }));
			if (replaced) {
				await this._remove(replaced);
			}
		}
	}

	private async _closeTab(id: string): Promise<void> {
		const conversation = this._conversations.find(candidate => candidate.id === id);
		if (conversation && (conversation.isRunning || !conversation.queue.isEmpty)) {
			const { isRunning, queue } = conversation;
			const confirm = isRunning ? vscode.l10n.t("Stop and Close") : vscode.l10n.t("Close");
			const question = isRunning ? vscode.l10n.t("The agent is still working in this conversation. Stop it?") : vscode.l10n.t("Close this conversation?");
			const detail = [vscode.l10n.t("The conversation stays in the history."), ...(queue.isEmpty ? [] : [vscode.l10n.t("Messages that were not sent yet will be lost: {0}.", queue.length)])].join(' ');
			const choice = await vscode.window.showWarningMessage(question, { modal: true, detail }, confirm);
			if (choice !== confirm) {
				return;
			}
		}
		if (conversation) {
			await this._remove(conversation);
			await conversation.close();
		}
	}

	private async _deleteConversation(id: string): Promise<void> {
		const conversation = this._conversations.find(candidate => candidate.id === id);
		if (conversation) {
			await this._remove(conversation);
			await conversation.delete();
		} else {
			await this.store.delete(id);
		}
	}

	/** Takes a tab away. There is always one left. */
	private async _remove(conversation: Conversation): Promise<void> {
		const index = this._conversations.indexOf(conversation);
		if (index < 0) {
			return;
		}
		this._conversations.splice(index, 1);
		if (!this._conversations.length) {
			this._conversations.push(this._create());
		}
		if (this.isShown(conversation)) {
			await this._show(this._conversations[Math.min(index, this._conversations.length - 1)]);
		} else {
			this._postState();
		}
	}

	private _saveTabs(): void {
		const tabs = this._conversations.filter(({ isEmpty }) => !isEmpty).map(({ id, title }) => ({ id, title: title ?? '' }));
		const saved: ISavedTabs = { tabs, shown: tabs.some(({ id }) => id === this._shown.id) ? this._shown.id : undefined };
		const text = JSON.stringify(saved);
		if (text !== this._savedTabs) {
			this._savedTabs = text;
			void this._context.workspaceState.update(tabsKey, saved);
		}
	}

	private get _keepDays(): number {
		return this._configuration.get<number>('keepConversations', 0);
	}

	/**
	 * Deletes the conversations that were not used for too long, in every project.
	 * @param ask whether the user has to agree first. Returns `false` when they do not.
	 */
	private async _clean(ask: boolean, days = this._keepDays): Promise<boolean> {
		const expired = await this._archive.findExpired(days, new Set(this._conversations.map(({ id }) => id)));
		if (ask && expired.length) {
			const confirm = vscode.l10n.t("Delete");
			const choice = await vscode.window.showWarningMessage(
				expired.length === 1 ? vscode.l10n.t("1 conversation is older than that. Delete it now?") : vscode.l10n.t("{0} conversations are older than that. Delete them now?", expired.length),
				{ modal: true, detail: vscode.l10n.t("This includes the conversations of your other projects. It cannot be undone.") }, confirm);
			if (choice !== confirm) {
				return false;
			}
		}
		await Promise.all(expired.map(({ store, id }) => store.delete(id)));
		if (ask) {
			this._post({ type: 'storage', use: await this._archive.measure() });
		}
		return true;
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
			if (models?.length && !models.some(model => model.key === this._defaultModel)) {
				this._defaultModel = (models.find(model => model.loaded.length) ?? models.find(model => model.usesTools) ?? models[0]).key;
			}
		} catch (error) {
			this._installed = undefined;
			this._modelsError = toMessage(error);
		}
		this._forgetMissingModels();
		this._postState();
	}

	/** The conversations whose model was removed from LM Studio go on with the default one. */
	private _forgetMissingModels(): void {
		for (const conversation of this._installed?.length ? this._conversations : []) {
			if (!this._installed?.some(({ key }) => key === conversation.model)) {
				conversation.setModel(undefined);
			}
		}
	}

	/** Remembers the models that do not answer in the language they are told, to warn about them. */
	async didAnswer(model: string, language: string | undefined, expected: string | undefined): Promise<void> {
		if (language && expected) {
			const { [model]: known, ...others } = this._context.globalState.get<Record<string, string>>(otherLanguagesKey, {});
			const other = language === expected ? undefined : language;
			if (known !== other) {
				await this._context.globalState.update(otherLanguagesKey, other ? { ...others, [model]: other } : others);
				this._postState();
			}
		}
	}

	async createHarness(id: HarnessId, session: unknown): Promise<IHarness> {
		if (id === 'jeffcode') {
			return new NativeHarness(session);
		}
		const extension = vscode.extensions.getExtension(claudeCodeExtension);
		const file = extension && path.join(extension.extensionPath, 'resources', 'native-binary', process.platform === 'win32' ? 'claude.exe' : 'claude');
		if (!file || !await fs.stat(file).then(stat => stat.isFile(), () => false)) {
			void vscode.commands.executeCommand('workbench.extensions.search', `@id:${claudeCodeExtension}`);
			throw new Error(vscode.l10n.t("Install or update the Claude Code extension to use it here, or choose the JeffCode agent."));
		}
		const emptyFolder = path.join(this._context.globalStorageUri.fsPath, 'no-project');
		await fs.mkdir(emptyFolder, { recursive: true });
		return new ClaudeHarness({ file, url: await this._adapter.start(), token: this._adapter.token, emptyFolder, setEffort: (model, effort) => this._adapter.efforts.set(model, effort) }, session);
	}

	private get _dictationLanguage(): string {
		return this._configuration.get<string>('dictationLanguage') || this.language;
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
