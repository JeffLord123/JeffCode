/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { checkFit } from '../src/memoryFit';
import { MessageRecall } from '../src/messageRecall';
import type { DictationState, HarnessId, IDocument, IDraft, IDroppedFile, IImage, IModelView, IPanelState, ISystemStats, MessageFromPanel, MessageToPanel, ModelOrder, PermissionMode } from '../src/protocol';
import type { Strings } from '../src/strings';
import { moveBefore } from '../src/tabOrder';
import { ContextMeter } from './contextMeter';
import { Counters } from './counters';
import { format, gigabytes, h, icon, iconButton } from './dom';
import { readFile } from './files';
import { MentionList, writeMention } from './mentionList';
import { MentionMarks } from './mentionMarks';
import { closeMenu, toggleMenu } from './menu';
import { QueueList } from './queueList';
import { effortLabel, SettingsPanel } from './settingsPanel';
import { Speed } from './speed';
import { Tabs } from './tabs';
import { pictureButton, Transcript } from './transcript';
import { openViewer } from './viewer';

const vscode = acquireVsCodeApi();
const strings = JSON.parse(document.getElementById('strings')!.textContent!) as Strings;
const post = (message: MessageFromPanel) => vscode.postMessage(message);
const recall = new MessageRecall();

const harnesses: readonly { readonly id: HarnessId; readonly label: string; readonly detail: string }[] = [
	{ id: 'jeffcode', label: strings.harnessJeffcode, detail: strings.harnessJeffcodeDetail },
	{ id: 'claude', label: strings.harnessClaude, detail: strings.harnessClaudeDetail },
];
const modes: readonly { readonly id: PermissionMode; readonly label: string; readonly detail: string }[] = [
	{ id: 'ask', label: strings.modeAsk, detail: strings.modeAskDetail },
	{ id: 'edits', label: strings.modeEdits, detail: strings.modeEditsDetail },
	{ id: 'read', label: strings.modeRead, detail: strings.modeReadDetail },
	{ id: 'chat', label: strings.modeChat, detail: strings.modeChatDetail },
];

/** How the explorer describes the files it drags. */
const uriTypes = ['application/vnd.code.uri-list', 'text/uri-list'];

let state: IPanelState | undefined;
let stats: ISystemStats | undefined;
let dictation: DictationState = 'idle';
/** The one on the screen. */
let conversation = '';
/** What is being written in the other conversations, and where they are scrolled to. */
const others = new Map<string, { readonly draft: IDraft; readonly position: number | undefined }>();
let images: IImage[] = [];
let documents: IDocument[] = [];
/** How many files are being read or converted. */
let reading = 0;
let refused: readonly string[] = [];
let historyAnchor: HTMLElement | undefined;

function dropdown(className: string, onClick: (button: HTMLButtonElement) => void): { readonly button: HTMLButtonElement; readonly label: HTMLElement } {
	const label = h('span', 'dropdown-label');
	const button = h('button', `dropdown ${className}`, label, icon('chevron-down'));
	button.type = 'button';
	button.setAttribute('aria-haspopup', 'menu');
	button.setAttribute('aria-expanded', 'false');
	button.addEventListener('click', () => onClick(button));
	return { button, label };
}

