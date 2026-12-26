/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ChildProcess, execFile, spawn } from 'child_process';
import { createHash, randomBytes } from 'crypto';
import { createWriteStream, promises as fs } from 'fs';
import * as http from 'http';
import { AddressInfo, createServer } from 'net';
import * as os from 'os';
import * as path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { promisify } from 'util';
import * as vscode from 'vscode';

const host = '127.0.0.1';
/** The memory of the speech model is freed after this time without dictation. */
const idleTimeout = 10 * 60_000;
const startTimeout = 30_000;
/** Words of the trade, which the model would otherwise write as common words. */
const vocabulary = 'JeffCode, Claude Code, LM Studio, Figma, React, Tailwind, TypeScript, CSS, commit.';

interface IDownload {
	readonly name: string;
	readonly url: string;
	readonly size: number;
	readonly sha256: string;
}

const speechModel: IDownload = {
	name: 'ggml-large-v3-turbo-q5_0.bin',
	url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin',
	size: 574_041_195,
	sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2',
};

/** Finds where someone speaks: the speech model invents sentences when it is given silence. */
const voiceModel: IDownload = {
	name: 'ggml-silero-v5.1.2.bin',
	url: 'https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v5.1.2.bin',
	size: 885_098,
	sha256: '29940d98d42b91fbd05ce489f3ecf7c72f0a42f027e4875919a28fb4c04ea2cf',
};

const windowsProgram: IDownload = {
	name: 'whisper-b5907-x64.zip',
	url: 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip',
	size: 9_200_000,
	sha256: 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b',
};

/** The program is not published for macOS: these are the places where Homebrew installs it. */
const macPrograms = ['/opt/homebrew/bin/whisper-server', '/usr/local/bin/whisper-server'];

function exists(file: string): Promise<boolean> {
	return fs.stat(file).then(stat => stat.isFile(), () => false);
}

/** Downloads a file, and only keeps it when it is the expected one. */
async function download(file: IDownload, target: string, onProgress: (bytes: number) => void, signal: AbortSignal): Promise<void> {
	const partial = `${target}.${process.pid}.part`;
	try {
		const response = await fetch(file.url, { signal });
		if (!response.ok || !response.body) {
			throw new Error(`HTTP ${response.status}`);
		}
		const hash = createHash('sha256');
		await pipeline(Readable.fromWeb(response.body as import('stream/web').ReadableStream), async function* (source: AsyncIterable<Buffer>) {
			for await (const chunk of source) {
				hash.update(chunk);
				onProgress(chunk.length);
				yield chunk;
			}
		}, createWriteStream(partial), { signal });
		if (hash.digest('hex') !== file.sha256) {
			throw new Error(vscode.l10n.t("The downloaded file is not the expected one."));
		}
		await fs.rename(partial, target);
	} finally {
		await fs.rm(partial, { force: true });
	}
}

function findFreePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.once('error', reject);
		server.listen(0, host, () => {
			const { port } = server.address() as AddressInfo;
			server.close(() => resolve(port));
		});
	});
}

interface IRunningServer {
	readonly process: ChildProcess;
	readonly url: URL;
}

/**
 * Turns speech into text on this computer, with Whisper. It runs on the processor, to leave the
 * graphics card to the agent. The sound is never written to the disk nor sent anywhere else.
 */
export class Dictation {

	private _server: Promise<IRunningServer> | undefined;
	private _language = '';
	private _idleTimer: NodeJS.Timeout | undefined;
	private _installing: Promise<boolean> | undefined;

	constructor(private readonly _directory: string) { }

	/** Offers to download what is missing. Returns whether everything is there. */
	install(): Promise<boolean> {
		this._installing ??= this._install().finally(() => this._installing = undefined);
		return this._installing;
	}

	/** Starts the server ahead of time, while the user speaks. */
	warmUp(language: string): void {
		this._getServer(language).catch(() => { /* `transcribe` tries again and tells why. */ });
	}

	/**
	 * @param recording a WAV file, 16 kHz mono.
	 * @param language the one that is spoken, or `auto`. With a wrong one, Whisper may translate.
	 */
	async transcribe(recording: Buffer, language: string): Promise<string> {
		const { url } = await this._getServer(language);
		this._restartIdleTimer();
		const text = await postRecording(url, recording);
		this._restartIdleTimer();
		return text.replace(/\s*\n\s*/g, ' ').trim();
	}

	dispose(): void {
		clearTimeout(this._idleTimer);
		this._server?.then(server => server.process.kill(), () => { /* It never started. */ });
		this._server = undefined;
	}

	private get _program(): string {
		return path.join(this._directory, 'Release', 'whisper-server.exe');
	}

	private async _findProgram(): Promise<string | undefined> {
		for (const file of process.platform === 'win32' ? [this._program] : macPrograms) {
			if (await exists(file)) {
				return file;
			}
		}
		return undefined;
	}

