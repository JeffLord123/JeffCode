/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { diffLines } from './lineDiff';
import { IToolDefinition } from './messageStream';
import { killTree } from './processes';
import { isPossible } from './policy';
import { IDiffLine, PermissionMode, ToolAction } from './protocol';
import { replaceOnce } from './textEdit';

const maxOutput = 20_000;
const maxReadLines = 800;
const maxFileSize = 2_000_000;
const maxResults = 200;
const commandTimeout = 120_000;

function describe(name: string, description: string, properties: Record<string, { type: string; description: string }>, required: readonly string[]): IToolDefinition {
	return { name, description, input_schema: { type: 'object', properties, required } };
}

/** Few and short on purpose: a small model reads them with every message. */
const nativeTools: readonly IToolDefinition[] = [
	describe('list_files', 'List the files of the project, without those git ignores.', {
		pattern: { type: 'string', description: 'Optional glob, such as src/**/*.tsx' },
	}, []),
	describe('search', 'Search the text of the files of the project. Returns the matching lines with their file and line number.', {
		query: { type: 'string', description: 'Regular expression to look for' },
		pattern: { type: 'string', description: 'Optional glob of the files to search in' },
	}, ['query']),
	describe('read_file', 'Read a text file. Always read a file before you edit it.', {
		path: { type: 'string', description: 'Path of the file, from the root of the project' },
		start_line: { type: 'number', description: 'Optional first line to read, from 1' },
	}, ['path']),
	describe('edit_file', 'Replace a piece of text in a file. old_text must be copied exactly from the file and appear only once in it.', {
		path: { type: 'string', description: 'Path of the file, from the root of the project' },
		old_text: { type: 'string', description: 'The exact text to replace, with enough lines around it to be unique' },
		new_text: { type: 'string', description: 'The text to put in its place' },
	}, ['path', 'old_text', 'new_text']),
	describe('write_file', 'Create a file, or replace all of its content. To change a part of a file, use edit_file.', {
		path: { type: 'string', description: 'Path of the file, from the root of the project' },
		content: { type: 'string', description: 'The whole content of the file' },
	}, ['path', 'content']),
	describe('run_command', `Run a command in ${process.platform === 'win32' ? 'Windows PowerShell' : 'the shell'}, at the root of the project, and return its output. It must end by itself within two minutes.`, {
		command: { type: 'string', description: 'The command to run' },
	}, ['command']),
];

const toolActions: { readonly [name: string]: ToolAction | undefined } = { list_files: 'list', search: 'search', read_file: 'read', edit_file: 'edit', write_file: 'write', run_command: 'command' };

/** The tools that a mode lets the agent use. */
export function toolsFor(mode: PermissionMode): readonly IToolDefinition[] {
	return nativeTools.filter(({ name }) => isPossible(toolActions[name] ?? 'other', mode));
}

/** A tool the model asked for, ready to be shown, then used. */
export interface IPreparedTool {
	readonly action: ToolAction;
	readonly target: string;
	readonly file?: string;
	readonly diff?: readonly IDiffLine[];
	/** Replaces what the mode says about asking the user first. */
	readonly asks?: boolean;
	/** Returns what to tell the model. */
	run(signal: AbortSignal): Promise<string>;
}

function limit(text: string): string {
	return text.length > maxOutput ? `${text.substring(0, maxOutput)}\n[Cut: ${text.length - maxOutput} more characters]` : text;
}

