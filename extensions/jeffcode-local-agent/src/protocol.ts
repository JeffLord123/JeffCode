/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** What runs the agent: the one of JeffCode, or Claude Code. */
export type HarnessId = 'jeffcode' | 'claude';

/** `ask`: before any change. `edits`: files of the project are changed without asking. `read`: the project is read, and nothing can be changed. `chat`: no tools at all, only what is given with the message. */
export type PermissionMode = 'ask' | 'edits' | 'read' | 'chat';

export interface IImage {
	readonly mediaType: string;
	/** In base64. */
	readonly data: string;
	readonly name?: string;
}

/** A PDF or a text file given with a message. */
export interface IDocument {
	readonly name: string;
	readonly text: string;
	/** What its first pages look like, for the models that see pictures. */
	readonly pages: readonly IImage[];
}

/** A file the page reads itself. */
export interface IDroppedFile {
	readonly name: string;
	readonly data: Uint8Array;
}

/** What the user sends. */
export interface IDraft {
	readonly text: string;
	readonly images: readonly IImage[];
	readonly documents: readonly IDocument[];
}

export interface IDiffLine {
	readonly kind: 'same' | 'added' | 'removed';
	readonly text: string;
}

export type ToolAction = 'read' | 'list' | 'search' | 'edit' | 'write' | 'command' | 'web' | 'other';

export type ToolStatus = 'asking' | 'running' | 'done' | 'failed' | 'denied';

/** A tool the agent uses, as shown to the user. */
export interface IToolView {
	readonly id: string;
	readonly action: ToolAction;
	readonly label: string;
	/** The file, the search or the command. */
	readonly target: string;
	/** Full path of the file, when there is one to open. */
	readonly file?: string;
	readonly diff?: readonly IDiffLine[];
	readonly output?: string;
	readonly status: ToolStatus;
}

export interface IUserItem {
	readonly kind: 'user';
	readonly id: string;
	readonly text: string;
	readonly images: readonly IImage[];
	/** Missing in the conversations of the first version. */
	readonly documents?: readonly IDocument[];
	/** The files of the project it mentions, among what follows an `@`. */
	readonly mentions?: readonly string[];
	/** Whether the conversation can go back to before this message. */
	readonly canUndo?: boolean;
	/** How long the agent worked on it, in ms, once it is done. */
	readonly duration?: number;
}

export type TranscriptItem =
	| IUserItem
	| { readonly kind: 'text' | 'thinking'; readonly id: string; readonly text: string }
	| { readonly kind: 'tool'; readonly id: string; readonly tool: IToolView }
	| { readonly kind: 'notice'; readonly id: string; readonly text: string; readonly error: boolean };

export type ActivityKind = 'loading' | 'queued' | 'reading' | 'thinking' | 'writing' | 'running' | 'waiting' | 'compacting';

export interface IActivity {
	readonly kind: ActivityKind;
	/** When it started, in ms since 1970. */
	readonly since: number;
}

export interface IUsage {
	/** Tokens the session takes in the memory of the model. */
	readonly contextTokens: number;
	readonly contextLength: number;
	readonly tokensPerSecond: number | undefined;
}

/** What takes room in what the model keeps in mind. */
export type ContextKind = 'system' | 'tools' | 'messages' | 'files' | 'pictures' | 'summary' | 'other' | 'reserved' | 'free';

export interface IContextPart {
	readonly kind: ContextKind;
	/** Replaces the usual name of this kind. */
	readonly label?: string;
	readonly tokens: number;
}

export interface IContextView {
	readonly contextLength: number;
	/** Empty when the details are not known yet. */
	readonly parts: readonly IContextPart[];
	readonly canCompact: boolean;
}

/** The memory a model takes once loaded with its context, in bytes. */
export interface IMemoryNeed {
	/** On the graphics card. */
	readonly gpu: number;
	/** On the graphics card and in the memory of the computer. */
	readonly total: number;
}

/** What is used for a model: what the user chose, or the defaults. */
export interface IModelSettingsView {
	readonly contextLength: number;
	readonly contextSteps: readonly number[];
	/** Share of the model on the graphics card, from 0 to 1. Left to LM Studio when missing. */
	readonly gpu: number | undefined;
	readonly effort: string | undefined;
	readonly efforts: readonly string[];
	/** Whether the model cannot keep enough in mind for the agent. */
	readonly tooSmall: boolean;
}

export type CountersView = 'graphs' | 'gauges';

