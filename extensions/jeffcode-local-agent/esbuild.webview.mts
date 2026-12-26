/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import path from 'path';
import { resolvePackageDirectory } from '../esbuild-common.mts';
import { run } from '../esbuild-webview-common.mts';

const srcDir = path.join(import.meta.dirname, 'webview-src');

run({
	entryPoints: {
		'index': path.join(srcDir, 'index.ts'),
		'pdf': path.join(srcDir, 'pdf.ts'),
		'codicon': path.join(resolvePackageDirectory(import.meta.dirname, '@vscode/codicons'), 'dist', 'codicon.css'),
	},
	srcDir,
	outdir: path.join(import.meta.dirname, 'media'),
	additionalOptions: {
		loader: {
			'.ttf': 'dataurl',
		}
	}
}, process.argv);
