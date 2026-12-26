/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { crc32, deflateSync } from 'zlib';

/** Pixels in RGB, one byte each. */
export interface IPixels {
	readonly width: number;
	readonly height: number;
	readonly data: Buffer;
}

const enum PsdMode { Grayscale = 1, Rgb = 3, Cmyk = 4 }

/** Expands a line of a Photoshop file; returns how many bytes were written. */
function unpackBits(source: Buffer, start: number, end: number, target: Buffer): void {
	let read = start;
	let write = 0;
	while (read < end && write < target.length) {
		const count = source.readInt8(read++);
		if (count >= 0) {
			write += source.copy(target, write, read, Math.min(end, read + count + 1));
			read += count + 1;
		} else if (count !== -128) {
			target.fill(source[read++], write, write + 1 - count);
			write += 1 - count;
		}
	}
}

/**
 * Reads the flattened picture Photoshop saves with its layers (PSD and PSB), reduced to `maxSide`.
 * Returns `undefined` for the kinds of files it does not know.
 */
export function readPsd(file: Buffer, maxSide: number): IPixels | undefined {
	if (file.toString('latin1', 0, 4) !== '8BPS') {
		return undefined;
	}
	const large = file.readUInt16BE(4) === 2;
	const channels = file.readUInt16BE(12);
	const sourceHeight = file.readUInt32BE(14);
	const sourceWidth = file.readUInt32BE(18);
	const depth = file.readUInt16BE(22);
	const mode = file.readUInt16BE(24);
	const used = mode === PsdMode.Grayscale ? 1 : mode === PsdMode.Rgb ? 3 : mode === PsdMode.Cmyk ? 4 : 0;
	if (!used || channels < used || (depth !== 8 && depth !== 16) || !sourceWidth || !sourceHeight) {
		return undefined;
	}
	let offset = 26;
	offset += 4 + file.readUInt32BE(offset); // Colors
	offset += 4 + file.readUInt32BE(offset); // Resources
	offset += large ? 8 + Number(file.readBigUInt64BE(offset)) : 4 + file.readUInt32BE(offset); // Layers
	const compression = file.readUInt16BE(offset);
	offset += 2;
	if (compression > 1) {
		return undefined;
	}
	const bytes = depth / 8;
	const lineSize = sourceWidth * bytes;
	const counts = offset;
	const countSize = large ? 4 : 2;
	if (compression) {
		offset += channels * sourceHeight * countSize;
	}

	const scale = Math.min(1, maxSide / Math.max(sourceWidth, sourceHeight));
	const width = Math.max(1, Math.round(sourceWidth * scale));
	const height = Math.max(1, Math.round(sourceHeight * scale));
	const planes = Array.from({ length: used }, () => Buffer.alloc(width * height));
	const line = Buffer.alloc(lineSize);
	for (let channel = 0; channel < used; channel++) {
		let targetRow = 0;
		for (let row = 0; row < sourceHeight; row++) {
			const countOffset = counts + (channel * sourceHeight + row) * countSize;
			const size = compression ? large ? file.readUInt32BE(countOffset) : file.readUInt16BE(countOffset) : lineSize;
			if (targetRow < height && row === Math.floor((targetRow + 0.5) * sourceHeight / height)) {
				if (compression) {
					unpackBits(file, offset, offset + size, line);
				} else {
					file.copy(line, 0, offset, offset + size);
				}
				for (let column = 0; column < width; column++) {
					planes[channel][targetRow * width + column] = line[Math.floor((column + 0.5) * sourceWidth / width) * bytes];
				}
				targetRow++;
			}
			offset += size;
		}
	}
	const data = Buffer.alloc(width * height * 3);
	for (let i = 0; i < width * height; i++) {
		for (let color = 0; color < 3; color++) {
			data[i * 3 + color] = mode === PsdMode.Cmyk ? planes[color][i] * planes[3][i] / 255 : planes[mode === PsdMode.Grayscale ? 0 : color][i];
		}
	}
	return { width, height, data };
}

export function encodePng({ width, height, data }: IPixels): Buffer {
	const chunk = (name: string, content: Buffer) => {
		const body = Buffer.concat([Buffer.from(name, 'latin1'), content]);
		const result = Buffer.alloc(body.length + 8);
		result.writeUInt32BE(content.length, 0);
		body.copy(result, 4);
		result.writeUInt32BE(crc32(body), body.length + 4);
		return result;
	};
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header.set([8, 2, 0, 0, 0], 8);
	const lines = Buffer.alloc((width * 3 + 1) * height);
	for (let row = 0; row < height; row++) {
		data.copy(lines, row * (width * 3 + 1) + 1, row * width * 3, (row + 1) * width * 3);
	}
	return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', header), chunk('IDAT', deflateSync(lines)), chunk('IEND', Buffer.alloc(0))]);
}

/** The end of a JPEG and its size in pixels, or `undefined` when this is not one a browser can show. */
function measureJpeg(file: Buffer, start: number): { readonly end: number; readonly pixels: number } | undefined {
	let offset = start + 2;
	let pixels = 0;
	while (offset + 4 <= file.length) {
		if (file[offset] !== 0xFF) {
			return undefined;
		}
		const marker = file[offset + 1];
		if (marker === 0xFF) {
			offset++;
			continue;
		}
		if (marker === 0xC3) {
			return undefined; // Lossless: the raw picture itself.
		}
		if (marker >= 0xC0 && marker <= 0xC2) {
			pixels = file.readUInt16BE(offset + 5) * file.readUInt16BE(offset + 7);
		}
		offset += 2 + file.readUInt16BE(offset + 2);
		if (marker === 0xDA) {
			for (let end = file.indexOf(0xFF, offset); end >= 0 && end + 1 < file.length; end = file.indexOf(0xFF, end + 1)) {
				const next = file[end + 1];
				if (next === 0xD9) {
					return pixels ? { end: end + 2, pixels } : undefined;
				}
				if (next !== 0 && next !== 0xFF && (next < 0xD0 || next > 0xD7)) {
					offset = end; // Another part of a progressive picture.
					break;
				}
			}
			if (file[offset] !== 0xFF) {
				return undefined;
			}
		}
	}
	return undefined;
}

/** The largest preview a camera saved in a raw file. */
export function findPreview(file: Buffer): Buffer | undefined {
	const signature = Buffer.from([0xFF, 0xD8, 0xFF]);
	let best: { readonly start: number; readonly end: number; readonly pixels: number } | undefined;
	for (let start = file.indexOf(signature); start >= 0;) {
		const size = measureJpeg(file, start);
		if (size && size.pixels > (best?.pixels ?? 0)) {
			best = { start, ...size };
		}
		start = file.indexOf(signature, size?.end ?? start + 3);
	}
	return best && file.subarray(best.start, best.end);
}
