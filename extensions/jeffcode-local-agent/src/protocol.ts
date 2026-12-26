/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** What runs the agent: the one of JeffCode, or Claude Code. */
export type HarnessId = 'jeffcode' | 'claude';

/** `ask`: before any change. `edits`: files of the project are changed without asking. `chat`: no tools at all. */
export type PermissionMode = 'ask' | 'edits' | 'chat';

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

export type ToolAction = 'read' | 'list' | 'search' | 'edit' | 'write' | 'command' | 'other';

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

export type ActivityKind = 'loading' | 'reading' | 'thinking' | 'writing' | 'running' | 'waiting';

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

export interface IModelView {
	readonly key: string;
	readonly name: string;
	/** Parameters, quantization and size. */
	readonly description: string;
	readonly size: number;
	readonly seesImages: boolean;
	readonly usesTools: boolean;
	readonly loaded: boolean;
}

export type ModelOrder = 'size' | 'name';

export interface ILanguageView {
	/** `auto` to follow the messages. */
	readonly code: string;
	readonly name: string;
}

export interface IPanelState {
	/** Name of the conversation, once it has one. */
	readonly title: string | undefined;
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
	readonly usage: IUsage | undefined;
	/** Whether JeffCode holds a model in memory for this conversation. */
	readonly holdsModel: boolean;
}

export interface ISystemStats {
	readonly ramUsed: number;
	readonly ramTotal: number;
	readonly gpu?: {
		readonly vramUsed: number;
		readonly vramTotal: number;
		/** In percents. */
		readonly load: number | undefined;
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
	| { readonly type: 'transcript'; readonly items: readonly TranscriptItem[] }
	| { readonly type: 'item'; readonly item: TranscriptItem }
	| { readonly type: 'append'; readonly id: string; readonly text: string }
	| { readonly type: 'stats'; readonly stats: ISystemStats }
	| { readonly type: 'history'; readonly conversations: readonly IConversationSummary[] }
	| { readonly type: 'dictation'; readonly state: DictationState; readonly text?: string }
	/** Gives back a message that could not be sent, or that was undone. */
	| { readonly type: 'draft'; readonly draft: IDraft }
	/** What was dropped from the explorer, or converted. */
	| { readonly type: 'dropped'; readonly images: readonly IImage[]; readonly files: readonly IDroppedFile[]; readonly paths: readonly string[]; readonly refused: readonly string[] }
	/** The files of the project that answer a search. */
	| { readonly type: 'files'; readonly query: string; readonly paths: readonly string[] }
	| { readonly type: 'focus' };

export type ApprovalAnswer = 'allow' | 'allowEdits' | 'deny';

export type MessageFromPanel =
	| { readonly type: 'ready' }
	| { readonly type: 'send'; readonly draft: IDraft }
	| { readonly type: 'stop' }
	| { readonly type: 'answer'; readonly id: string; readonly answer: ApprovalAnswer }
	| { readonly type: 'new' }
	| { readonly type: 'model'; readonly key: string }
	| { readonly type: 'harness'; readonly harness: HarnessId }
	| { readonly type: 'mode'; readonly mode: PermissionMode }
	| { readonly type: 'refreshModels' }
	| { readonly type: 'freeMemory' }
	| { readonly type: 'listHistory' }
	| { readonly type: 'openConversation'; readonly id: string }
	| { readonly type: 'deleteConversation'; readonly id: string }
	| { readonly type: 'dictate'; readonly action: 'start' | 'stop' | 'cancel' }
	| { readonly type: 'drop'; readonly uris: readonly string[] }
	/** A picture the page cannot read by itself. */
	| { readonly type: 'convert'; readonly file: IDroppedFile }
	| { readonly type: 'findFiles'; readonly query: string }
	/** Goes back to before a message; `files` also puts back the files the agent changed since. */
	| { readonly type: 'undo'; readonly id: string; readonly files: boolean }
	| { readonly type: 'modelOrder'; readonly order: ModelOrder }
	| { readonly type: 'language'; readonly code: string }
	| { readonly type: 'openImage'; readonly image: IImage }
	| { readonly type: 'openFile'; readonly path: string }
	| { readonly type: 'openLink'; readonly url: string };
