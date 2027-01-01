/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { randomUUID } from 'crypto';
import * as vscode from 'vscode';
import { checkMentions, createPrompt } from './attachments';
import { ConversationStore, IConversation } from './conversationStore';
import { FileHistory } from './fileHistory';
import { IHarness, IReadyModel, ITurnSink, IWorkspace } from './harness';
import { autoLanguage, detectLanguage } from './language';
import { ILocalModel } from './lmStudio';
import { findMentions } from './mentions';
import { MessageQueue } from './messageQueue';
import { ModelHolder } from './modelHolder';
import { ActivityKind, ApprovalAnswer, HarnessId, IActivity, IDraft, IModelSettingsView, ITabView, IUsage, IUserItem, MessageToPanel, PermissionMode, QueueAction, TranscriptItem } from './protocol';
import { createTitle } from './titles';

const maxRecap = 20_000;
/** Of the files shown in a question. */
const maxNames = 15;
/** The speed is shown again after this many ms while the model writes. */
const speedInterval = 500;

export function toMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** What the conversations share: the project, the models and the panel. */
export interface IConversationHost {
	readonly models: ModelHolder;
	readonly store: ConversationStore;
	/** Path of the project, if one is open. */
	readonly folder: string | undefined;
	/** The language of the answers, or `auto`. */
	readonly language: string;
	readonly internet: boolean;
	/** The model of the conversations that did not choose one. */
	readonly defaultModel: string | undefined;
	/** Finds a model that is installed, or tells why it cannot be used. */
	findModel(key: string | undefined): Promise<ILocalModel>;
	getSettings(model: string | undefined, harness: HarnessId): IModelSettingsView | undefined;
	createHarness(id: HarnessId, session: unknown): Promise<IHarness>;
	/** Shows a change of the conversation, when it is the one on the screen. */
	post(conversation: Conversation, message: MessageToPanel): void;
	isShown(conversation: Conversation): boolean;
	/** To be called when something else than the messages changes. */
	didChange(): void;
	/** Tells in which language a model answered, and which one was expected. */
	didAnswer(model: string, answer: string | undefined, expected: string | undefined): Promise<void>;
	didChangeMode(mode: PermissionMode): Promise<void>;
}

export interface IConversationOptions {
	readonly harness: HarnessId;
	readonly mode: PermissionMode;
	/** Those of a conversation to read from the disk, once it is needed. */
	readonly saved?: { readonly id: string; readonly title: string };
}

/** A conversation with an agent, which goes on while another one is on the screen. */
export class Conversation {

	readonly id: string;
	private _title: string | undefined;
	private _harnessId: HarnessId;
	private _model: string | undefined;
	private _mode: PermissionMode;
	private _isLoaded: boolean;

	private _items: TranscriptItem[] = [];
	private _session: unknown;
	private _harness: IHarness | undefined;
	private _fileHistory: FileHistory;
	private _naming: AbortController | undefined;
	private _turn: { readonly abort: AbortController; readonly done: Promise<void> } | undefined;
	private _activity: IActivity | undefined;
	private _usage: IUsage | undefined;
	private readonly _queue = new MessageQueue(randomUUID);
	private readonly _questions = new Map<string, (answer: ApprovalAnswer) => void>();
	/** Whether the agent finished while another conversation was on the screen. */
	private _isUnseen = false;
	/** A message that came back while another conversation was on the screen. */
	private _returned: IDraft | undefined;
	private _isDeleted = false;

	constructor(private readonly _host: IConversationHost, { harness, mode, saved }: IConversationOptions) {
		this.id = saved?.id ?? randomUUID();
		this._title = saved?.title || undefined;
		this._isLoaded = !saved;
		this._harnessId = harness;
		this._mode = mode;
		this._fileHistory = new FileHistory(_host.store.historyDirectory(this.id));
	}

	get harness(): HarnessId {
		return this._harnessId;
	}

	get mode(): PermissionMode {
		return this._mode;
	}

	get model(): string | undefined {
		return this._model ?? this._host.defaultModel;
	}

	get items(): readonly TranscriptItem[] {
		return this._items;
	}

	get activity(): IActivity | undefined {
		return this._activity;
	}

