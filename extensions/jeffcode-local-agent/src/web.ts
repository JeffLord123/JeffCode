/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as dns } from 'dns';
import { isIP } from 'net';
import { IToolDefinition } from './messageStream';

const searchUrl = 'https://html.duckduckgo.com/html/';
const userAgent = 'Mozilla/5.0 (compatible; JeffCode)';
const timeout = 20_000;
const maxResults = 8;
const maxPage = 3_000_000;
const maxText = 16_000;
const maxRedirects = 5;

export const webTools: readonly IToolDefinition[] = [
	{
		name: 'search_web', description: 'Search the web. Returns the title, the address and an excerpt of the best pages. Never put private data of the user or of the project in the query.',
		input_schema: { type: 'object', properties: { query: { type: 'string', description: 'A few words to look for' } }, required: ['query'] },
	},
	{
		name: 'read_web_page', description: 'Read the text of a web page, such as one found with search_web.',
		input_schema: { type: 'object', properties: { url: { type: 'string', description: 'The full address of the page' } }, required: ['url'] },
	},
];

export interface IWebResult {
	readonly title: string;
	readonly url: string;
	readonly excerpt: string;
}

const entities: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', ecirc: 'ê', copy: '©', laquo: '«', raquo: '»' };

function decodeEntities(text: string): string {
	return text.replace(/&(?:#(?<decimal>\d+)|#x(?<hex>[\da-f]+)|(?<name>[a-z]+));/gi, (match, decimal, hex, name) => {
		if (name) {
			return entities[name.toLowerCase()] ?? match;
		}
		const code = decimal ? Number(decimal) : Number.parseInt(hex, 16);
		return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
	});
}

/** What a page says, without what it is made of. */
export function htmlToText(html: string): string {
	const body = html
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/<(?<tag>script|style|noscript|svg|nav|footer|template|iframe|head)\b[\s\S]*?<\/\k<tag>\s*>/gi, ' ')
		.replace(/<li\b[^>]*>/gi, '\n- ')
		.replace(/<h[1-6]\b[^>]*>/gi, '\n\n## ')
		.replace(/<(?:br|\/?(?:p|div|section|article|main|tr|ul|ol|table|pre|blockquote|h[1-6]))\b[^>]*>/gi, '\n')
		.replace(/<\/t[dh]>/gi, ' | ')
		.replace(/<[^>]+>/g, '');
	return decodeEntities(body).replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Reads a page of results of DuckDuckGo; advertisements are left out. */
export function parseResults(html: string): IWebResult[] {
	const results: IWebResult[] = [];
	for (const part of html.split(/class="[^"]*\bresult__body\b/).slice(1)) {
		const link = /class="result__a"[^>]*href="(?<href>[^"]*)"[^>]*>(?<title>[\s\S]*?)<\/a>/.exec(part)?.groups;
		if (!link) {
			continue;
		}
		const href = decodeEntities(link.href);
		const url = /[?&]uddg=(?<url>[^&]+)/.exec(href)?.groups?.url;
		const address = url ? decodeURIComponent(url) : href.startsWith('//') ? `https:${href}` : href;
		if (/^https?:\/\//.test(address) && !/^https?:\/\/(?:[^/]*\.)?duckduckgo\.com\/y\.js/.test(address)) {
			results.push({ title: htmlToText(link.title), url: address, excerpt: htmlToText(/class="result__snippet"[^>]*>(?<text>[\s\S]*?)<\/a>/.exec(part)?.groups?.text ?? '') });
		}
	}
	return results.slice(0, maxResults);
}

/** Whether an address is the one of this computer or of the local network. */
export function isPrivateAddress(address: string): boolean {
	const mapped = /^::ffff:(?<ip>\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.groups?.ip ?? address;
	if (isIP(mapped) === 4) {
		const [a, b] = mapped.split('.').map(Number);
		return a === 0 || a === 10 || a === 127 || a === 169 && b === 254 || a === 172 && b >= 16 && b < 32 || a === 192 && b === 168 || a === 100 && b >= 64 && b < 128 || a >= 224;
	}
	return /^(?:::1?$|f[cd]|fe[89ab]|ff|::ffff:)/i.test(mapped);
}

/** Throws when a page is not on the public web: a page must not lead the agent to what runs on this computer. */
async function checkPublic(url: URL): Promise<void> {
	const host = url.hostname.replace(/^\[|\]$/g, '');
	const addresses = isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map(({ address }) => address);
	if (addresses.some(isPrivateAddress)) {
		throw new Error('This page is on the computer or the local network of the user, not on the web.');
	}
}

async function download(url: URL, signal: AbortSignal): Promise<{ readonly type: string; readonly text: string; readonly url: URL }> {
	const limit = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
	for (let count = 0; count <= maxRedirects; count++) {
		if (!/^https?:$/.test(url.protocol)) {
			throw new Error('Only http and https pages can be read.');
		}
		await checkPublic(url);
		const response = await fetch(url, { signal: limit, redirect: 'manual', headers: { 'user-agent': userAgent, 'accept': 'text/html,text/plain,application/json;q=0.9,*/*;q=0.5', 'accept-language': 'en,fr;q=0.8' } });
		const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
		if (location) {
			await response.body?.cancel();
			url = new URL(location, url);
			continue;
		}
		if (!response.ok) {
			throw new Error(`The page answered with the error ${response.status}.`);
		}
		const chunks: Uint8Array[] = [];
		let size = 0;
		for await (const chunk of response.body ?? []) {
			chunks.push(chunk);
			size += chunk.length;
			if (size > maxPage) {
				break;
			}
		}
		return { type: response.headers.get('content-type') ?? '', text: Buffer.concat(chunks).toString('utf8'), url };
	}
	throw new Error('The page redirects too many times.');
}

export async function searchWeb(query: string, signal: AbortSignal): Promise<IWebResult[]> {
	const { text } = await download(new URL(`${searchUrl}?q=${encodeURIComponent(query)}`), signal);
	const results = parseResults(text);
	if (!results.length && !/no-results|No results/i.test(text)) {
		throw new Error('The search engine did not answer this time. Try again in a few minutes.');
	}
	return results;
}

export async function readWebPage(address: string, signal: AbortSignal): Promise<string> {
	const { type, text, url } = await download(new URL(address), signal);
	if (!/text\/|json|xml|^$/i.test(type)) {
		throw new Error(`This is not a page with text (${type}).`);
	}
	const content = /html/i.test(type) || /^\s*</.test(text) ? htmlToText(text) : text;
	return `${url.href}\n\n${content.length > maxText ? `${content.substring(0, maxText)}\n[Cut: ${content.length - maxText} more characters]` : content || '(This page has no text without its scripts.)'}`;
}
