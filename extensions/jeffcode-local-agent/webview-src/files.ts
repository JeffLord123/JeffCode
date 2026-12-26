/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import type { IDocument, IDroppedFile, IImage } from '../src/protocol';
import { readImage } from './images';

const maxTextSize = 2_000_000;

/** What a file given by the user turned out to be. */
export type ReadFile =
	| { readonly kind: 'image'; readonly image: IImage }
	| { readonly kind: 'document'; readonly document: IDocument }
	/** Not known here: the extension may be able to convert it. */
	| { readonly kind: 'unknown'; readonly file: IDroppedFile };

function isText(bytes: Uint8Array): boolean {
	return !bytes.subarray(0, 8000).includes(0);
}

async function readPdf(name: string, bytes: Uint8Array): Promise<IDocument> {
	const url = document.body.dataset.pdf!;
	// eslint-disable-next-line no-restricted-syntax -- a file of its own, larger than the rest of the page
	const pdf: typeof import('./pdf') = await import(url);
	return pdf.readPdf(name, bytes);
}

export async function readFile(file: File): Promise<ReadFile> {
	if (file.type !== 'application/pdf' && !/\.(?:pdf|txt|md|html?|xml|json|csv)$/i.test(file.name)) {
		try {
			return { kind: 'image', image: { ...await readImage(file), name: file.name } };
		} catch {
			// Not a picture the browser knows.
		}
	}
	const bytes = new Uint8Array(await file.arrayBuffer());
	if (new TextDecoder('latin1').decode(bytes.subarray(0, 1024)).includes('%PDF-')) {
		return { kind: 'document', document: await readPdf(file.name, bytes) };
	}
	if (bytes.length && bytes.length <= maxTextSize && isText(bytes)) {
		return { kind: 'document', document: { name: file.name, text: new TextDecoder().decode(bytes), pages: [] } };
	}
	return { kind: 'unknown', file: { name: file.name, data: bytes } };
}