/** What can be changed in the settings of the panel; those of the model are for the chosen one. */
export interface ISettingsChange {
	readonly contextLength?: number;
	readonly gpu?: number | 'auto';
	readonly effort?: string;
	readonly internet?: boolean;
	readonly counters?: CountersView;
	readonly freeAfter?: number;
	readonly dictationLanguage?: string;
	/** In days; 0 to keep the conversations for good. */
	readonly keepConversations?: number;
}

export interface IModelView {
	readonly key: string;
	readonly name: string;
	/** Parameters, quantization and size. */
	readonly description: string;
	readonly size: number;
	readonly seesImages: boolean;
	readonly usesTools: boolean;
	readonly loaded: boolean;
	/** The memory it needs with its context; a guess until LM Studio worked it out. */
	readonly need: IMemoryNeed;
	/** Whether LM Studio is working it out: the guess does not count the context, and is not to be shown. */
	readonly isMeasuring: boolean;
}

export type ModelOrder = 'size' | 'name';

export interface ILanguageView {
	/** `auto` to follow the messages. */
	readonly code: string;
	readonly name: string;
}

/** `waiting` for an answer of the user, or `done` since the conversation was last on the screen. */
export type TabStatus = 'idle' | 'working' | 'waiting' | 'done';

export interface ITabView {
	readonly id: string;
	/** Name of the conversation, once it has one. */
	readonly title: string | undefined;
	readonly harness: HarnessId;
	readonly status: TabStatus;
}

/** What the conversations of all projects take on the disk. */
export interface IStorageUse {
	readonly count: number;
	readonly bytes: number;
}

/** A message that waits for the agent to be done. */
export interface IQueuedView {
	readonly id: string;
	readonly text: string;
	/** The names of what is attached to it; empty for a picture without a name. */
	readonly files: readonly string[];
}

export interface IQueueView {
	readonly messages: readonly IQueuedView[];
	/** Whether they wait for the user, because the agent was stopped or failed. */
	readonly isHeld: boolean;
}

/** What the user does with a message that waits. It does not leave between `edit` and `save` or `cancel`. */
export type QueueAction =
	| { readonly kind: 'edit' | 'cancel' | 'delete' | 'send' }
	| { readonly kind: 'save'; readonly text: string };

export interface IPanelState {
	/** The conversations that are open. */
	readonly tabs: readonly ITabView[];
	/** The one on the screen, which the rest of the state is about. */
	readonly conversation: string;
	readonly modelOrder: ModelOrder;
	/** The language the agent is told to answer in, and those that can be chosen. */
	readonly language: ILanguageView;
	readonly languages: readonly ILanguageView[];
	/** The language the model last answered in, when it is not the one it was told. */
	readonly otherLanguage: string | undefined;
	/** `undefined` while they are being listed. */
	readonly models: readonly IModelView[] | undefined;
	/** Why there are no models. */
	readonly modelsError: string | undefined;
	readonly model: string | undefined;
	readonly harness: HarnessId;
	readonly mode: PermissionMode;
	/** Name of the project the agent works in. */
	readonly project: string | undefined;
	readonly activity: IActivity | undefined;
	readonly queue: IQueueView;
	readonly usage: IUsage | undefined;
	/** Whether JeffCode holds models in memory; those of agents at work are `busy` and cannot be freed. */
	readonly holdsModel: 'no' | 'idle' | 'busy';
	/** Those of the chosen model. */
	readonly settings: IModelSettingsView | undefined;
	/** Whether the agent may look on the web. */
	readonly internet: boolean;
	readonly counters: CountersView;
	/** In minutes; 0 to keep the model in memory. */
	readonly freeAfter: number;
	/** Empty when it is the one of the answers. */
	readonly dictationLanguage: string;
	/** In days; 0 to keep the conversations for good. */
	readonly keepConversations: number;
}

/** Something that is used up to a limit, and what the local models take of it. */
export interface IMeasure {
	readonly used: number;
	/** Included in `used`. Partly worked out: systems do not tell it for everything. */
	readonly agent: number;
	readonly total: number;
}

export interface ISystemStats {
	/** In bytes. */
	readonly ram: IMeasure;
	/** In percents. */
	readonly cpu: IMeasure;
	readonly gpu?: {
		/** In bytes. */
		readonly vram: IMeasure;
		/** In percents. */
		readonly load: IMeasure | undefined;
		/** In degrees Celsius. */
		readonly temperature: number | undefined;
	};
}

export interface IConversationSummary {
	readonly id: string;
	readonly title: string;
	readonly date: number;
}

export type DictationState = 'idle' | 'starting' | 'recording' | 'transcribing';

