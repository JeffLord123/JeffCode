/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { execFile } from 'child_process';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { listProjectFiles } from './nativeTools';
import { encodePng, findPreview, readPsd } from './pictureFormats';
import { findMentions } from './mentions';
import { IDocument, IDroppedFile, IImage } from './protocol';

/** The same as in the page of the panel. */
const maxSide = 1568;
const maxFileSize = 200_000_000;
/** A longer file that is mentioned is left for the agent to read by parts. */
const maxMentionSize = 60_000;

/** Pictures the page of the panel can show by itself. */
const pageTypes: { readonly [extension: string]: string | undefined } = {
	'.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.jfif': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
	'.svg': 'image/svg+xml', '.avif': 'image/avif', '.bmp': 'image/bmp', '.ico': 'image/x-icon', '.apng': 'image/png',
};
/** Pictures that are converted first, by the system or here. */
const convertedTypes = new Set([
	'.heic', '.heif', '.tif', '.tiff', '.psd', '.psb', '.jxr', '.wdp', '.dds', '.jp2',
	'.dng', '.cr2', '.cr3', '.crw', '.nef', '.nrw', '.arw', '.srf', '.sr2', '.raf', '.orf', '.rw2', '.pef', '.srw', '.x3f', '.3fr', '.iiq', '.insp',
]);

function isPhotoshop(name: string): boolean {
	return /\.ps[db]$/i.test(name);
}

/** Uses the codecs of Windows, which know the photos of phones and of most cameras. */
const windowsScript = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationCore
$source = [IO.File]::OpenRead($env:JEFFCODE_PICTURE)
$frame = [Windows.Media.Imaging.BitmapDecoder]::Create($source, 'DelayCreation', 'None').Frames[0]
$orientation = 1
try { $orientation = [int]$frame.Metadata.GetQuery('System.Photo.Orientation') } catch { }
$scale = [Math]::Min(1.0, ${maxSide} / [Math]::Max($frame.PixelWidth, $frame.PixelHeight))
$transform = New-Object Windows.Media.TransformGroup
$transform.Children.Add((New-Object Windows.Media.ScaleTransform $scale, $scale))
$angle = @{ 3 = 180; 6 = 90; 8 = 270 }[$orientation]
if ($angle) { $transform.Children.Add((New-Object Windows.Media.RotateTransform $angle)) }
$picture = New-Object Windows.Media.Imaging.TransformedBitmap $frame, $transform
$picture = New-Object Windows.Media.Imaging.FormatConvertedBitmap $picture, ([Windows.Media.PixelFormats]::Bgr24), $null, 0
$encoder = New-Object Windows.Media.Imaging.JpegBitmapEncoder
$encoder.QualityLevel = 90
$encoder.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($picture))
$target = [IO.File]::Create($env:JEFFCODE_RESULT)
$encoder.Save($target)
$target.Close()
`;

async function convertWithSystem(file: string): Promise<Buffer | undefined> {
	const target = path.join(os.tmpdir(), `jeffcode-${randomUUID()}.jpg`);
	const [program, args] = process.platform === 'win32'
		? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Sta', '-EncodedCommand', Buffer.from(windowsScript, 'utf16le').toString('base64')]]
		: ['/usr/bin/sips', ['-s', 'format', 'jpeg', '-Z', String(maxSide), file, '--out', target]];
	try {
		await new Promise<void>((resolve, reject) => execFile(program, args, {
			timeout: 60_000, windowsHide: true, env: { ...process.env, JEFFCODE_PICTURE: file, JEFFCODE_RESULT: target },
		}, error => error ? reject(error) : resolve()));
		return await fs.readFile(target);
	} catch {
		return undefined; // This system does not know the format.
	} finally {
		await fs.rm(target, { force: true });
	}
}

/** Makes a picture that the page and the models can read. */
async function convertPicture(file: string): Promise<IImage | undefined> {
	const name = path.basename(file);
	if (isPhotoshop(file)) {
		const pixels = readPsd(await fs.readFile(file), maxSide);
		return pixels && { mediaType: 'image/png', data: encodePng(pixels).toString('base64'), name };
	}
	const picture = await convertWithSystem(file) ?? findPreview(await fs.readFile(file));
	return picture && { mediaType: 'image/jpeg', data: picture.toString('base64'), name };
}

/** Converts a picture dropped from outside of JeffCode, whose place is not known. */
export async function convertDropped(name: string, data: Uint8Array): Promise<IImage | undefined> {
	const extension = path.extname(name).toLowerCase();
	if (!convertedTypes.has(extension) || data.byteLength > maxFileSize) {
		return undefined;
	}
	const file = path.join(os.tmpdir(), `jeffcode-${randomUUID()}${extension}`);
	try {
		await fs.writeFile(file, data);
		const image = await convertPicture(file);
		return image && { ...image, name };
	} catch {
		return undefined;
	} finally {
		await fs.rm(file, { force: true });
	}
}

export interface IDroppedFiles {
	readonly images: readonly IImage[];
	/** Files the page reads itself, such as a PDF. */
	readonly files: readonly IDroppedFile[];
	/** Paths of the files of the project, which the agent can read. */
	readonly paths: readonly string[];
	/** Names of the files that could not be used. */
	readonly refused: readonly string[];
}

/** Files dragged from the explorer come as addresses, which the page cannot read. */
export async function readDropped(uris: readonly string[], folder: string | undefined): Promise<IDroppedFiles> {
	const images: IImage[] = [];
	const files: IDroppedFile[] = [];
	const paths: string[] = [];
	const refused: string[] = [];
	for (const uri of uris.map(text => vscode.Uri.parse(text)).filter(uri => uri.scheme === 'file').slice(0, 20)) {
		const file = uri.fsPath;
		const name = path.basename(file);
		const extension = path.extname(file).toLowerCase();
		const relative = folder && path.relative(folder, file).replace(/\\/g, '/');
		try {
			const stat = await fs.stat(file);
			if (stat.isFile() && stat.size <= maxFileSize && pageTypes[extension]) {
				images.push({ mediaType: pageTypes[extension], data: (await fs.readFile(file)).toString('base64'), name });
			} else if (stat.isFile() && stat.size <= maxFileSize && convertedTypes.has(extension)) {
				const image = await convertPicture(file);
				if (image) {
					images.push(image);
				} else {
					refused.push(name);
				}
			} else if (relative && !relative.startsWith('..') && !path.isAbsolute(relative) && extension !== '.pdf') {
				paths.push(stat.isDirectory() ? `${relative}/` : relative);
			} else if (stat.isFile() && stat.size <= maxFileSize) {
				files.push({ name, data: new Uint8Array(await fs.readFile(file)) });
			} else {
				refused.push(name);
			}
		} catch {
			refused.push(name);
		}
	}
	return { images, files, paths, refused };
}

/** The files of a project, kept a few seconds: they are asked for at each letter that is typed. */
export class ProjectFiles {

	private _folder: string | undefined;
	private _files: Promise<string[]> | undefined;
	private _date = 0;

	list(folder: string): Promise<string[]> {
		if (this._folder !== folder || Date.now() - this._date > 15_000) {
			this._folder = folder;
			this._date = Date.now();
			this._files = listProjectFiles(folder).catch(() => []);
		}
		return this._files!;
	}
}

function wrap(tag: string, name: string, text: string): string {
	return `<${tag} name="${name.replace(/"/g, '\'')}">\n${text}\n</${tag}>`;
}