	private async _install(): Promise<boolean> {
		const program = await this._findProgram();
		if (!program && process.platform !== 'win32') {
			void vscode.window.showWarningMessage(vscode.l10n.t("Dictation needs Whisper. Install it with \"brew install whisper-cpp\" in a terminal, then try again."));
			return false;
		}
		const missing: IDownload[] = program ? [] : [windowsProgram];
		for (const model of [voiceModel, speechModel]) {
			if (!await exists(path.join(this._directory, model.name))) {
				missing.push(model);
			}
		}
		if (!missing.length) {
			return true;
		}
		const total = missing.reduce((sum, file) => sum + file.size, 0);
		const accept = vscode.l10n.t("Download");
		const choice = await vscode.window.showInformationMessage(vscode.l10n.t("Set up dictation?"), {
			modal: true,
			detail: vscode.l10n.t("JeffCode downloads a speech model once ({0} MB). Your voice then stays on this computer.", Math.round(total / 1e6)),
		}, accept);
		if (choice !== accept) {
			return false;
		}
		return vscode.window.withProgress({
			location: vscode.ProgressLocation.Notification, title: vscode.l10n.t("Downloading dictation"), cancellable: true,
		}, async (progress, token) => {
			const abort = new AbortController();
			token.onCancellationRequested(() => abort.abort());
			try {
				await fs.mkdir(this._directory, { recursive: true });
				let received = 0;
				let shown = 0;
				for (const file of missing) {
					const target = path.join(this._directory, file.name);
					await download(file, target, bytes => {
						received += bytes;
						const percent = Math.min(100, Math.floor(received / total * 100));
						if (percent > shown) {
							progress.report({ increment: percent - shown, message: `${percent}%` });
							shown = percent;
						}
					}, abort.signal);
					if (file === windowsProgram) {
						// The one of Windows, which reads zip files; another `tar` could come first on the path.
						const tar = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
						await promisify(execFile)(tar, ['-xf', target, '-C', this._directory], { windowsHide: true });
						await fs.rm(target, { force: true });
					}
				}
				return true;
			} catch (error) {
				if (!token.isCancellationRequested) {
					void vscode.window.showErrorMessage(vscode.l10n.t("Dictation could not be downloaded: {0}", error instanceof Error ? error.message : String(error)));
				}
				return false;
			}
		});
	}

	private _getServer(language: string): Promise<IRunningServer> {
		if (this._language !== language) {
			this.dispose();
			this._language = language;
		}
		if (!this._server) {
			const starting = this._startServer(language);
			this._server = starting;
			starting.then(server => server.process.once('exit', () => {
				if (this._server === starting) {
					this._server = undefined;
				}
			}), () => this._server = undefined);
		}
		return this._server;
	}

	private async _startServer(language: string): Promise<IRunningServer> {
		const program = await this._findProgram();
		if (!program) {
			throw new Error(vscode.l10n.t("Whisper was not found."));
		}
		const port = await findFreePort();
		// Pages open in a browser could reach the port, not guess the address.
		const route = `/${randomBytes(24).toString('hex')}`;
		const threads = Math.max(2, Math.min(16, Math.floor(os.cpus().length / 2)));
		const child = spawn(program, [
			'--model', path.join(this._directory, speechModel.name), '--vad', '--vad-model', path.join(this._directory, voiceModel.name),
			'--host', host, '--port', String(port), '--inference-path', route, '--threads', String(threads),
			'--language', language, '--suppress-nst', '--prompt', vocabulary,
		], { cwd: this._directory, windowsHide: true, stdio: 'ignore' });
		let failure: Error | undefined;
		child.once('error', error => failure = error);
		child.once('exit', code => failure ??= new Error(vscode.l10n.t("Whisper stopped (code {0}).", String(code))));
		const url = new URL(route, `http://${host}:${port}`);
		const deadline = Date.now() + startTimeout;
		while (!await answers(url)) {
			if (failure || Date.now() > deadline) {
				child.kill();
				throw failure ?? new Error(vscode.l10n.t("Whisper took too long to start."));
			}
			await new Promise(resolve => setTimeout(resolve, 100));
		}
		this._restartIdleTimer();
		return { process: child, url };
	}

	private _restartIdleTimer(): void {
		clearTimeout(this._idleTimer);
		this._idleTimer = setTimeout(() => this.dispose(), idleTimeout);
	}
}

function answers(url: URL): Promise<boolean> {
	return new Promise(resolve => {
		const request = http.get(new URL('/', url), response => {
			response.resume();
			resolve(true);
		});
		request.on('error', () => resolve(false));
	});
}

function postRecording(url: URL, recording: Buffer): Promise<string> {
	const boundary = `jeffcode-${randomBytes(12).toString('hex')}`;
	const body = Buffer.concat([
		Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="response_format"\r\n\r\njson\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="speech.wav"\r\nContent-Type: audio/wav\r\n\r\n`),
		recording,
		Buffer.from(`\r\n--${boundary}--\r\n`),
	]);
	return new Promise((resolve, reject) => {
		const request = http.request(url, { method: 'POST', headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, 'content-length': body.length } }, response => {
			let text = '';
			response.setEncoding('utf8').on('data', chunk => text += chunk);
			response.on('error', reject);
			response.on('end', () => {
				try {
					const answer = JSON.parse(text) as { readonly text?: string; readonly error?: string };
					if (typeof answer.text !== 'string') {
						throw new Error(answer.error ?? `HTTP ${response.statusCode}`);
					}
					resolve(answer.text);
				} catch (error) {
					reject(error);
				}
			});
		});
		request.on('error', reject);
		request.end(body);
	});
}