// The top: the model, the conversation and the counters.
const view = (pictures: readonly IImage[], index: number) => openViewer(pictures, index, strings, image => post({ type: 'openImage', image }));
const tabs = new Tabs(strings, (id, byMouse) => {
	post({ type: 'showTab', id });
	if (byMouse) {
		input.focus();
	}
}, id => post({ type: 'closeTab', id }), (id, before) => {
	post({ type: 'moveTab', id, before });
	if (state) {
		state = { ...state, tabs: moveBefore(state.tabs, id, before) };
		tabs.update(state.tabs, state.conversation);
	}
});
const model = dropdown('model', button => openModels(button));
function openModels(button: HTMLButtonElement): void {
	if (!state?.models?.length) {
		post({ type: 'refreshModels' });
		return;
	}
	post({ type: 'measureModels' });
	const { modelOrder } = state;
	const fit = (item: IModelView) => {
		const result = stats && !item.loaded ? checkFit(item.need, stats) : undefined;
		return result && result.fit !== 'fits' ? [{ icon: 'dashboard', title: format(result.fit === 'slow' ? strings.needsMemory : strings.needsTooMuch, gigabytes(result.needed), gigabytes(result.free)), warning: true }] : [];
	};
	const order = (id: ModelOrder, label: string) => ({
		label, checked: id === modelOrder, run: () => {
			post({ type: 'modelOrder', order: id });
			state = state && { ...state, modelOrder: id };
			closeMenu();
			openModels(button);
		}
	});
	toggleMenu(button, {
		label: strings.chooseModel, search: { placeholder: strings.searchModels, noMatch: strings.noMatch },
		tabs: { label: strings.sortModels, items: [order('size', strings.sortSize), order('name', strings.sortName)] },
		items: [...state.models].sort((a, b) => (modelOrder === 'size' ? b.size - a.size : 0) || a.name.localeCompare(b.name)).map(item => ({
			label: item.name, detail: item.description, checked: item.key === state?.model,
			badges: [
				...(item.loaded ? [{ icon: 'circle-filled', title: strings.inMemory }] : []),
				...(item.seesImages ? [{ icon: 'eye', title: strings.seesImages }] : []),
				...(!item.usesTools ? [{ icon: 'warning', title: strings.noTools, warning: true }] : []),
				...fit(item),
			],
			run: () => post({ type: 'model', key: item.key }),
		})),
	});
}
const freeButton = iconButton('debug-disconnect', strings.freeMemory, () => post({ type: 'freeMemory' }));
const newButton = iconButton('add', strings.newConversation, () => {
	post({ type: 'new' });
	input.focus();
});
const historyButton = iconButton('history', strings.history, () => {
	if (historyButton.getAttribute('aria-expanded') === 'true') {
		closeMenu();
		return;
	}
	historyAnchor = historyButton;
	post({ type: 'listHistory' });
});
const settings = new SettingsPanel(strings, post);
const counters = new Counters(strings, view => post({ type: 'configure', change: { counters: view } }));
const transcript = new Transcript(strings, post, view);
const empty = h('div', 'empty');
/** Tells what the agent does to screen readers; it is seen in the conversation. */
const activityText = h('span', 'hidden-text');
activityText.setAttribute('role', 'status');
const language = dropdown('language', button => {
	const { language: current, languages } = state ?? {};
	toggleMenu(button, {
		label: strings.language, note: strings.languageNote,
		items: [...languages ?? [], { code: 'auto', name: strings.languageAuto }].map(item => ({
			label: item.name, checked: item.code === current?.code, run: () => post({ type: 'language', code: item.code }),
		})),
	});
});
language.button.prepend(icon('comment'));
const effort = dropdown('effort', button => toggleMenu(button, {
	label: strings.effort, note: strings.effortNote,
	items: (state?.settings?.efforts ?? []).map(id => ({ label: effortLabel(id, strings), checked: id === state?.settings?.effort, run: () => post({ type: 'configure', change: { effort: id } }) })),
}));
effort.button.title = strings.effort;
const effortIcon = icon('lightbulb');
effort.button.prepend(effortIcon);
const internet = dropdown('internet', button => toggleMenu(button, {
	label: strings.internet,
	items: [
		{ label: strings.internetOff, detail: strings.internetOffDetail, checked: !state?.internet, run: () => post({ type: 'configure', change: { internet: false } }) },
		{ label: strings.internetOn, detail: state?.harness === 'claude' ? strings.internetOnClaude : strings.internetOnDetail, checked: !!state?.internet, run: () => post({ type: 'configure', change: { internet: true } }) },
	],
}));
internet.button.title = strings.internet;
const internetIcon = h('span');
internet.button.prepend(internetIcon);
const speed = new Speed(strings);
const contextMeter = new ContextMeter(strings, () => post({ type: 'readContext' }), () => post({ type: 'compact' }));

