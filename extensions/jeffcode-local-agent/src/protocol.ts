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

export type TranscriptItem =
	| { readonly kind: 'user'; readonly id: string; readonly text: string; readonly images: readonly IImage[] }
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

export interface IPanelState {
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
	/** Gives back a message that could not be sent. */
	| { readonly type: 'draft'; readonly text: string; readonly images: readonly IImage[] }
	/** What was dropped from the explorer: pictures, and the paths of the other files. */
	| { readonly type: 'dropped'; readonly images: readonly IImage[]; readonly paths: readonly string[] }
	| { readonly type: 'focus' };

export type ApprovalAnswer = 'allow' | 'allowEdits' | 'deny';

export type MessageFromPanel =
	| { readonly type: 'ready' }
	| { readonly type: 'send'; readonly text: string; readonly images: readonly IImage[] }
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
	| { readonly type: 'openFile'; readonly path: string }
	| { readonly type: 'openLink'; readonly url: string };
