/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { AdapterServer } from './adapterServer';
import { ILocalModel, listModels, lmStudioUrl, loadModel, startServer, unloadModel } from './lmStudio';
import { ModelLeases } from './modelLeases';

const startCommand = 'jeffcode.localAgent.start';
const lastModelKey = 'lastModel';
/** Set while this window shows agents: see {@link closeEmptyColumns}. */
const agentsOpenKey = 'agentsOpen';
const claudeCodeExtension = 'anthropic.claude-code';
const maxOutputTokens = 8192;
/** Describing every tool of Claude Code would fill a good part of the context of a local model. */
const tools = ['Bash', 'Read', 'Edit', 'Write', 'Glob', 'Grep', 'WebFetch'];

let manager: LocalAgentManager | undefined;

export function activate(context: vscode.ExtensionContext): void {
	manager = new LocalAgentManager(context);
	context.subscriptions.push(manager);
}

/** Closing the window closes its agents: frees the memory their models use. */
export async function deactivate(): Promise<void> {
	await manager?.stopAll();
}

/** A model in memory, ready for one agent. */
interface IReadyModel {
	readonly id: string;
	readonly contextLength: number;
	/** Set when JeffCode loaded the model, see {@link ModelLeases}. */
	readonly lease: string | undefined;
}

/**
 * Runs Claude Code in a terminal on a model of LM Studio. Only the environment of that terminal
 * points to LM Studio: the other sessions of Claude Code keep using the account of the user.
 */
class LocalAgentManager implements vscode.Disposable {

	private readonly _disposables: vscode.Disposable[] = [];
	private readonly _leases: ModelLeases;
	private readonly _adapter = new AdapterServer(lmStudioUrl);
	private readonly _agents = new Map<vscode.Terminal, IReadyModel>();
	private _starting = false;

	constructor(private readonly _context: vscode.ExtensionContext) {
		this._leases = new ModelLeases(path.join(_context.globalStorageUri.fsPath, 'leases'));

		const status = vscode.window.createStatusBarItem('jeffcode.localAgent', vscode.StatusBarAlignment.Right, 90);
		status.name = vscode.l10n.t("Local Agent");
		status.text = `$(hubot) ${vscode.l10n.t("Local Agent")}`;
		status.tooltip = vscode.l10n.t("Start an agent on a model of LM Studio, in this project. It runs on this computer, for free.");
		status.command = startCommand;
		status.show();

		this._disposables.push(
			status,
			this._adapter,
			vscode.commands.registerCommand(startCommand, () => this._start()),
			vscode.window.onDidCloseTerminal(terminal => {
				const model = this._agents.get(terminal);
				if (model) {
					this._agents.delete(terminal);
					void this._context.workspaceState.update(agentsOpenKey, this._agents.size > 0);
					void this._release(model);
				}
			}),
		);
		if (this._context.workspaceState.get(agentsOpenKey)) {
			void this._context.workspaceState.update(agentsOpenKey, undefined);
			void closeEmptyColumns();
		}
		this._leases.sweep(freeModel).catch(() => { /* The next window tries again. */ });
	}

	dispose(): void {
		vscode.Disposable.from(...this._disposables).dispose();
	}

	async stopAll(): Promise<void> {
		const agents = [...this._agents];
		this._agents.clear();
		const models = agents.map(([terminal, model]) => {
			terminal.dispose(); // Without its model, the agent could not go on.
			return model;
		});
		await Promise.all(models.map(model => this._release(model)));
	}

	private async _start(): Promise<void> {
		if (this._starting) {
			return; // A model is being loaded, its notification tells how to cancel.
		}
		this._starting = true;
		try {
			await this._startAgent();
		} catch (error) {
			void vscode.window.showErrorMessage(vscode.l10n.t("The local agent could not start: {0}", error instanceof Error ? error.message : String(error)));
		} finally {
			this._starting = false;
		}
	}