// The bottom: what to send.
const attachments = h('div', 'attachments');
const hint = h('div', 'hint');
hint.setAttribute('role', 'status');
const input = h('textarea', 'input');
input.rows = 1;
input.placeholder = strings.placeholder;
input.setAttribute('aria-label', strings.placeholder);
const filePicker = h('input');
filePicker.type = 'file';
filePicker.multiple = true;
filePicker.hidden = true;
const attachButton = iconButton('add', strings.attach, () => filePicker.click());
const harness = dropdown('harness', button => toggleMenu(button, {
	label: strings.agent, note: strings.harnessNote,
	items: harnesses.map(item => ({ label: item.label, detail: item.detail, checked: item.id === state?.harness, run: () => post({ type: 'harness', harness: item.id }) })),
}));
const mode = dropdown('mode', button => toggleMenu(button, {
	label: strings.permissions,
	items: modes.map(item => ({ label: item.label, detail: item.detail, checked: item.id === state?.mode, run: () => post({ type: 'mode', mode: item.id }) })),
}));
const dictateButton = iconButton('mic', strings.dictate, () => {
	if (dictation === 'idle') {
		post({ type: 'dictate', action: 'start' });
	} else if (dictation === 'recording') {
		post({ type: 'dictate', action: 'stop' });
	}
});
const sendButton = iconButton('arrow-up', strings.send, () => send());
sendButton.classList.add('send');
const stopButton = iconButton('debug-stop', strings.stop, () => post({ type: 'stop' }));
stopButton.classList.add('send', 'stop');
const queue = new QueueList(strings, (id, action) => post({ type: 'queue', conversation, id, action }), () => input.focus());
const mentions = new MentionList(input, strings.mentions, query => post({ type: 'findFiles', query }), path => {
	reading++; // Until the extension answers.
	refused = [];
	post({ type: 'attachFile', path });
}, () => renderComposer());
const marks = new MentionMarks(input, paths => post({ type: 'checkMentions', paths }));
const composer = h('div', 'composer', mentions.element, attachments, marks.element,
	h('div', 'composer-bar', attachButton, harness.button, mode.button, h('span', 'spacer'), dictateButton, stopButton, sendButton));

document.getElementById('app')!.append(
	h('header', '', h('div', 'top', tabs.element, newButton), h('div', 'top', model.button, freeButton, historyButton, settings.button), counters.element),
	h('main', '', empty, transcript.element),
	h('footer', '', h('div', 'status', h('div', 'chips', language.button, effort.button, internet.button), h('div', 'usage', speed.element, contextMeter.element)), activityText, queue.element, hint, composer, filePicker),
	h('div', 'drop', icon('file-media'), strings.dropHere));

function renderState(): void {
	if (!state) {
		return;
	}
	const busy = !!state.activity;
	document.body.classList.toggle('claude', state.harness === 'claude');
	tabs.update(state.tabs, state.conversation);
	language.label.textContent = state.language.name || strings.languageAuto;
	language.button.title = state.language.name ? format(strings.answersIn, state.language.name) : strings.answersAuto;
	const selected = state.models?.find(item => item.key === state?.model);
	model.label.textContent = selected?.name ?? (state.modelsError ? strings.connect : state.models ? strings.chooseModel : strings.loadingModels);
	model.button.title = selected ? `${selected.name} · ${selected.description}` : state.modelsError ?? strings.chooseModel;
	model.button.disabled = busy;
	freeButton.hidden = state.holdsModel === 'no';
	freeButton.disabled = state.holdsModel === 'busy';
	harness.label.textContent = harnesses.find(item => item.id === state?.harness)?.label ?? '';
	harness.button.disabled = busy;
	mode.label.textContent = modes.find(item => item.id === state?.mode)?.label ?? '';

	empty.hidden = !transcript.isEmpty;
	empty.replaceChildren(h('h2', '', strings.emptyTitle), h('p', '', state.project ? format(state.mode === 'chat' ? strings.emptyChat : strings.emptyProject, state.project) : strings.emptyNoProject),
		...(state.modelsError ? [h('p', 'error-text', state.modelsError)] : []));

	transcript.setActivity(state.activity);
	const activities = {
		loading: strings.activityLoading, queued: strings.activityQueued, reading: strings.activityReading, thinking: strings.activityThinking,
		writing: strings.activityWriting, running: strings.activityRunning, waiting: strings.activityWaiting, compacting: strings.activityCompacting,
	};
	activityText.textContent = state.activity ? activities[state.activity.kind] : '';
	effort.button.hidden = !state.settings?.efforts.length;
	effort.label.textContent = state.settings?.effort ? format(strings.effortChip, effortLabel(state.settings.effort, strings)) : '';
	effort.button.classList.toggle('on', state.settings?.effort !== 'off');
	internet.label.textContent = state.internet ? strings.internetOn : strings.internetOff;
	internetIcon.className = `codicon codicon-${state.internet ? 'globe' : 'lock'}`;
	internet.button.classList.toggle('on', state.internet);
	speed.set(state.usage?.tokensPerSecond);
	speed.setRunning(state.activity?.kind === 'writing' || state.activity?.kind === 'thinking');
	contextMeter.update(state);
	settings.update(state);
	counters.setView(state.counters);

	queue.update(state.queue);
	const label = busy ? strings.queueAdd : strings.send;
	sendButton.title = label;
	sendButton.setAttribute('aria-label', label);
	renderComposer();
}

