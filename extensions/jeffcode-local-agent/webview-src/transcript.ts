/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import MarkdownIt from 'markdown-it';
import type { MessageFromPanel, IToolView, TranscriptItem } from '../src/protocol';
import type { Strings } from '../src/strings';
import { h, icon } from './dom';
import { toUrl } from './images';

const toolIcons: { readonly [action in IToolView['action']]: string } = {
	read: 'file', list: 'list-tree', search: 'search', edit: 'edit', write: 'new-file', command: 'terminal', other: 'tools',
};

/** Models write Markdown; the HTML they write is shown as text. */
const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true });
markdown.disable('image'); // A picture of the web would tell its server about the conversation.

/** The conversation, updated piece by piece while the agent works. */
export class Transcript {

	readonly element = h('div', 'transcript');
	private readonly _content = h('div', 'transcript-content');
	private readonly _rows = new Map<string, { item: TranscriptItem; readonly element: HTMLElement }>();
	private readonly _dirty = new Set<string>();
	private _frame: number | undefined;
	/** Follows the last line, until the user scrolls up. */
	private _following = true;

	constructor(private readonly _strings: Strings, private readonly _post: (message: MessageFromPanel) => void) {
		this.element.tabIndex = 0;
		this._content.setAttribute('role', 'log');
		this.element.append(this._content);
		this.element.addEventListener('scroll', () => {
			this._following = this.element.scrollHeight - this.element.scrollTop - this.element.clientHeight < 40;
		});
		new ResizeObserver(() => this._follow()).observe(this._content);
		new ResizeObserver(() => this._follow()).observe(this.element);
		this._content.addEventListener('click', event => {
			const link = event.target instanceof Element ? event.target.closest('a') : undefined;
			if (link) {
				event.preventDefault();
				this._post({ type: 'openLink', url: link.href });
			}
		});
	}

	get isEmpty(): boolean {
		return !this._rows.size;
	}

	reset(items: readonly TranscriptItem[]): void {
		this._rows.clear();
		this._content.replaceChildren();
		this._following = true;
		for (const item of items) {
			this.set(item);
		}
	}

	set(item: TranscriptItem): void {
		const row = this._rows.get(item.id);
		if (row) {
			row.item = item;
			this._render(item, row.element);
			return;
		}
		if (item.kind === 'user') {
			this._following = true;
		}
		const element = h('div', `item item-${item.kind}`);
		this._rows.set(item.id, { item, element });
		this._render(item, element);
		this._content.append(element);
	}

	append(id: string, text: string): void {
		const row = this._rows.get(id);
		if (!row || (row.item.kind !== 'text' && row.item.kind !== 'thinking')) {
			return;
		}
		row.item = { ...row.item, text: row.item.text + text };
		this._dirty.add(id);
		this._frame ??= requestAnimationFrame(() => {
			this._frame = undefined;
			for (const dirty of this._dirty) {
				const { item, element } = this._rows.get(dirty) ?? {};
				if (item && element) {
					this._render(item, element);
				}
			}
			this._dirty.clear();
		});
	}

	private _follow(): void {
		if (this._following) {
			this.element.scrollTop = this.element.scrollHeight;
		}
	}

	private _render(item: TranscriptItem, element: HTMLElement): void {
		switch (item.kind) {
			case 'user':
				element.replaceChildren(
					...(item.images.length ? [h('div', 'images', ...item.images.map(image => {
						const picture = h('img');
						picture.src = toUrl(image);
						picture.alt = '';
						return picture;
					}))] : []),
					...(item.text ? [h('div', 'user-text', item.text)] : []));
				break;
			case 'text':
				element.innerHTML = markdown.render(item.text);
				for (const code of element.querySelectorAll('pre')) {
					code.replaceWith(this._createCode(code));
				}
				break;
			case 'thinking': {
				const open = !!element.querySelector('details')?.open;
				const details = h('details', '', h('summary', '', this._strings.thought), h('div', 'thinking-text', item.text.trim()));
				details.open = open;
				element.replaceChildren(details);
				break;
			}
			case 'tool':
				this._renderTool(item.tool, element);
				break;
			case 'notice':
				element.classList.toggle('error', item.error);
				element.replaceChildren(icon(item.error ? 'error' : 'info'), h('span', '', item.text));
				break;
		}
	}

	private _createCode(code: HTMLElement): HTMLElement {
		const text = code.textContent ?? '';
		const copy = h('button', 'icon-button copy', icon('copy'));
		copy.type = 'button';
		copy.title = this._strings.copy;
		copy.setAttribute('aria-label', this._strings.copy);
		copy.addEventListener('click', async () => {
			await navigator.clipboard.writeText(text);
			copy.replaceChildren(icon('check'));
			setTimeout(() => copy.replaceChildren(icon('copy')), 1200);
		});
		return h('div', 'code', code.cloneNode(true), copy);
	}

	private _renderTool(tool: IToolView, element: HTMLElement): void {
		const wasOpen = element.querySelector('details')?.open;
		const { status } = tool;
		const state = status === 'running' ? icon('loading') : status === 'done' ? icon('check') : status === 'asking' ? icon('question') : icon('close');
		if (status === 'running') {
			state.classList.add('codicon-modifier-spin');
		}
		const target = h('span', 'tool-target', tool.target);
		target.title = tool.target;
		const summary = h('summary', '', icon(toolIcons[tool.action]), h('span', 'tool-label', tool.label), target,
			status === 'denied' ? h('span', 'tool-state', this._strings.denied) : status === 'failed' ? h('span', 'tool-state', this._strings.failed) : undefined,
			state);
		const details = h('details', `tool ${status}`, summary);
		if (tool.action === 'command') {
			details.append(h('pre', 'tool-command', tool.target));
		}
		if (tool.diff?.length) {
			details.append(h('div', 'diff', ...tool.diff.map(line => h('div', `diff-${line.kind}`, line.text || ' '))));
		}
		if (tool.output) {
			details.append(h('pre', 'tool-output', tool.output));
		}
		if (tool.file && status !== 'asking') {
			const open = h('button', 'link-button', this._strings.openFile);
			open.type = 'button';
			open.addEventListener('click', () => this._post({ type: 'openFile', path: tool.file! }));
			details.append(open);
		}
		// What the agent changes is shown; the rest opens on demand, or for the user to agree.
		const wasAsking = element.dataset.status === 'asking';
		details.open = status === 'asking' || (wasAsking ? undefined : wasOpen) === undefined && !!tool.diff || !wasAsking && !!wasOpen;
		element.dataset.status = status;
		element.replaceChildren(details);
		if (status === 'asking') {
			const answer = (label: string, value: 'allow' | 'allowEdits' | 'deny', className: string) => {
				const button = h('button', className, label);
				button.type = 'button';
				button.addEventListener('click', () => this._post({ type: 'answer', id: tool.id, answer: value }));
				return button;
			};
			element.append(h('div', 'answers',
				answer(this._strings.allow, 'allow', 'button'),
				tool.diff ? answer(this._strings.allowEdits, 'allowEdits', 'button secondary') : undefined,
				answer(this._strings.deny, 'deny', 'button secondary')));
		}
	}
}