	private async _startAgent(): Promise<void> {
		if (vscode.env.remoteName) {
			void vscode.window.showWarningMessage(vscode.l10n.t("Local agents only work on folders of this computer, not in a remote window."));
			return;
		}
		const claude = await findClaudeCode();
		if (!claude) {
			return;
		}
		const folder = await pickFolder();
		if (!folder) {
			return;
		}
		const models = await this._getModels();
		const model = models && await this._pickModel(models);
		if (!model) {
			return;
		}
		const ready = await this._load(model);
		if (!ready) {
			return;
		}
		try {
			const url = await this._adapter.start();
			const terminal = vscode.window.createTerminal({
				name: vscode.l10n.t("Local Agent: {0}", model.name),
				iconPath: new vscode.ThemeIcon('hubot'),
				location: { viewColumn: vscode.ViewColumn.Beside },
				cwd: folder.uri,
				// A model allowed to act without asking could damage the project: always start by asking.
				// Its context is small, so MCP servers and the plugins of the user are left out.
				shellPath: claude,
				shellArgs: ['--model', ready.id, '--permission-mode', 'default', '--strict-mcp-config', '--setting-sources', 'project,local', '--tools', tools.join(',')],
				env: createEnvironment(ready, url, this._adapter.token),
				isTransient: true,
			});
			this._agents.set(terminal, ready);
			void this._context.workspaceState.update(agentsOpenKey, true);
			terminal.show();
		} catch (error) {
			await this._release(ready);
			throw error;
		}
	}

	private async _getModels(): Promise<ILocalModel[] | undefined> {
		let models = await listModels();
		if (!models) {
			const installed = await vscode.window.withProgress(
				{ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t("Starting LM Studio...") }, () => startServer());
			models = installed ? await listModels() : undefined;
			if (!models) {
				void vscode.window.showErrorMessage(installed
					? vscode.l10n.t("LM Studio does not answer. Open it, start its server in the Developer tab, then try again.")
					: vscode.l10n.t("LM Studio was not found on this computer. Install it, open it once, then try again."));
				return undefined;
			}
		}
		if (!models.length) {
			void vscode.window.showWarningMessage(vscode.l10n.t("No model is installed in LM Studio yet. Download one there, then try again."));
			return undefined;
		}
		return models;
	}

	/** The last model used comes first, so that Enter is enough to use it again. */
	private async _pickModel(models: readonly ILocalModel[]): Promise<ILocalModel | undefined> {
		const last = this._context.globalState.get<string>(lastModelKey);
		const rank = (model: ILocalModel) => model.key === last ? 0 : model.loaded.length ? 1 : model.usesTools ? 2 : 3;
		const items = [...models].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).map(model => ({
			label: model.name,
			description: [model.parameters, model.quantization, vscode.l10n.t("{0} GB", (model.size / 1e9).toFixed(1))].filter(part => !!part).join(' · '),
			detail: [
				model.loaded.length ? `$(check) ${vscode.l10n.t("Already in memory")}` : '',
				model.usesTools ? '' : `$(warning) ${vscode.l10n.t("Not made to use tools: it may not be able to edit files")}`,
			].filter(part => !!part).join('   ') || undefined,
			model,
		}));
		const picked = await vscode.window.showQuickPick(items, {
			title: vscode.l10n.t("Start Local Agent"),
			placeHolder: vscode.l10n.t("Choose a model of LM Studio"),
			matchOnDescription: true,
		});
		if (picked) {
			await this._context.globalState.update(lastModelKey, picked.model.key);
		}
		return picked?.model;
	}

	/** Uses the copy of the model that is already in memory when it can hold a whole session, or loads one. */
	private async _load(model: ILocalModel): Promise<IReadyModel | undefined> {
		const wanted = vscode.workspace.getConfiguration('jeffcode.localAgent').get<number>('contextLength', 65536);
		const contextLength = model.maxContextLength ? Math.min(wanted, model.maxContextLength) : wanted;
		const loaded = model.loaded.find(instance => instance.contextLength >= contextLength);
		if (loaded) {
			return { id: loaded.id, contextLength: loaded.contextLength, lease: await this._leases.join(loaded.id) };
		}

		return vscode.window.withProgress({
			location: vscode.ProgressLocation.Notification,
			title: vscode.l10n.t("Loading {0}...", model.name),
			cancellable: true,
		}, async (_progress, token) => {
			const loading = this._loadCopy(model.key, contextLength);
			const cancelled = new Promise<undefined>(resolve => token.onCancellationRequested(() => resolve(undefined)));
			const ready = await Promise.race([loading, cancelled]);
			if (!ready) {
				// LM Studio cannot be interrupted: frees the memory as soon as it is done.
				loading.then(late => this._release(late), () => { /* Nothing was loaded. */ });
			}
			return ready;
		});
	}

	private async _loadCopy(key: string, contextLength: number): Promise<IReadyModel> {
		const id = await loadModel(key, contextLength);
		return { id, contextLength, lease: await this._leases.acquire(id) };
	}

	private async _release(model: IReadyModel): Promise<void> {
		if (model.lease) {
			await this._leases.release(model.id, model.lease, () => freeModel(model.id));
		}
	}
}

