/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import MarkdownIt from 'markdown-it';
import { splitMentions } from '../src/mentions';
import type { IActivity, IImage, IToolView, IUserItem, MessageFromPanel, TranscriptItem } from '../src/protocol';
import type { Strings } from '../src/strings';
import { format, h, icon, iconButton } from './dom';
import { toUrl } from './images';
import { toggleMenu } from './menu';

const toolIcons: { readonly [action in IToolView['action']]: string } = {
	read: 'file', list: 'list-tree', search: 'search', edit: 'edit', write: 'new-file', command: 'terminal', web: 'globe', other: 'tools',
};

/** Models write Markdown; the HTML they write is shown as text. */
const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true });
markdown.linkify.set({ fuzzyLink: false }); // README.md is a file, not a site of Moldova.
markdown.disable('image'); // A picture of the web would tell its server about the conversation.

interface IRow {
	item: TranscriptItem;
	readonly element: HTMLElement;
}

/** A message of the user, what the agent did about it, folded, and its answer. */
interface ITurnView {
	readonly element: HTMLElement;
	readonly question: HTMLElement;
	readonly work: HTMLDetailsElement;
	readonly summary: HTMLElement;
	readonly steps: HTMLElement;
	readonly answer: HTMLElement;
	readonly rows: IRow[];
	user: IUserItem | undefined;
}

/** The conversation, updated piece by piece while the agent works. */
export class Transcript {

	readonly element = h('div', 'transcript');
	private readonly _content = h('div', 'transcript-content');
	private readonly _rows = new Map<string, IRow>();
	private _turns: ITurnView[] = [];
	private _activity: IActivity | undefined;
	private readonly _dirty = new Set<string>();
	private _frame: number | undefined;
	/** Follows the last line, until the user scrolls up. */
	private _following = true;

