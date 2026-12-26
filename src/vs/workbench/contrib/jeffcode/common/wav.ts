/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Makes a WAV file, 16 bits mono, of what a microphone recorded. */
export function encodeWav(chunks: readonly Float32Array[], sampleRate: number): Uint8Array {
	const count = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
	const bytes = new Uint8Array(44 + count * 2);
	const view = new DataView(bytes.buffer);
	const writeText = (offset: number, text: string) => {
		for (let i = 0; i < text.length; i++) {
			view.setUint8(offset + i, text.charCodeAt(i));
		}
	};
	writeText(0, 'RIFF');
	view.setUint32(4, 36 + count * 2, true);
	writeText(8, 'WAVEfmt ');
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true); // PCM
	view.setUint16(22, 1, true); // Mono
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * 2, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	writeText(36, 'data');
	view.setUint32(40, count * 2, true);
	let offset = 44;
	for (const chunk of chunks) {
		for (const sample of chunk) {
			view.setInt16(offset, Math.max(-1, Math.min(1, sample)) * 0x7FFF, true);
			offset += 2;
		}
	}
	return bytes;
}