function renderComposer(): void {
	attachments.hidden = !images.length && !documents.length;
	const removable = (element: HTMLElement, remove: () => void) => h('div', 'attachment', element, iconButton('close', strings.removeAttachment, () => {
		remove();
		renderComposer();
		input.focus();
	}));
	attachments.replaceChildren(
		...images.map((image, index) => removable(pictureButton(image, strings.viewPicture, () => view(images, index)), () => images = images.filter(other => other !== image))),
		...documents.map(document => removable(h('span', 'chip', icon(document.pages.length ? 'file-pdf' : 'file'), h('span', '', document.name)), () => documents = documents.filter(other => other !== document))));
	const blind = renderHint();

	// While the agent works, the button to stop it takes the place of the other one until there is something to send.
	const isBusy = !!state?.activity;
	stopButton.hidden = !isBusy;
	sendButton.hidden = isBusy && !hasDraft();
	stopButton.classList.toggle('quiet', !sendButton.hidden);
	sendButton.disabled = blind || reading > 0 || !hasDraft();

	const label = dictation === 'recording' ? strings.stopDictation : strings.dictate;
	dictateButton.title = label;
	dictateButton.setAttribute('aria-label', label);
	dictateButton.setAttribute('aria-pressed', String(dictation === 'recording'));
	dictateButton.disabled = dictation === 'starting' || dictation === 'transcribing';
	dictateButton.replaceChildren(icon(dictation === 'starting' || dictation === 'transcribing' ? 'loading' : dictation === 'recording' ? 'check' : 'mic'));
	dictateButton.firstElementChild?.classList.toggle('codicon-modifier-spin', dictateButton.disabled);

	input.style.height = 'auto';
	input.style.height = `${input.scrollHeight + 1}px`; // It is rounded: a zoomed window would scroll by less than a pixel.
	marks.update();
}

/** Tells what is going on, or what may go wrong. Returns whether pictures would be sent to a model that does not see them. */
function renderHint(): boolean {
	const selected = state?.models?.find(item => item.key === state?.model);
	const blind = images.length > 0 && !!selected && !selected.seesImages;
	const scan = selected && !selected.seesImages ? documents.find(document => !document.text && document.pages.length) : undefined;
	const memory = stats && selected && !selected.loaded && !selected.isMeasuring && !state?.activity ? checkFit(selected.need, stats) : undefined;
	const warning = refused.length ? format(strings.refused, refused.join(', ')) : blind ? strings.cannotSee : scan ? format(strings.pictureOnly, scan.name)
		: state?.settings?.tooSmall ? strings.contextTooSmall
		: memory && memory.fit !== 'fits' ? format(memory.fit === 'slow' ? strings.needsMemory : strings.needsTooMuch, Math.round(memory.needed / 1024 ** 3), Math.round(memory.free / 1024 ** 3))
		: state?.otherLanguage ? format(strings.otherLanguage, state.otherLanguage) : '';
	const progress = dictation === 'recording' ? strings.listening : dictation === 'transcribing' ? strings.transcribing : reading ? strings.readingFiles : '';
	hint.classList.toggle('warning', !progress && !!warning);
	const text = progress || warning;
	if (hint.textContent !== text) {
		hint.textContent = text; // It is read aloud each time it is written.
	}
	return blind;
}