/** Agents stop with their window, which then comes back with an empty column in their place. */
async function closeEmptyColumns(): Promise<void> {
	const groups = vscode.window.tabGroups.all;
	const empty = groups.filter(group => !group.tabs.length);
	if (empty.length && empty.length < groups.length) {
		await vscode.window.tabGroups.close(empty, true);
	}
}

async function freeModel(id: string): Promise<void> {
	try {
		await unloadModel(id);
	} catch {
		// LM Studio was closed, or the model was unloaded there: the memory is free already.
	}
}

/** The program of the Claude Code extension, which comes with everything it needs. */
async function findClaudeCode(): Promise<string | undefined> {
	const extension = vscode.extensions.getExtension(claudeCodeExtension);
	const file = extension && path.join(extension.extensionPath, 'resources', 'native-binary', process.platform === 'win32' ? 'claude.exe' : 'claude');
	if (file && await fs.stat(file).then(stat => stat.isFile(), () => false)) {
		return file;
	}
	const show = vscode.l10n.t("Show Extension");
	const choice = await vscode.window.showWarningMessage(vscode.l10n.t("Local agents need the Claude Code extension. Install or update it, then try again."), show);
	if (choice === show) {
		await vscode.commands.executeCommand('workbench.extensions.search', `@id:${claudeCodeExtension}`);
	}
	return undefined;
}

/** The project the agent works in: the one of the active file, or the only one open, or a choice. */
async function pickFolder(): Promise<vscode.WorkspaceFolder | undefined> {
	const folders = vscode.workspace.workspaceFolders?.filter(folder => folder.uri.scheme === 'file') ?? [];
	if (!folders.length) {
		void vscode.window.showWarningMessage(vscode.l10n.t("Open a project folder first: the local agent works inside it."));
		return undefined;
	}
	const active = vscode.window.activeTextEditor?.document.uri;
	const activeFolder = active && vscode.workspace.getWorkspaceFolder(active);
	return folders.length === 1 ? folders[0] : activeFolder ?? vscode.window.showWorkspaceFolderPick();
}

/** Makes Claude Code use the local model for everything it does, never one of its own. */
function createEnvironment(model: IReadyModel, url: string, token: string): Record<string, string | null> {
	return {
		ANTHROPIC_BASE_URL: url,
		ANTHROPIC_AUTH_TOKEN: token,
		ANTHROPIC_API_KEY: null,
		ANTHROPIC_DEFAULT_OPUS_MODEL: model.id,
		ANTHROPIC_DEFAULT_SONNET_MODEL: model.id,
		ANTHROPIC_DEFAULT_HAIKU_MODEL: model.id,
		ANTHROPIC_DEFAULT_FABLE_MODEL: model.id,
		ANTHROPIC_SMALL_FAST_MODEL: model.id,
		CLAUDE_CODE_SUBAGENT_MODEL: model.id,
		// Claude Code does not know the model: without its real size, a session would grow past it
		// instead of being summarized in time.
		CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(model.contextLength),
		CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(maxOutputTokens),
		// Changes with every request, which would make the model read the whole session again each time.
		CLAUDE_CODE_ATTRIBUTION_HEADER: '0',
		CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
		// LM Studio does not know the formats Claude Code is trying out.
		CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1',
		CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: '1',
	};
}
