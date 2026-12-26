/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { AgentPanel, viewId } from './agentPanel';

let panel: AgentPanel | undefined;

export function activate(context: vscode.ExtensionContext): void {
	panel = new AgentPanel(context);
	context.subscriptions.push(
		panel,
		vscode.window.registerWebviewViewProvider(viewId, panel, { webviewOptions: { retainContextWhenHidden: true } }),
		vscode.commands.registerCommand('jeffcode.localAgent.start', () => panel?.focus()),
		vscode.commands.registerCommand('jeffcode.localAgent.new', () => panel?.startNew()),
	);
}

/** Closing the window stops its agent: frees the memory its model uses. */
export async function deactivate(): Promise<void> {
	await panel?.stopAll();
}
