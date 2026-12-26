/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ActivityKind, IImage, IToolView, PermissionMode } from './protocol';

/** A model in memory, ready for an agent. */
export interface IReadyModel {
	readonly id: string;
	readonly contextLength: number;
	/** Set when JeffCode loaded the model, see `ModelLeases`. */
	readonly lease: string | undefined;
}

/** A message of the user, and what the agent may use to answer it. */
export interface ITurn {
	readonly text: string;
	readonly images: readonly IImage[];
	readonly model: IReadyModel;
	/** Read again before each tool: the user can change it during the turn. */
	readonly mode: () => PermissionMode;
	/** The project; without one, the agent has no tools. */
	readonly folder: string | undefined;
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
	/** What to give back to the harness to go on with the conversation later. */
	save(): unknown;
	dispose(): void;
}