	/** What the user wrote while the agent was working. */
	get queue(): MessageQueue {
		return this._queue;
	}

	get usage(): IUsage | undefined {
		return this._usage;
	}

	get isEmpty(): boolean {
		return this._isLoaded && !this._items.length && !this._turn && this._queue.isEmpty;
	}

	get isRunning(): boolean {
		return !!this._turn;
	}

	/** Whether its model works for it now, even behind the scenes. */
	get isWorking(): boolean {
		const kind = this._activity?.kind;
		return !!this._naming || kind === 'reading' || kind === 'thinking' || kind === 'writing' || kind === 'compacting';
	}

	/** Whether the agent can look at the project by itself. */
	get canRead(): boolean {
		return this._mode !== 'chat';
	}

	/** Until the model finds a name, the first words. */
	get title(): string | undefined {
		const question = this._items.find((item): item is IUserItem => item.kind === 'user');
		return this._title ?? (question?.text.replace(/\s+/g, ' ').trim().substring(0, 80) || undefined);
	}

	get view(): ITabView {
		return {
			id: this.id, title: this.title, harness: this._harnessId,
			status: this._activity?.kind === 'waiting' ? 'waiting' : this._turn ? 'working' : this._isUnseen ? 'done' : 'idle',
		};
	}

	/** Reads the conversation the first time it is shown. Returns whether it exists. */
	async load(): Promise<boolean> {
		if (!this._isLoaded) {
			const conversation = await this._host.store.load(this.id);
			if (conversation && !this._isLoaded) {
				this._title = conversation.title;
				this._harnessId = conversation.harness;
				this._model = conversation.model;
				this._items = [...conversation.items];
				this._session = conversation.session;
				this._isLoaded = true;
			}
		}
		return this._isLoaded;
	}

	/** To be called once the conversation is on the screen. */
	didShow(): void {
		this._isUnseen = false;
		if (this._returned) {
			this._host.post(this, { type: 'draft', draft: this._returned });
			this._returned = undefined;
		}
	}

	setModel(model: string | undefined): void {
		if (!this._turn && model !== this._model) {
			this._model = model;
			this._usage = undefined;
			this._host.didChange();
		}
	}

	/** Only for a conversation without messages: the sessions of the two are not made the same way. */
	setHarness(harness: HarnessId): void {
		if (this.isEmpty) {
			this._reset();
			this._harnessId = harness;
			this._host.didChange();
		}
	}

	async setMode(mode: PermissionMode): Promise<void> {
		this._mode = mode;
		this._host.didChange();
		await this._host.didChangeMode(mode);
	}

	answer(id: string, answer: ApprovalAnswer): void {
		this._questions.get(id)?.(answer);
	}

	async stop(): Promise<void> {
		const turn = this._turn;
		if (turn) {
			turn.abort.abort();
			for (const answer of [...this._questions.values()]) {
				answer('deny');
			}
			await turn.done;
		}
	}

	/** Stops the agent. The conversation stays on the disk. */
	async close(): Promise<void> {
		this._naming?.abort(); // It could write over the conversation, once opened again.
		await this.stop();
		this._harness?.dispose();
	}

	async delete(): Promise<void> {
		this._isDeleted = true;
		await this.close();
		await this._host.store.delete(this.id);
	}

	/** What the context of the model is made of. */
	async postContext(): Promise<void> {
		const contextLength = this._usage?.contextLength ?? this._settings?.contextLength ?? 0;
		this._host.post(this, { type: 'context', context: { contextLength, parts: await this._harness?.describeContext(contextLength) ?? [], canCompact: !this._turn && this._items.some(item => item.kind === 'text') } });
	}

	/** Sends a message, or keeps it for when the agent is done. */
	async send(draft: IDraft): Promise<void> {
		if (this._turn || !this._queue.isHeld && !this._queue.isEmpty) {
			this._queue.add(draft);
			this._host.didChange();
			return;
		}
		await this._send(draft);
	}

