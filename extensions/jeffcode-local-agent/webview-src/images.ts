/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IImage } from '../src/protocol';

/** Models see pictures at about this size: a larger one is slower and shows them nothing more. */
const maxSide = 1568;

function load(url: string): Promise<HTMLImageElement> {
	return new Promise((resolve, reject) => {
		const image = new Image();
		image.onload = () => resolve(image);
		image.onerror = () => reject(new Error('Not a picture'));
		image.src = url;
	});
}

/** Reads a picture of any format the browser knows, reduced when it is large. */
export async function readImage(file: Blob): Promise<IImage> {
	const url = URL.createObjectURL(file);
	try {
		const image = await load(url);
		const width = image.naturalWidth || 512;
		const height = image.naturalHeight || 512;
		const scale = Math.min(1, maxSide / Math.max(width, height));
		const canvas = document.createElement('canvas');
		canvas.width = Math.max(1, Math.round(width * scale));
		canvas.height = Math.max(1, Math.round(height * scale));
		canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
		// Screenshots stay sharp in PNG, which would be too heavy for photos.
		const mediaType = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
		return { mediaType, data: canvas.toDataURL(mediaType, 0.9).split(',')[1] };
	} finally {
		URL.revokeObjectURL(url);
	}
}

export function toUrl(image: IImage): string {
	return `data:${image.mediaType};base64,${image.data}`;
}