function send(): void {
	if (sendButton.disabled) {
		return;
	}
	post({ type: 'send', draft: { text: input.value.trim(), images, documents } });
	recall.stop();
	input.value = '';
	images = [];
	documents = [];
	refused = [];
	renderComposer();
}

function hasDraft(): boolean {
	return !!input.value.trim() || images.length > 0 || documents.length > 0;
}

/** Puts away what is being written in a conversation, and brings back what was in another one. Returns where to scroll it to. */
function change(id: string): number | undefined {
	if (!conversation) {
		conversation = id; // The panel just opened: what was typed meanwhile stays.
		return undefined;
	}
	closeMenu();
	queue.leave();
	others.set(conversation, { draft: { text: input.value, images, documents }, position: transcript.position });
	conversation = id;
	const { draft, position } = others.get(id) ?? {};
	others.delete(id);
	recall.stop();
	input.value = draft?.text ?? '';
	images = [...draft?.images ?? []];
	documents = [...draft?.documents ?? []];
	refused = [];
	return position;
}

/** Puts a text where the caret is, with the spaces it needs around it. */
function insert(text: string): void {
	const before = input.value.substring(0, input.selectionStart);
	const after = input.value.substring(input.selectionEnd);
	input.focus();
	recall.stop();
	input.setRangeText(`${before && !/\s$/.test(before) ? ' ' : ''}${text}${after && !/^\s/.test(after) ? ' ' : ''}`, input.selectionStart, input.selectionEnd, 'end');
	renderComposer();
}

/** Writes a message found with the arrow keys. */
function showRecalled(text: string | undefined): void {
	if (text !== undefined) {
		input.value = text;
		input.setSelectionRange(text.length, text.length);
		renderComposer();
		input.scrollTop = input.scrollHeight;
	}
}

/** The arrow keys go through the previous messages, once the caret has no line left to go to. */
function recallWithKey(event: KeyboardEvent): void {
	const step = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : undefined;
	if (!step || event.defaultPrevented || event.isComposing || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) {
		return;
	}
	if (recall.isActive) {
		event.preventDefault();
		showRecalled(recall.move(step));
		return;
	}
	const { selectionStart, selectionEnd, value } = input;
	if (step !== 1 || selectionStart !== selectionEnd) {
		return;
	}
	// Only the page knows how the text is wrapped: on the first line, the key does not move the caret.
	requestAnimationFrame(() => {
		if (input.selectionStart === selectionStart && input.value === value) {
			post({ type: 'readPrevious' });
		}
	});
}

async function addFiles(files: readonly File[]): Promise<void> {
	refused = [];
	reading += files.length;
	renderComposer();
	for (const file of files) {
		try {
			const result = await readFile(file);
			if (result.kind === 'image') {
				images = [...images, result.image];
			} else if (result.kind === 'document') {
				documents = [...documents, result.document];
			} else {
				reading++; // Until the extension answers.
				post({ type: 'convert', file: result.file });
			}
		} catch {
			refused = [...refused, file.name];
		}
		reading--;
		renderComposer();
	}
	input.focus();
}

function toFile({ name, data }: IDroppedFile, type?: string): File {
	return new File([new Uint8Array(data)], name, { type });
}

input.addEventListener('input', () => {
	recall.stop();
	renderComposer();
});
input.addEventListener('keydown', event => {
	if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
		event.preventDefault();
		send();
	}
	recallWithKey(event);
});
input.addEventListener('paste', event => {
	const files = [...event.clipboardData?.files ?? []];
	if (files.length) {
		event.preventDefault();
		void addFiles(files);
	}
});
filePicker.addEventListener('change', () => {
	void addFiles([...filePicker.files ?? []]);
	filePicker.value = '';
});
composer.addEventListener('pointerdown', event => {
	if (event.target === composer) {
		event.preventDefault();
		input.focus();
	}
});
window.addEventListener('keydown', event => {
	if (event.key === 'Escape' && dictation === 'recording') {
		event.preventDefault();
		post({ type: 'dictate', action: 'cancel' });
	}
});

