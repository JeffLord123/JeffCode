/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
/*! PDF.js, Copyright Mozilla Foundation, under the Apache License 2.0: https://www.apache.org/licenses/LICENSE-2.0 */
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import type { TextItem, TextMarkedContent } from 'pdfjs-dist/types/src/display/api';
import * as worker from 'pdfjs-dist/build/pdf.worker.min.mjs';
import type { IDocument, IImage } from '../src/protocol';

/** Loaded on demand, by its own file: it is larger than the rest of the page. */

const maxPages = 200;
/** What the first pages look like is given too, for layouts and scans. */
const maxPictures = 4;
const maxSide = 1400;

// The page may not start workers: PDF.js then runs here, when it finds its worker under this name.
Object.assign(globalThis, { pdfjsWorker: worker });
GlobalWorkerOptions.workerSrc = 'unused';

/** The rest is the structure of the document. */
function hasText(item: TextItem | TextMarkedContent): item is TextItem {
	return typeof (item as TextItem).str === 'string';
}

export async function readPdf(name: string, data: Uint8Array): Promise<IDocument> {
	const task = getDocument({ data, disableAutoFetch: true, enableXfa: false });
	try {
		const pdf = await task.promise;
		const texts: string[] = [];
		const pages: IImage[] = [];
		for (let number = 1; number <= Math.min(pdf.numPages, maxPages); number++) {
			const page = await pdf.getPage(number);
			let text = '';
			for (const item of (await page.getTextContent()).items) {
				if (hasText(item)) {
					text += item.str + (item.hasEOL ? '\n' : '');
				}
			}
			if (text.trim()) {
				texts.push(`[Page ${number}]\n${text.trim()}`);
			}
			if (number <= maxPictures) {
				const size = page.getViewport({ scale: 1 });
				const viewport = page.getViewport({ scale: Math.min(3, maxSide / Math.max(size.width, size.height)) });
				const canvas = document.createElement('canvas');
				canvas.width = Math.round(viewport.width);
				canvas.height = Math.round(viewport.height);
				await page.render({ canvas, viewport }).promise;
				pages.push({ mediaType: 'image/jpeg', data: canvas.toDataURL('image/jpeg', 0.85).split(',')[1], name: `${name} · ${number}` });
			}
			page.cleanup();
		}
		return { name, text: texts.join('\n\n'), pages };
	} finally {
		await task.destroy();
	}
}