	async changeQueue(id: string, action: QueueAction): Promise<void> {
		switch (action.kind) {
			case 'edit':
				this._queue.startEdit(id);
				return;
			case 'save':
			case 'cancel':
				this._queue.endEdit(id, action.kind === 'save' ? action.text : undefined);
				this._host.didChange();
				this._sendNext();
				return;
			case 'delete':
				this._queue.take(id);
				this._host.didChange();
				this._sendNext(); // It may have been the one that held the others.
				return;
			case 'send': {
				const draft = this._queue.take(id);
				if (!draft) {
					return; // It just left by itself.
				}
				this._host.didChange();
				await this.stop();
				if (this._turn) {
					this._queue.addFirst(draft); // Another message was faster.
					this._host.didChange();
				} else {
					await this._send(draft);
				}
			}
		}
	}

	private _sendNext(): void {
		const draft = this._turn ? undefined : this._queue.next();
		if (draft) {
			this._send(draft).catch(error => this.notice(toMessage(error), true));
		}
	}

	private async _send(draft: IDraft): Promise<void> {
		const { text, images, documents } = draft;
		const id = randomUUID();
		const since = Date.now();
		const { abort, finish } = this._start('reading');
		let started = false;
		let ready: IReadyModel | undefined;
		let naming: Promise<void> | undefined;
		try {
			const model = await this._host.findModel(this.model);
			if (images.length && !model.seesImages) {
				throw new Error(vscode.l10n.t("{0} cannot see pictures. Choose a model with the eye icon, or remove the picture.", model.name));
			}
			this._model = model.key; // The choice of another conversation no longer changes it.
			const harness = this._harness ??= await this._host.createHarness(this._harnessId, this._session);
			const { folder, language: chosenLanguage } = this._host;
			const history = this._fileHistory;
			const mentions = await checkMentions(findMentions(text), folder, this.canRead);
			this._show({ kind: 'user', id, text, images, documents, mentions, canUndo: true });
			started = true;
			ready = await this._host.models.acquire(model.key, this._settings!, step => this._setActivity(step), abort.signal);
			const language = chosenLanguage === autoLanguage ? detectLanguage(text) : chosenLanguage;
			await harness.run({
				...this._createWorkspace(ready, language), id, recap: () => this._recap(id),
				text: await createPrompt(text, documents, folder, ready.contextLength, this.canRead),
				images: model.seesImages ? [...images, ...documents.flatMap(document => document.pages)] : images,
				beforeChange: file => history.before(id, file), afterChange: file => history.after(file),
				beforeCommand: async () => {
					// A command is worth more than the way back: what cannot be followed is not undone.
					const finishCommand = folder ? await history.beforeCommand(id, folder).catch(() => undefined) : undefined;
					return async () => finishCommand?.().catch(() => { /* The same. */ });
				},
			}, this._createSink(ready.contextLength), abort.signal);
			await this._host.didAnswer(model.key, detectLanguage(this._readAnswer(id)), language);
			if (!abort.signal.aborted) {
				naming = this._name(ready.id, language, model.efforts.length > 0);
			}
		} catch (error) {
			this._queue.isHeld = true;
			if (!abort.signal.aborted) {
				this.notice(toMessage(error), true);
			}
			if (!started) {
				this._giveBack(draft);
			}
		} finally {
			this._queue.isHeld ||= abort.signal.aborted;
			if (abort.signal.aborted && started) {
				this.notice(vscode.l10n.t("Stopped."), false);
			}
			const message = this._items.find((item): item is IUserItem => item.kind === 'user' && item.id === id);
			if (message) {
				this._show({ ...message, duration: Date.now() - since });
			}
			await this._finish(ready, started, naming);
			finish();
			this._sendNext();
		}
	}