	constructor(
		private readonly _strings: Strings,
		private readonly _post: (message: MessageFromPanel) => void,
		private readonly _view: (images: readonly IImage[], index: number) => void,
	) {
		this.element.tabIndex = 0;
		this._content.setAttribute('role', 'log');
		this.element.append(this._content);
		this.element.addEventListener('scroll', () => {
			this._following = this.element.scrollHeight - this.element.scrollTop - this.element.clientHeight < 40;
		});
		new ResizeObserver(() => this._follow()).observe(this._content);
		new ResizeObserver(() => {
			this._measureQuestions();
			this._follow();
		}).observe(this.element);
		setInterval(() => this._activity && this._renderSummary(this._turns.at(-1)), 1000);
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

	/** Where it is scrolled to, unless it follows the last line. */
	get position(): number | undefined {
		return this._following ? undefined : this.element.scrollTop;
	}

	/** Shows other messages; their activity is told after that. */
	reset(items: readonly TranscriptItem[], position?: number): void {
		this._rows.clear();
		this._dirty.clear();
		this._turns = [];
		this._activity = undefined;
		this._content.replaceChildren();
		for (const item of items) {
			this.set(item);
		}
		this._measureQuestions();
		this._following = position === undefined;
		if (position === undefined) {
			this._follow();
		} else {
			this.element.scrollTop = position;
		}
	}

	/** What the agent is doing now, told on the line that holds its work. */
	setActivity(activity: IActivity | undefined): void {
		const changed = !activity !== !this._activity;
		this._activity = activity;
		const turn = this._turns.at(-1);
		if (turn && changed) {
			this._arrange(turn);
		}
		this._renderSummary(turn);
	}

	set(item: TranscriptItem): void {
		const known = this._rows.get(item.id);
		if (known) {
			known.item = item;
			this._render(item, known.element);
		}
		if (item.kind === 'user') {
			if (!known) {
				this._following = true;
				const previous = this._turns.at(-1);
				const turn = this._addTurn(item);
				// The activity may have started before this message was shown: it is not the one of the previous turn.
				this._renderSummary(previous);
				this._rows.set(item.id, { item, element: turn.question });
				this._render(item, turn.question);
				this._measureQuestions();
				this._renderSummary(turn);
			} else {
				const turn = this._turns.find(other => other.user?.id === item.id);
				if (turn) {
					turn.user = item;
					this._renderSummary(turn);
				}
			}
			return;
		}
		const turn = this._turns.at(-1) ?? this._addTurn(undefined);
		if (!known) {
			const row: IRow = { item, element: h('div', `item item-${item.kind}`) };
			this._rows.set(item.id, row);
			this._render(item, row.element);
			turn.rows.push(row);
		}
		this._arrange(turn);
		this._renderSummary(turn);
	}

	private _addTurn(user: IUserItem | undefined): ITurnView {
		const summary = h('summary', 'work-summary');
		const steps = h('div', 'work-steps');
		const work = h('details', 'work', summary, steps);
		const question = h('div', 'question');
		question.hidden = !user;
		const answer = h('div', 'answer');
		const element = h('section', 'turn', question, h('div', 'reply', work, answer));
		const turn: ITurnView = { element, question, work, summary, steps, answer, rows: [], user };
		this._turns.push(turn);
		this._content.append(element);
		return turn;
	}

	/**
	 * Folds what leads to the answer: thoughts, tools and what the agent says between them. What
	 * needs the user, and what the agent says last, stay in sight.
	 */
	private _arrange(turn: ITurnView): void {
		const isStep = ({ item }: IRow) => item.kind === 'thinking' || item.kind === 'tool' && item.tool.status !== 'asking';
		const last = turn.rows.findLastIndex(isStep);
		const steps = turn.rows.filter((row, index) => index <= last && (isStep(row) || row.item.kind === 'text'));
		place(turn.steps, steps);
		place(turn.answer, turn.rows.filter(row => !steps.includes(row)));
		turn.work.classList.toggle('no-steps', !steps.length);
	}

	private _renderSummary(turn: ITurnView | undefined): void {
		if (!turn) {
			return;
		}
		const working = !!this._activity && turn === this._turns.at(-1);
		const tools = turn.rows.flatMap(({ item }) => item.kind === 'tool' ? [item.tool] : []);
		turn.work.hidden = !working && !turn.steps.childElementCount;
		turn.work.classList.toggle('working', working);
		if (working && this._activity) {
			const { kind, since } = this._activity;
			const activities = {
				loading: this._strings.activityLoading, queued: this._strings.activityQueued, reading: this._strings.activityReading, thinking: this._strings.activityThinking,
				writing: this._strings.activityWriting, running: this._strings.activityRunning, waiting: this._strings.activityWaiting, compacting: this._strings.activityCompacting,
			};
			const tool = kind === 'running' ? tools.findLast(candidate => candidate.status === 'running') : undefined;
			const seconds = Math.floor((Date.now() - since) / 1000);
			const loader = icon(kind === 'waiting' ? 'question' : 'loading');
			loader.classList.toggle('codicon-modifier-spin', kind !== 'waiting');
			turn.summary.replaceChildren(loader, h('span', 'work-now', tool ? `${tool.label} ${tool.target.split(/[\\/]/).at(-1)}` : activities[kind]),
				h('span', 'work-time', seconds ? this._formatDuration(seconds * 1000) : ''));
			return;
		}
		const changed = new Set(tools.filter(tool => tool.diff && tool.status === 'done').map(tool => tool.file)).size;
		const duration = turn.user?.duration;
		turn.summary.replaceChildren(h('span', '', [
			duration === undefined ? this._strings.worked : format(this._strings.workedFor, this._formatDuration(duration)),
			...(tools.length ? [tools.length === 1 ? this._strings.step : format(this._strings.steps, tools.length)] : []),
			...(changed ? [changed === 1 ? this._strings.fileChanged : format(this._strings.filesChanged, changed)] : []),
		].join(' · ')));
	}

	private _formatDuration(duration: number): string {
		const seconds = Math.max(1, Math.round(duration / 1000));
		const minutes = Math.floor(seconds / 60);
		return [...(minutes ? [format(this._strings.minutes, minutes)] : []), ...(seconds % 60 ? [format(this._strings.seconds, seconds % 60)] : [])].join(' ');
	}

	/** Only the long messages can be unfolded. */
	private _measureQuestions(): void {
		for (const { question } of this._turns) {
			const text = question.querySelector<HTMLElement>('.user-text');
			if (text && !question.classList.contains('open')) {
				question.classList.toggle('long', text.scrollHeight > text.clientHeight + 2);
			}
		}
	}

	private _renderQuestion(item: IUserItem, element: HTMLElement): void {
		const documents = item.documents ?? [];
		const pictures = [
			...item.images.map((image, index) => pictureButton(image, this._strings.viewPicture, () => this._view(item.images, index))),
			...documents.map(document => {
				const chip = h('button', 'chip', icon(document.pages.length ? 'file-pdf' : 'file'), h('span', '', document.name));
				chip.type = 'button';
				chip.title = document.name;
				chip.disabled = !document.pages.length;
				chip.addEventListener('click', () => this._view(document.pages, 0));
				return chip;
			}),
		];
		const setOpen = (open: boolean) => {
			element.classList.toggle('open', open);
			toggle.replaceChildren(icon(open ? 'chevron-up' : 'chevron-down'));
			toggle.title = open ? this._strings.showLess : this._strings.showAll;
			toggle.setAttribute('aria-label', toggle.title);
			toggle.setAttribute('aria-expanded', String(open));
			if (!open) {
				text.scrollTop = 0;
			}
		};
		const open = (value: boolean) => {
			setOpen(value);
			// The end of a short answer would push the top of a tall question out of sight.
			this._following = this._following && !value;
			this.element.scrollTop -= Math.max(0, this.element.getBoundingClientRect().top - element.getBoundingClientRect().top);
		};
		const toggle = iconButton('chevron-down', this._strings.showAll, () => open(!element.classList.contains('open')));
		toggle.classList.add('question-toggle');
		const text = h('div', 'user-text', ...splitMentions(item.text).map(part => part.path && item.mentions?.includes(part.path) ? this._createMention(part.path) : part.text));
		text.addEventListener('click', () => {
			if (element.classList.contains('long') && !element.classList.contains('open')) {
				open(true);
			}
		});
		const undo = iconButton('discard', this._strings.undo, () => toggleMenu(undo, {
			label: this._strings.undo, note: this._strings.undoNote,
			items: [
				{ label: this._strings.undoAll, detail: this._strings.undoAllDetail, run: () => this._post({ type: 'undo', id: item.id, files: true }) },
				{ label: this._strings.undoTalk, detail: this._strings.undoTalkDetail, run: () => this._post({ type: 'undo', id: item.id, files: false }) },
			],
		}));
		undo.classList.add('question-undo');
		undo.hidden = !item.canUndo;
		element.replaceChildren(h('div', 'bubble',
			h('div', 'bubble-content', pictures.length ? h('div', 'images', ...pictures) : undefined, item.text ? text : undefined),
			h('div', 'bubble-actions', undo, toggle)));
		setOpen(element.classList.contains('open'));
	}

	/** A file of the project, in the text of a message. */
	private _createMention(path: string): HTMLElement {
		const name = path.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) ?? path;
		const badge = h('button', 'file-badge', icon(/[\\/]$/.test(path) ? 'folder' : 'file'), name);
		badge.type = 'button';
		badge.title = path;
		badge.addEventListener('click', event => {
			event.stopPropagation(); // Would unfold the message.
			this._post({ type: 'openMention', path });
		});
		return badge;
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
				this._renderQuestion(item, element);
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
		// Only what waits for the user opens by itself.
		const wasAsking = element.dataset.status === 'asking';
		details.open = status === 'asking' || !wasAsking && !!wasOpen;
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

/** Puts rows in a container in this order, and only moves those that are not there yet: a moved row loses its scroll. */
function place(container: HTMLElement, rows: readonly IRow[]): void {
	for (const [index, { element }] of rows.entries()) {
		if (container.children[index] !== element) {
			container.insertBefore(element, container.children[index] ?? null);
		}
	}
	while (container.childElementCount > rows.length) {
		container.lastElementChild?.remove();
	}
}

export function pictureButton(image: IImage, label: string, onClick: () => void): HTMLButtonElement {
	const picture = h('img');
	picture.src = toUrl(image);
	picture.alt = '';
	const button = h('button', 'picture', picture);
	button.type = 'button';
	button.title = image.name ?? label;
	button.setAttribute('aria-label', image.name ? `${label}: ${image.name}` : label);
	button.addEventListener('click', onClick);
	return button;
}
