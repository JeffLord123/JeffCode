/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runLms } from './lmStudio';

/** Some models come with a large table of words for each of their layers. It stays in the memory of the computer, even when the whole model is on the graphics card. */
const layerTable = 'per_layer_token_embd.weight';
const firstRead = 64 * 1024;
/** The start of a file holds the vocabulary: some dozens of megabytes at most. */
const maxRead = 128 * 1024 * 1024;
const defaultAlignment = 32;
const stringType = 8;
const arrayType = 9;
/** The size of the values of a GGUF file, by type. */
const valueSizes: readonly (number | undefined)[] = [1, 1, 2, 2, 4, 4, 4, 1, undefined, undefined, 8, 8, 8];

/**
 * The size of the table of a GGUF file, 0 when it has none.
 * @param start the start of the file. Throws a `RangeError` when it is too short.
 */
export function readTableSize(start: Buffer, fileSize: number): number {
	let position = 0;
	const skip = (size: number) => {
		position += size;
		if (position > start.length) {
			throw new RangeError('More of the file is needed.');
		}
		return position - size;
	};
	const readInt = () => start.readUInt32LE(skip(4));
	const readLong = () => Number(start.readBigUInt64LE(skip(8)));
	const readString = () => {
		const length = readLong();
		const at = skip(length);
		return start.toString('utf8', at, at + length);
	};
	const skipValue = (type: number) => {
		if (type === stringType) {
			skip(readLong());
		} else if (type === arrayType) {
			const itemType = readInt();
			const count = readLong();
			const size = valueSizes[itemType];
			if (size) {
				skip(size * count);
			} else {
				for (let i = 0; i < count; i++) {
					skipValue(itemType);
				}
			}
		} else {
			const size = valueSizes[type];
			if (!size) {
				throw new Error('This file is not known.');
			}
			skip(size);
		}
	};

	if (start.toString('latin1', 0, skip(4) + 4) !== 'GGUF' || readInt() < 2) {
		return 0;
	}
	const tensorCount = readLong();
	const valueCount = readLong();
	let alignment = defaultAlignment;
	for (let i = 0; i < valueCount; i++) {
		const key = readString();
		const type = readInt();
		if (key === 'general.alignment') {
			alignment = readInt();
		} else {
			skipValue(type);
		}
	}
	const offsets: number[] = [];
	let table: number | undefined;
	for (let i = 0; i < tensorCount; i++) {
		const name = readString();
		skip(readInt() * 8 + 4);
		const offset = readLong();
		offsets.push(offset);
		if (name === layerTable) {
			table = offset;
		}
	}
	if (table === undefined) {
		return 0;
	}
	// It ends where the next one starts, or with the file.
	const end = fileSize - Math.ceil(position / alignment) * alignment;
	return Math.max(0, offsets.reduce((next, offset) => offset > table ? Math.min(next, offset) : next, end) - table);
}

async function readFileTable(file: string): Promise<number> {
	const handle = await fs.open(file);
	try {
		const { size } = await handle.stat();
		for (let length = firstRead; ; length *= 8) {
			const start = Buffer.alloc(Math.min(length, size, maxRead));
			await handle.read(start, 0, start.length, 0);
			try {
				return readTableSize(start, size);
			} catch (error) {
				if (!(error instanceof RangeError) || start.length < length) {
					throw error;
				}
			}
		}
	} finally {
		await handle.close();
	}
}

/** All the parts of a model that is cut in several files, from the name of the first one. */
export function modelParts(file: string): string[] {
	const count = Number(/-00001-of-(?<count>\d{5})\.gguf$/i.exec(file)?.groups?.count ?? 1);
	return count === 1 ? [file] : Array.from({ length: count }, (_, index) => file.replace(/-00001-of-(?=\d{5}\.gguf$)/i, `-${String(index + 1).padStart(5, '0')}-of-`));
}

async function modelsFolder(): Promise<string> {
	const home = path.join(os.homedir(), '.lmstudio');
	try {
		const { downloadsFolder } = JSON.parse(await fs.readFile(path.join(home, 'settings.json'), 'utf8')) as { readonly downloadsFolder?: string };
		return downloadsFolder || path.join(home, 'models');
	} catch {
		return path.join(home, 'models');
	}
}

/** What a model always keeps out of the graphics card, in bytes, which LM Studio does not tell apart. 0 when it is not known. */
export async function readTableOutsideCard(key: string): Promise<number> {
	try {
		const models = JSON.parse((await runLms(['ls', '--json'], 20_000)).trim()) as readonly { readonly modelKey: string; readonly path: string }[];
		const file = models.find(({ modelKey }) => modelKey === key)?.path;
		if (!file || !/\.gguf$/i.test(file)) {
			return 0;
		}
		const folder = await modelsFolder();
		const sizes = await Promise.all(modelParts(file).map(part => readFileTable(path.join(folder, part))));
		return sizes.reduce((sum, size) => sum + size, 0);
	} catch {
		return 0;
	}
}