	/** Replaces the conversation by a summary of it, for the model only. */
	async compact(): Promise<void> {
		const { model, _settings: settings } = this;
		if (this._turn || !model || !settings || !this._items.length) {
			return;
		}
		const { abort, finish } = this._start('compacting');
		let ready: IReadyModel | undefined;
		try {
			const harness = this._harness ??= await this._host.createHarness(this._harnessId, this._session);
			ready = await this._host.models.acquire(model, settings, step => this._setActivity(step), abort.signal);
			await harness.compact(this._createWorkspace(ready, this._host.language === autoLanguage ? undefined : this._host.language), this._createSink(ready.contextLength), abort.signal);
			if (!abort.signal.aborted) {
				const before = this._usage?.contextTokens;
				const parts = await harness.describeContext(ready.contextLength);
				const contextTokens = parts?.filter(({ kind }) => kind !== 'free' && kind !== 'reserved').reduce((sum, { tokens }) => sum + tokens, 0);
				this._usage = contextTokens === undefined ? undefined : { contextTokens, contextLength: ready.contextLength, tokensPerSecond: this._usage?.tokensPerSecond };
				const count = (tokens: number) => tokens.toLocaleString(vscode.env.language);
				this.notice(before && contextTokens !== undefined && contextTokens < before
					? vscode.l10n.t("The conversation was summarized for the model: {0} tokens instead of {1}. You still see all of it here.", count(contextTokens), count(before))
					: vscode.l10n.t("The conversation was summarized for the model. You still see all of it here."), false);
			}
		} catch (error) {
			if (!abort.signal.aborted) {
				this.notice(toMessage(error), true);
			}
		} finally {
			this._queue.isHeld ||= abort.signal.aborted;
			await this._finish(ready, true);
			finish();
			this._sendNext();
			await this.postContext();
		}
	}

	/** Goes back to before a message of the user, and gives it back to be changed. */
	async undo(id: string, files: boolean): Promise<void> {
		await this.stop();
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
		const harness = this._harness ??= await this._host.createHarness(this._harnessId, this._session);
		harness.undo(turns);
		this._naming?.abort();
		this._items = this._items.slice(0, index);
		this._usage = undefined;
		if (this._items.length) {
			await this._save();
		} else {
			await this._host.store.delete(this.id);
			this._reset();
		}
		this._host.post(this, { type: 'transcript', conversation: this.id, items: this._items });
		this._host.didChange();
		this._giveBack({ text: message.text, images: message.images, documents: message.documents ?? [] });
	}

	/** Returns whether the files are as they were before these messages. */
	private async _restoreFiles(turns: ReadonlySet<string>): Promise<boolean> {
		let plan = await this._fileHistory.plan(turns);
		const nameOf = (file: string) => vscode.workspace.asRelativePath(file, false);
		const names = (list: readonly string[]) => list.map(nameOf).join('\n');
		const touched = new Set(plan.files.map(({ file }) => vscode.Uri.file(file).toString()));
		const unsaved = vscode.workspace.textDocuments.filter(document => document.isDirty && touched.has(document.uri.toString()));
		if (unsaved.length) {
			void vscode.window.showWarningMessage(vscode.l10n.t("Save or close these files first, they have changes that are not saved:"), { modal: true, detail: names(unsaved.map(document => document.uri.fsPath)) });
			return false;
		}
		const made = plan.files.filter(({ byCommand }) => byCommand).map(({ file }) => file);
		const changedSince = plan.changedSince.filter(file => !made.includes(file));
		if (changedSince.length) {
			const confirm = vscode.l10n.t("Undo Anyway");
			const choice = await vscode.window.showWarningMessage(vscode.l10n.t("These files also changed after the agent. Those changes will be lost:"), { modal: true, detail: names(changedSince) }, confirm);
			if (choice !== confirm) {
				return false;
			}
		}
		if (made.length) {
			// The user, or another program, may have made them at the same time.
			const trash = vscode.l10n.t("Move to Trash");
			const keep = vscode.l10n.t("Keep Them");
			const detail = made.slice(0, maxNames).map(file => plan.changedSince.includes(file) ? vscode.l10n.t("{0} (changed since)", nameOf(file)) : nameOf(file));
			if (made.length > maxNames) {
				detail.push(vscode.l10n.t("and {0} more", made.length - maxNames));
			}
			const choice = await vscode.window.showWarningMessage(vscode.l10n.t("These files appeared while the agent was running commands. Move them to the trash too?"), { modal: true, detail: detail.join('\n') }, trash, keep);
			if (!choice) {
				return false;
			}
			if (choice === keep) {
				plan = { ...plan, files: plan.files.filter(({ byCommand }) => !byCommand) };
			}
		}
		const left: string[] = [];
		await this._fileHistory.restore(plan, turns, async file => {
			try {
				await vscode.workspace.fs.delete(vscode.Uri.file(file), { useTrash: true });
			} catch {
				left.push(file); // Some drives have no trash: nothing is removed for good.
			}
		});
		if (left.length) {
			void vscode.window.showWarningMessage(vscode.l10n.t("These files could not be moved to the trash. Remove them yourself if you do not need them:"), { modal: true, detail: names(left) });
		}
		return true;
	}

