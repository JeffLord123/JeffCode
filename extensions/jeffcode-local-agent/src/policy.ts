/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'fs';
import * as path from 'path';
import { PermissionMode, ToolAction } from './protocol';

/** Folders whose files can run commands or change what an agent may do: never changed without asking. */
const guardedFolders = new Set(['.git', '.vscode', '.claude', '.husky', '.idea']);

/** Whether a mode lets the agent use a tool at all, even after asking. */
export function isPossible(action: ToolAction, mode: PermissionMode): boolean {
	return action === 'web' || mode !== 'chat' && (mode !== 'read' || action === 'read' || action === 'list' || action === 'search');
}

/** The real place of a file that may not exist yet: links are followed, so that they cannot lead out of the project. */
async function realPath(file: string): Promise<string> {
	try {
		return await fs.realpath(file);
	} catch {
		const parent = path.dirname(file);
		return parent === file ? file : path.join(await realPath(parent), path.basename(file));
	}
}

/** The path of a file in the project, or `undefined` when it is elsewhere. */
async function pathInProject(file: string, folder: string): Promise<string | undefined> {
	const relative = path.relative(await realPath(folder), await realPath(file));
	return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) ? undefined : relative;
}

/**
 * Whether the user must agree before a tool is used. Reading the project is always allowed, changing
 * it depends on the mode, and commands and anything outside of the project are always asked for.
 */
export async function needsApproval(action: ToolAction, file: string | undefined, mode: PermissionMode, folder: string): Promise<boolean> {
	if (action === 'command' || action === 'other' || !file) {
		return true;
	}
	const relative = await pathInProject(file, folder);
	if (relative === undefined) {
		return true;
	}
	if (action === 'edit' || action === 'write') {
		return mode !== 'edits' || relative.split(path.sep).some(part => guardedFolders.has(part.toLowerCase()));
	}
	return false;
}
