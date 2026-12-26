/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Replaces the only place where a text appears; the line endings of the file are kept. */
export function replaceOnce(content: string, oldText: string, newText: string): string {
	if (!oldText) {
		throw new Error('old_text is empty.');
	}
	const windows = content.includes('\r\n');
	const normalize = (text: string) => text.replace(/\r\n/g, '\n');
	const text = windows ? normalize(content) : content;
	const searched = normalize(oldText);
	const index = text.indexOf(searched);
	if (index < 0) {
		throw new Error('old_text was not found in the file. Read the file again and copy the text exactly.');
	}
	if (text.indexOf(searched, index + 1) >= 0) {
		throw new Error('old_text appears several times in the file. Add lines around it to make it unique.');
	}
	const result = text.substring(0, index) + normalize(newText) + text.substring(index + searched.length);
	return windows ? result.replace(/\n/g, '\r\n') : result;
}