	private get _settings(): IModelSettingsView | undefined {
		return this._host.getSettings(this.model, this._harnessId);
	}

	private _createWorkspace(model: IReadyModel, language: string | undefined): IWorkspace {
		return { model, language, folder: this._host.folder, mode: () => this._mode, internet: () => this._host.internet, effort: this._settings?.effort };
	}

	private _reset(): void {
		this._harness?.dispose();
		this._harness = undefined;
		this._session = undefined;
		this._naming?.abort();
		this._title = undefined;
		this._items = [];
		this._usage = undefined;
		this._fileHistory = new FileHistory(this._host.store.historyDirectory(this.id));
	}

	private _start(activity: ActivityKind): { readonly abort: AbortController; finish(): void } {
		const abort = new AbortController();
		let finish = () => { };
		this._turn = { abort, done: new Promise<void>(resolve => finish = resolve) };
		this._naming?.abort();
		this._queue.isHeld = false;
		this._setActivity(activity);
		return { abort, finish: () => finish() };
	}

	/** @param naming what still needs the model: LM Studio would load it again if it was freed before. */
	private async _finish(model: IReadyModel | undefined, save: boolean, naming: Promise<void> = Promise.resolve()): Promise<void> {
		this._turn = undefined;
		this._isUnseen = !this._host.isShown(this);
		this._setActivity(undefined);
		if (model) {
			void naming.then(() => this._host.models.done(model));
		}
		if (save) {
			await this._save().catch(() => { /* The conversation goes on, it is only missing from the history. */ });
		}
		this._host.didChange();
	}

	private _giveBack(draft: IDraft): void {
		if (this._host.isShown(this)) {
			this._host.post(this, { type: 'draft', draft });
		} else {
			this._returned = draft;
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
				this._host.didChange();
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

	private async _save(): Promise<void> {
		if (this._isDeleted || !this._items.length) {
			return;
		}
		const conversation: IConversation = {
			id: this.id, title: this.title ?? vscode.l10n.t("Picture"), date: Date.now(),
			harness: this._harnessId, model: this._model, items: this._items, session: this._harness ? this._harness.save() : this._session,
		};
		await this._host.store.save(conversation);
	}

	private _setActivity(kind: ActivityKind | undefined): void {
		if (this._activity?.kind !== kind) {
			this._activity = kind && { kind, since: Date.now() };
			this._host.didChange();
		}
	}

	notice(text: string, error: boolean): void {
		this._show({ kind: 'notice', id: randomUUID(), text, error });
	}

	private _show(item: TranscriptItem): void {
		const index = this._items.findIndex(other => other.id === item.id);
		if (index < 0) {
			this._items.push(item);
		} else {
			this._items[index] = item;
		}
		this._host.post(this, { type: 'item', item });
	}

	private _append(kind: 'text' | 'thinking', text: string): void {
		const last = this._items.at(-1);
		if (last?.kind === kind) {
			this._items[this._items.length - 1] = { ...last, text: last.text + text };
			this._host.post(this, { type: 'append', id: last.id, text });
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
				this._host.post(this, { type: 'speed', tokensPerSecond: (count - 1) / (now - since) * 1000 });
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
						void this.setMode('edits');
					}
					resolve(answer !== 'deny');
				});
			}),
			activity: kind => this._setActivity(kind),
			usage: (contextTokens, tokensPerSecond) => {
				count = 0;
				// Answers of a few words are too short to be timed.
				this._usage = { contextTokens, contextLength, tokensPerSecond: tokensPerSecond ?? this._usage?.tokensPerSecond };
				this._host.didChange();
			},
			notice: (text, error) => this.notice(text, error),
		};
	}
}