export type MessageToPanel =
	| { readonly type: 'state'; readonly state: IPanelState }
	/** Shows a conversation, or shows it again. */
	| { readonly type: 'transcript'; readonly conversation: string; readonly items: readonly TranscriptItem[] }
	| { readonly type: 'item'; readonly item: TranscriptItem }
	| { readonly type: 'append'; readonly id: string; readonly text: string }
	| { readonly type: 'stats'; readonly stats: ISystemStats }
	| { readonly type: 'history'; readonly conversations: readonly IConversationSummary[] }
	| { readonly type: 'dictation'; readonly state: DictationState; readonly text?: string }
	/** What the user wrote before, the latest first. */
	| { readonly type: 'previous'; readonly conversation: string; readonly texts: readonly string[] }
	/** Gives back a message that could not be sent, or that was undone. */
	| { readonly type: 'draft'; readonly draft: IDraft }
	/** What was dropped from the explorer, or converted. */
	| { readonly type: 'dropped'; readonly images: readonly IImage[]; readonly files: readonly IDroppedFile[]; readonly paths: readonly string[]; readonly refused: readonly string[] }
	/** While the model writes. */
	| { readonly type: 'speed'; readonly tokensPerSecond: number }
	| { readonly type: 'context'; readonly context: IContextView }
	| { readonly type: 'storage'; readonly use: IStorageUse }
	/** The files of the project that answer a search. */
	| { readonly type: 'files'; readonly query: string; readonly paths: readonly string[] }
	/** Those that exist among the files that were asked about. */
	| { readonly type: 'mentions'; readonly asked: readonly string[]; readonly found: readonly string[] }
	| { readonly type: 'focus' };

export type ApprovalAnswer = 'allow' | 'allowEdits' | 'deny';

export type MessageFromPanel =
	| { readonly type: 'ready' }
	| { readonly type: 'send'; readonly draft: IDraft }
	| { readonly type: 'stop' }
	| { readonly type: 'queue'; readonly conversation: string; readonly id: string; readonly action: QueueAction }
	| { readonly type: 'readPrevious' }
	| { readonly type: 'answer'; readonly id: string; readonly answer: ApprovalAnswer }
	| { readonly type: 'new' }
	| { readonly type: 'showTab'; readonly id: string }
	| { readonly type: 'closeTab'; readonly id: string }
	/** Without `before`, to the end. */
	| { readonly type: 'moveTab'; readonly id: string; readonly before: string | undefined }
	| { readonly type: 'model'; readonly key: string }
	| { readonly type: 'harness'; readonly harness: HarnessId }
	| { readonly type: 'mode'; readonly mode: PermissionMode }
	| { readonly type: 'refreshModels' }
	| { readonly type: 'freeMemory' }
	| { readonly type: 'listHistory' }
	/** `keepTab`: the conversation on the screen has no message yet, but one is being written. */
	| { readonly type: 'openConversation'; readonly id: string; readonly keepTab: boolean }
	| { readonly type: 'deleteConversation'; readonly id: string }
	| { readonly type: 'dictate'; readonly action: 'start' | 'stop' | 'cancel' }
	| { readonly type: 'drop'; readonly uris: readonly string[] }
	/** A picture the page cannot read by itself. */
	| { readonly type: 'convert'; readonly file: IDroppedFile }
	| { readonly type: 'findFiles'; readonly query: string }
	/** Asks which of these files of the project exist. */
	| { readonly type: 'checkMentions'; readonly paths: readonly string[] }
	/** Gives a picture or a PDF of the project, as if it was dropped. */
	| { readonly type: 'attachFile'; readonly path: string }
	| { readonly type: 'openMention'; readonly path: string }
	/** Goes back to before a message; `files` also puts back the files the agent changed since. */
	| { readonly type: 'undo'; readonly id: string; readonly files: boolean }
	| { readonly type: 'configure'; readonly change: ISettingsChange }
	/** Works out the memory each model needs. */
	| { readonly type: 'measureModels' }
	| { readonly type: 'readContext' }
	| { readonly type: 'measureStorage' }
	/** Shows where the conversations are kept, in the explorer of the system. */
	| { readonly type: 'showStorage' }
	/** Replaces the conversation by a summary of it, for the model only. */
	| { readonly type: 'compact' }
	| { readonly type: 'modelOrder'; readonly order: ModelOrder }
	| { readonly type: 'language'; readonly code: string }
	| { readonly type: 'openImage'; readonly image: IImage }
	| { readonly type: 'openFile'; readonly path: string }
	| { readonly type: 'openLink'; readonly url: string };
