/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { ActivityKind, IContextPart, IImage, IToolView, PermissionMode } from './protocol';
import { Effort } from './thinking';

/** A model in memory, ready for an agent. */
export interface IReadyModel {
	readonly id: string;
	readonly contextLength: number;
	/** Set when JeffCode loaded the model, see `ModelLeases`. */
	readonly lease: string | undefined;
}

/** Told to the model when the user keeps it away from the project, for it to say how to change that. */
export function chatOnlyNote(): string {
	return `The user chose "${vscode.l10n.t("Chat Only")}": you do not see the project that is open. If they ask about it, do not guess: say it first, and that they can choose "${vscode.l10n.t("Read Only")}" in the menu of the permissions, under the conversation, and ask again.`;
}

/** What a harness works with. */
export interface IWorkspace {
	readonly model: IReadyModel;
	/** Read again before each tool: the user can change it during the turn. */
	readonly mode: () => PermissionMode;
	/** The project; without one, the agent cannot use files. */
	readonly folder: string | undefined;
	/** The language to answer in, when it is known. */
	readonly language: string | undefined;
	/** How hard the model thinks, when it can be told. */
	readonly effort: Effort | undefined;
	/** Whether it may look on the web; it can be turned off during the turn. */
	readonly internet: () => boolean;
}

/** A message of the user, and what the agent may use to answer it. */
export interface ITurn extends IWorkspace {
	/** The message of the user it answers. */
	readonly id: string;
	/** With what is attached to it. */
	readonly text: string;
	readonly images: readonly IImage[];
	/** What was said before this message, for a harness that lost it. */
	readonly recap: () => string;
	/** To be called around each change of a file, so that it can be undone. */
	beforeChange(file: string): Promise<void>;
	afterChange(file: string): Promise<void>;
	/** To be called before each command; returns what to call once it stopped. Neither one fails. */
	beforeCommand(): Promise<() => Promise<void>>;
}

/** Where a harness tells what the agent does. */
export interface ITurnSink {
	text(text: string): void;
	thinking(text: string): void;
	/** Shows a tool, or replaces what is shown of it. */
	tool(tool: IToolView): void;
	/** Asks the user whether a tool can be used. */
	ask(tool: IToolView): Promise<boolean>;
	activity(kind: ActivityKind): void;
	usage(contextTokens: number, tokensPerSecond: number | undefined): void;
	notice(text: string, error: boolean): void;
}

/** Runs an agent for one conversation. */
export interface IHarness {
	/** Resolves when the agent is done, or once `signal` stopped it. */
	run(turn: ITurn, sink: ITurnSink, signal: AbortSignal): Promise<void>;
	/** Replaces what the model has in mind by a summary of it. The user still sees the whole conversation. */
	compact(workspace: IWorkspace, sink: ITurnSink, signal: AbortSignal): Promise<void>;
	/** What the memory of the model is made of, with what is left; `undefined` when it is not known. */
	describeContext(contextLength: number): Promise<readonly IContextPart[] | undefined>;
	/** Forgets the last messages of the user, and the answers to them. */
	undo(ids: ReadonlySet<string>): void;
	/** What to give back to the harness to go on with the conversation later. */
	save(): unknown;
	dispose(): void;
}