// Files can be dropped anywhere. The page around this one makes the panel deaf to the mouse as soon
// as a file comes over it, so that VS Code gets the drop instead: it must not hear about it.
for (const type of ['dragenter', 'dragover', 'drop'] as const) {
	window.addEventListener(type, event => {
		event.preventDefault();
		event.stopImmediatePropagation();
		const accepted = !!event.dataTransfer?.types.some(kind => kind === 'Files' || uriTypes.includes(kind));
		if (event.dataTransfer && type !== 'drop') {
			event.dataTransfer.dropEffect = accepted ? 'copy' : 'none';
		}
		document.body.classList.toggle('dropping', accepted && type !== 'drop');
		if (type === 'drop') {
			readDrop(event);
		}
	}, true);
}
window.addEventListener('dragleave', event => {
	if (!event.relatedTarget) {
		document.body.classList.remove('dropping');
	}
});
function readDrop(event: DragEvent): void {
	const files = [...event.dataTransfer?.files ?? []];
	const uris = uriTypes.map(type => event.dataTransfer?.getData(type)).find(text => !!text);
	if (files.length) {
		void addFiles(files);
	} else if (uris) {
		reading++;
		refused = [];
		renderComposer();
		post({ type: 'drop', uris: uris.split(/\r?\n/).filter(uri => uri && !uri.startsWith('#')) });
	}
}

window.addEventListener('message', (event: MessageEvent<MessageToPanel>) => {
	const message = event.data;
	switch (message.type) {
		case 'state': {
			const sameFiles = state?.mode === message.state.mode && state.project === message.state.project;
			state = message.state;
			renderState();
			for (const id of others.keys()) {
				if (!state.tabs.some(tab => tab.id === id)) {
					others.delete(id);
				}
			}
			if (!sameFiles) {
				marks.reset();
			}
			break;
		}
		case 'transcript': {
			// The state comes right after it.
			const position = message.conversation === conversation ? undefined : change(message.conversation);
			transcript.reset(message.items, position);
			empty.hidden = !transcript.isEmpty;
			renderComposer();
			break;
		}
		case 'item':
			transcript.set(message.item);
			empty.hidden = true;
			break;
		case 'append':
			transcript.append(message.id, message.text);
			break;
		case 'stats':
			stats = message.stats;
			counters.update(stats);
			settings.updateStats(stats);
			renderHint();
			break;
		case 'speed':
			speed.set(message.tokensPerSecond);
			break;
		case 'context':
			contextMeter.show(message.context);
			break;
		case 'storage':
			settings.showStorage(message.use);
			break;
		case 'history':
			if (historyAnchor) {
				closeMenu();
				toggleMenu(historyAnchor, {
					label: strings.history, empty: strings.noHistory,
					items: message.conversations.map(conversation => ({
						label: conversation.title, checked: state?.tabs.some(({ id }) => id === conversation.id), detail: new Date(conversation.date).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
						action: { icon: 'trash', title: strings.deleteConversation, run: () => post({ type: 'deleteConversation', id: conversation.id }) },
						run: () => post({ type: 'openConversation', id: conversation.id, keepTab: hasDraft() }),
					})),
				});
			}
			break;
		case 'dictation':
			dictation = message.state;
			renderComposer();
			if (message.text) {
				insert(message.text);
			}
			break;
		case 'previous':
			if (message.conversation === conversation && !recall.isActive) {
				showRecalled(recall.start(message.texts, input.value));
			}
			break;
		case 'draft':
			recall.stop();
			// What was being written stays, after what comes back.
			input.value = [message.draft.text, input.value].filter(text => !!text).join('\n\n');
			images = [...message.draft.images, ...images];
			documents = [...message.draft.documents, ...documents];
			renderComposer();
			input.focus();
			break;
		case 'files':
			mentions.show(message.query, message.paths);
			break;
		case 'mentions':
			marks.setFound(message.asked, message.found);
			break;
		case 'dropped':
			if (message.paths.length) {
				insert(message.paths.map(writeMention).join(' '));
			}
			void addFiles([
				...message.images.map(image => toFile({ name: image.name ?? '', data: Uint8Array.from(atob(image.data), character => character.charCodeAt(0)) }, image.mediaType)),
				...message.files.map(file => toFile(file)),
			]).then(() => {
				reading--;
				refused = [...refused, ...message.refused];
				renderComposer();
			});
			break;
		case 'focus':
			input.focus();
			break;
	}
});
renderComposer();
post({ type: 'ready' });
