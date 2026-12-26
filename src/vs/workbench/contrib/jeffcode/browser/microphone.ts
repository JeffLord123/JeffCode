/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../base/browser/window.js';
import { encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { createPcmCaptureNode } from '../../chat/browser/pcmCaptureWorklet.js';
import { encodeWav } from '../common/wav.js';

/** What speech recognition expects. */
const SAMPLE_RATE = 16_000;
const CHUNK_SIZE = 1600;
/** A shorter recording is a click by mistake. */
const MIN_SECONDS = 0.35;
/** A microphone that was forgotten stops taking memory. */
const MAX_SECONDS = 600;

interface IRecording extends DisposableStore {
	/** Returns what was recorded until now. */
	finish(): Promise<readonly Float32Array[]>;
}

async function record(): Promise<IRecording> {
	const store = new DisposableStore();
	try {
		const stream = await mainWindow.navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: true } });
		store.add(toDisposable(() => stream.getTracks().forEach(track => track.stop())));
		const context = new mainWindow.AudioContext({ sampleRate: SAMPLE_RATE });
		store.add(toDisposable(() => void context.close()));
		const chunks: Float32Array[] = [];
		const { node, flush } = await createPcmCaptureNode(mainWindow, context, CHUNK_SIZE, samples => {
			if (chunks.length * CHUNK_SIZE < MAX_SECONDS * SAMPLE_RATE) {
				chunks.push(samples);
			}
		});
		const source = context.createMediaStreamSource(stream);
		source.connect(node);
		node.connect(context.destination); // Silent: it only makes the browser run the node.
		store.add(toDisposable(() => {
			source.disconnect();
			node.disconnect();
			node.port.onmessage = null;
		}));
		await context.resume();
		return Object.assign(store, {
			finish: async () => {
				await flush();
				return chunks;
			}
		});
	} catch (error) {
		store.dispose();
		throw error;
	}
}

/**
 * Lets the Local Agent panel record the voice of the user: a webview cannot use the microphone, the
 * workbench can. The microphone is only open between the start and the stop, and the sound only
 * goes to the extension of the panel, which turns it into text on this computer.
 */
export class MicrophoneContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.jeffcode.microphone';

	private readonly _recording = this._register(new MutableDisposable<IRecording>());

	constructor() {
		super();
		this._register(CommandsRegistry.registerCommand('_jeffcode.microphone.start', async () => {
			this._recording.value = await record();
		}));
		this._register(CommandsRegistry.registerCommand('_jeffcode.microphone.stop', () => this._stop()));
		this._register(CommandsRegistry.registerCommand('_jeffcode.microphone.cancel', () => this._recording.clear()));
	}

	/** Returns a WAV file in base64, or `undefined` when nothing was recorded. */
	private async _stop(): Promise<string | undefined> {
		const chunks = await this._recording.value?.finish();
		this._recording.clear();
		const count = chunks?.reduce((sum, chunk) => sum + chunk.length, 0) ?? 0;
		return chunks && count >= MIN_SECONDS * SAMPLE_RATE ? encodeBase64(VSBuffer.wrap(encodeWav(chunks, SAMPLE_RATE))) : undefined;
	}
}
