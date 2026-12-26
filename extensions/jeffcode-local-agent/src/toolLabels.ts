/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { ToolAction } from './protocol';

export function toolLabel(action: ToolAction): string {
	switch (action) {
		case 'read': return vscode.l10n.t("Read");
		case 'list': return vscode.l10n.t("List files");
		case 'search': return vscode.l10n.t("Search");
		case 'edit': return vscode.l10n.t("Edit");
		case 'write': return vscode.l10n.t("Write");
		case 'command': return vscode.l10n.t("Run");
		case 'web': return vscode.l10n.t("Web");
		case 'other': return vscode.l10n.t("Tool");
	}
}