function run(file: string, args: readonly string[], cwd: string, signal: AbortSignal, timeout: number, maxLength = maxOutput * 4): Promise<{ readonly code: number | null; readonly output: string; readonly timedOut: boolean }> {
	return new Promise((resolve, reject) => {
		const child = spawn(file, args, { cwd, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
		let output = '';
		let timedOut = false;
		const collect = (chunk: string) => {
			if (output.length < maxLength) {
				output += chunk;
			}
		};
		child.stdout.setEncoding('utf8').on('data', collect);
		child.stderr.setEncoding('utf8').on('data', collect);
		const stop = () => killTree(child);
		const timer = setTimeout(() => {
			timedOut = true;
			stop();
		}, timeout);
		const clean = () => {
			clearTimeout(timer);
			signal.removeEventListener('abort', stop);
		};
		signal.addEventListener('abort', stop);
		child.on('error', error => {
			clean();
			reject(error);
		});
		child.on('close', code => {
			clean();
			resolve({ code, output, timedOut });
		});
	});
}

function ripgrep(): string {
	const file = path.join('@vscode', 'ripgrep-universal', 'bin', `${process.platform}-${process.arch}`, process.platform === 'win32' ? 'rg.exe' : 'rg');
	return path.join(vscode.env.appRoot, vscode.env.appRoot.endsWith('app') ? 'node_modules.asar.unpacked' : 'node_modules', file);
}

/** Runs ripgrep on the project; it reads no configuration, which could make it run other programs. */
async function searchProject(args: readonly string[], folder: string, signal: AbortSignal): Promise<string> {
	const { code, output } = await run(ripgrep(), ['--no-config', '--hidden', '--glob', '!.git', ...args], folder, signal, 30_000);
	if (code === 1 || !output.trim()) {
		return 'Nothing was found.';
	}
	const lines = output.trimEnd().split(/\r?\n/).map(line => line.length > 400 ? `${line.substring(0, 400)}…` : line);
	return limit(lines.slice(0, maxResults).join('\n') + (lines.length > maxResults ? `\n[${lines.length - maxResults} more. Be more precise.]` : ''));
}

/** All the files of a project, with slashes, without those git ignores. */
export async function listProjectFiles(folder: string): Promise<string[]> {
	const { output } = await run(ripgrep(), ['--no-config', '--hidden', '--glob', '!.git', '--files'], folder, new AbortController().signal, 15_000, 20_000_000);
	return output.split(/\r?\n/).filter(line => !!line).map(line => line.replace(/\\/g, '/'));
}

async function readText(file: string): Promise<string> {
	const stat = await fs.stat(file).catch(() => undefined);
	if (!stat?.isFile()) {
		throw new Error('This file does not exist. Use list_files to find it.');
	}
	if (stat.size > maxFileSize) {
		throw new Error('This file is too large to be read.');
	}
	const content = await fs.readFile(file);
	if (content.subarray(0, 8000).includes(0)) {
		throw new Error('This is not a text file.');
	}
	return content.toString('utf8');
}

/** What the user is typing in a file must not be lost. */
function checkSaved(file: string): void {
	const uri = vscode.Uri.file(file).toString();
	if (vscode.workspace.textDocuments.some(document => document.isDirty && document.uri.toString() === uri)) {
		throw new Error('The user has changes in this file that are not saved yet. Ask them to save it first.');
	}
}

/** Checks what the model asked for, without doing it yet. Throws what to tell the model when it cannot be done. */
export async function prepareTool(name: string, input: object, folder: string): Promise<IPreparedTool> {
	const values = new Map<string, unknown>(Object.entries(input));
	const text = (key: string, required = true): string => {
		const value = values.get(key);
		if (typeof value === 'string' && (value || !required)) {
			return value;
		}
		if (required) {
			throw new Error(`${key} is missing.`);
		}
		return '';
	};
	const resolveFile = () => path.resolve(folder, text('path'));

	switch (name) {
		case 'list_files': {
			const pattern = text('pattern', false);
			return { action: 'list', target: pattern || '.', file: folder, run: signal => searchProject(['--files', ...(pattern ? [`--glob=${pattern}`] : [])], folder, signal) };
		}
		case 'search': {
			const query = text('query');
			const pattern = text('pattern', false);
			return {
				action: 'search', target: query, file: folder,
				run: signal => searchProject(['--line-number', '--no-heading', '--color=never', '--smart-case', '--max-count=50', ...(pattern ? [`--glob=${pattern}`] : []), `--regexp=${query}`, '.'], folder, signal),
			};
		}
		case 'read_file': {
			const file = resolveFile();
			return {
				action: 'read', target: text('path'), file, run: async () => {
					const lines = (await readText(file)).split(/\r?\n/);
					const start = Math.max(1, Math.floor(Number(values.get('start_line')) || 1));
					const part = lines.slice(start - 1, start - 1 + maxReadLines);
					const last = start - 1 + part.length;
					return limit(part.join('\n')) + (last < lines.length ? `\n[Lines ${start} to ${last} of ${lines.length}. Use start_line to read on.]` : '');
				}
			};
		}
		case 'edit_file': {
			const file = resolveFile();
			const oldText = text('old_text');
			const newText = text('new_text', false);
			const before = await readText(file);
			replaceOnce(before, oldText, newText);
			return {
				action: 'edit', target: text('path'), file, diff: diffLines(oldText, newText), run: async () => {
					checkSaved(file);
					// Read again: the user may have taken minutes to agree.
					await fs.writeFile(file, replaceOnce(await readText(file), oldText, newText));
					return 'The file was changed.';
				}
			};
		}
		case 'write_file': {
			const file = resolveFile();
			const content = text('content', false);
			const exists = await fs.stat(file).then(() => true, () => false);
			const before = exists ? await readText(file) : '';
			return {
				action: 'write', target: text('path'), file, diff: diffLines(before, content), run: async () => {
					checkSaved(file);
					await fs.mkdir(path.dirname(file), { recursive: true });
					await fs.writeFile(file, content);
					return exists ? 'The file was replaced.' : 'The file was created.';
				}
			};
		}
		case 'run_command': {
			const command = text('command');
			return {
				action: 'command', target: command, run: async signal => {
					const windows = process.platform === 'win32';
					const { code, output, timedOut } = await run(
						windows ? 'powershell.exe' : '/bin/sh',
						windows ? ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${command}`] : ['-c', command],
						folder, signal, commandTimeout);
					return `${limit(output.trimEnd()) || '(no output)'}\n[${timedOut ? 'Stopped after two minutes' : `Exit code ${code}`}]`;
				}
			};
		}
		default:
			throw new Error(`There is no tool named ${name}.`);
	}
}