/**
 * What the model reads: the documents and the files mentioned with `@`, then the message. They take
 * half of what the model can keep in mind at most.
 */
export async function createPrompt(text: string, documents: readonly IDocument[], folder: string | undefined, contextLength: number): Promise<string> {
	let room = contextLength * 3 / 2;
	const parts: string[] = [];
	const add = (tag: string, name: string, content: string) => {
		const kept = content.substring(0, Math.max(0, room));
		room -= kept.length;
		parts.push(wrap(tag, name, kept.length < content.length ? `${kept}\n[Cut: the rest does not fit.]` : kept));
	};
	if (documents.length) {
		parts.push('The user gives you these documents. All of their text is here, there is no file to read.');
	}
	for (const document of documents) {
		add('document', document.name, document.text || '[No text in it, only pictures.]');
	}
	for (const mention of folder ? findMentions(text) : []) {
		const file = path.resolve(folder!, mention);
		const relative = path.relative(await fs.realpath(folder!), await fs.realpath(file).catch(() => file));
		if (relative.startsWith('..') || path.isAbsolute(relative)) {
			continue; // Outside of the project: the agent asks first.
		}
		const stat = await fs.stat(file).catch(() => undefined);
		if (stat?.isFile() && stat.size <= Math.min(maxMentionSize, room)) {
			const content = await fs.readFile(file);
			if (!content.includes(0)) {
				add('file', mention, content.toString('utf8'));
			}
		}
	}
	return [...parts, text].filter(part => !!part).join('\n\n');
}
