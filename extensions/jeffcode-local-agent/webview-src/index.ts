/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { DictationState, HarnessId, IImage, IPanelState, ISystemStats, MessageFromPanel, MessageToPanel, PermissionMode } from '../src/protocol';
import type { Strings } from '../src/strings';
import { format, h, icon, iconButton } from './dom';
import { readImage, toUrl } from './images';
import { closeMenu, toggleMenu } from './menu';
import { Transcript } from './transcript';

const vscode = acquireVsCodeApi();
const strings = JSON.parse(document.getElementById('strings')!.textContent!) as Strings;
const post = (message: MessageFromPanel) => vscode.postMessage(message);

const harnesses: readonly { readonly id: HarnessId; readonly label: string; readonly detail: string }[] = [
	{ id: 'jeffcode', label: strings.harnessJeffcode, detail: strings.harnessJeffcodeDetail },
	{ id: 'claude', label: strings.harnessClaude, detail: strings.harnessClaudeDetail },
];
const modes: readonly { readonly id: PermissionMode; readonly label: string; readonly detail: string }[] = [
	{ id: 'ask', label: strings.modeAsk, detail: strings.modeAskDetail },
	{ id: 'edits', label: strings.modeEdits, detail: strings.modeEditsDetail },
	{ id: 'chat', label: strings.modeChat, detail: strings.modeChatDetail },
];

/** How the explorer describes the files it drags. */
const uriTypes = ['application/vnd.code.uri-list', 'text/uri-list'];

let state: IPanelState | undefined;
let stats: ISystemStats | undefined;
let dictation: DictationState = 'idle';
let images: IImage[] = [];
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
const model = dropdown('model', button => {
	if (!state?.models?.length) {
		post({ type: 'refreshModels' });
		return;
	}
	const vram = stats?.gpu?.vramTotal;
	toggleMenu(button, {
		label: strings.chooseModel, search: { placeholder: strings.searchModels, noMatch: strings.noMatch },
		items: [...state.models].sort((a, b) => Number(b.loaded) - Number(a.loaded) || a.name.localeCompare(b.name)).map(item => ({
			label: item.name, detail: item.description, checked: item.key === state?.model,
			badges: [
				...(item.loaded ? [{ icon: 'circle-filled', title: strings.inMemory }] : []),
				...(item.seesImages ? [{ icon: 'eye', title: strings.seesImages }] : []),
				...(!item.usesTools ? [{ icon: 'warning', title: strings.noTools, warning: true }] : []),
				...(vram && item.size > vram ? [{ icon: 'dashboard', title: strings.tooLarge, warning: true }] : []),
			],
			run: () => post({ type: 'model', key: item.key }),
		})),
	});
});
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
const statsRow = h('div', 'stats');
const transcript = new Transcript(strings, post);
const empty = h('div', 'empty');
const activityText = h('span', 'activity-text');
const activityTime = h('span', 'activity-time');
const activity = h('div', 'activity', h('span', 'pulse'), activityText, activityTime);
activityText.setAttribute('role', 'status');
const usage = h('div', 'usage');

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
filePicker.accept = 'image/*';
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
const sendButton = iconButton('arrow-up', strings.send, () => state?.activity ? post({ type: 'stop' }) : send());
sendButton.classList.add('send');
const composer = h('div', 'composer', attachments, input,
	h('div', 'composer-bar', attachButton, harness.button, mode.button, h('span', 'spacer'), dictateButton, sendButton));

document.getElementById('app')!.append(
	h('header', '', h('div', 'top', model.button, freeButton, newButton, historyButton), statsRow),
	h('main', '', empty, transcript.element),
	h('footer', '', h('div', 'status', activity, usage), hint, composer, filePicker),
	h('div', 'drop', icon('file-media'), strings.dropHere));

function gigabytes(bytes: number): string {
	return (bytes / 1024 ** 3).toFixed(bytes < 100 * 1024 ** 3 ? 1 : 0);
}

function renderStats(): void {
	if (!stats) {
		return;
	}
	const meter = (label: string, value: string, ratio: number | undefined, title = label) => {
		const fill = h('span', `meter-fill${ratio !== undefined && ratio > 0.9 ? ' high' : ''}`);
		fill.style.width = `${Math.round((ratio ?? 0) * 100)}%`;
		const element = h('div', 'stat', h('span', 'stat-label', label), h('span', 'stat-value', value), ratio === undefined ? undefined : h('span', 'meter', fill));
		element.title = title;
		return element;
	};
	const { gpu } = stats;
	statsRow.replaceChildren(
		...(gpu ? [meter(strings.vram, `${gigabytes(gpu.vramUsed)}/${gigabytes(gpu.vramTotal)}`, gpu.vramUsed / gpu.vramTotal)] : []),
		meter(strings.ram, `${gigabytes(stats.ramUsed)}/${gigabytes(stats.ramTotal)}`, stats.ramUsed / stats.ramTotal),
		...(gpu?.load !== undefined ? [meter(strings.gpu, `${Math.round(gpu.load)}%`, gpu.load / 100)] : []),
		...(gpu?.temperature !== undefined ? [meter('', `${Math.round(gpu.temperature)} °C`, Math.min(1, gpu.temperature / 100), strings.temperature)] : []));
}

function renderState(): void {
	if (!state) {
		return;
	}
	const busy = !!state.activity;
	const selected = state.models?.find(item => item.key === state?.model);
	model.label.textContent = selected?.name ?? (state.modelsError ? strings.connect : state.models ? strings.chooseModel : strings.loadingModels);
	model.button.title = selected ? `${selected.name} · ${selected.description}` : state.modelsError ?? strings.chooseModel;
	model.button.disabled = busy;
	freeButton.hidden = !state.holdsModel;
	freeButton.disabled = busy;
	harness.label.textContent = harnesses.find(item => item.id === state?.harness)?.label ?? '';
	harness.button.disabled = busy;
	mode.label.textContent = modes.find(item => item.id === state?.mode)?.label ?? '';

	empty.hidden = !transcript.isEmpty;
	empty.replaceChildren(h('h2', '', strings.emptyTitle), h('p', '', state.project ? format(strings.emptyProject, state.project) : strings.emptyNoProject),
		...(state.modelsError ? [h('p', 'error-text', state.modelsError)] : []));

	activity.classList.toggle('visible', busy);
	const activities = {
		loading: strings.activityLoading, reading: strings.activityReading, thinking: strings.activityThinking,
		writing: strings.activityWriting, running: strings.activityRunning, waiting: strings.activityWaiting,
	};
	activityText.textContent = state.activity ? activities[state.activity.kind] : '';
	activity.classList.toggle('waiting', state.activity?.kind === 'waiting');
	renderTime();
	usage.textContent = state.usage ? [
		format(strings.context, Math.min(100, Math.round(state.usage.contextTokens / state.usage.contextLength * 100))),
		...(state.usage.tokensPerSecond ? [format(strings.speed, Math.round(state.usage.tokensPerSecond))] : []),
	].join(' · ') : '';

	const label = busy ? strings.stop : strings.send;
	sendButton.title = label;
	sendButton.setAttribute('aria-label', label);
	sendButton.replaceChildren(icon(busy ? 'debug-stop' : 'arrow-up'));
	renderComposer();
}

function renderTime(): void {
	const seconds = state?.activity ? Math.floor((Date.now() - state.activity.since) / 1000) : 0;
	activityTime.textContent = seconds ? `${seconds} s` : '';
}

function renderComposer(): void {
	attachments.hidden = !images.length;
	attachments.replaceChildren(...images.map(image => {
		const picture = h('img');
		picture.src = toUrl(image);
		picture.alt = '';
		return h('div', 'attachment', picture, iconButton('close', strings.removeImage, () => {
			images = images.filter(other => other !== image);
			renderComposer();
			input.focus();
		}));
	}));
	const selected = state?.models?.find(item => item.key === state?.model);
	const blind = images.length > 0 && !!selected && !selected.seesImages;
	hint.classList.toggle('warning', blind && dictation === 'idle');
	hint.textContent = dictation === 'recording' ? strings.listening : dictation === 'transcribing' ? strings.transcribing : blind ? strings.cannotSee : '';
	sendButton.disabled = !state?.activity && (blind || !input.value.trim() && !images.length);

	const label = dictation === 'recording' ? strings.stopDictation : strings.dictate;
	dictateButton.title = label;
	dictateButton.setAttribute('aria-label', label);
	dictateButton.setAttribute('aria-pressed', String(dictation === 'recording'));
	dictateButton.disabled = dictation === 'starting' || dictation === 'transcribing';
	dictateButton.replaceChildren(icon(dictation === 'starting' || dictation === 'transcribing' ? 'loading' : dictation === 'recording' ? 'check' : 'mic'));
	dictateButton.firstElementChild?.classList.toggle('codicon-modifier-spin', dictateButton.disabled);

	input.style.height = 'auto';
	input.style.height = `${input.scrollHeight}px`;
}

function send(): void {
	if (sendButton.disabled || state?.activity) {
		return;
	}
	post({ type: 'send', text: input.value.trim(), images });
	input.value = '';
	images = [];
	renderComposer();
}

/** Puts a text where the caret is, with the spaces it needs around it. */
function insert(text: string): void {
	const before = input.value.substring(0, input.selectionStart);
	const after = input.value.substring(input.selectionEnd);
	input.focus();
	input.setRangeText(`${before && !/\s$/.test(before) ? ' ' : ''}${text}${after && !/^\s/.test(after) ? ' ' : ''}`, input.selectionStart, input.selectionEnd, 'end');
	renderComposer();
}

async function addFiles(files: Iterable<Blob>): Promise<void> {
	let refused = false;
	for (const file of files) {
		try {
			images.push(await readImage(file));
		} catch {
			refused = true;
		}
	}
	renderComposer();
	if (refused) {
		hint.textContent = strings.notAPicture;
	}
	input.focus();
}

input.addEventListener('input', renderComposer);
input.addEventListener('keydown', event => {
	if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
		event.preventDefault();
		send();
	}
});
input.addEventListener('paste', event => {
	const files = [...event.clipboardData?.files ?? []].filter(file => file.type.startsWith('image/'));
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
window.addEventListener('dragover', event => {
	event.preventDefault();
	document.body.classList.toggle('dropping', !!event.dataTransfer?.types.some(type => type === 'Files' || uriTypes.includes(type)));
});
window.addEventListener('dragleave', event => {
	if (!event.relatedTarget) {
		document.body.classList.remove('dropping');
	}
});
window.addEventListener('drop', event => {
	event.preventDefault();
	document.body.classList.remove('dropping');
	const files = [...event.dataTransfer?.files ?? []];
	const uris = uriTypes.map(type => event.dataTransfer?.getData(type)).find(text => !!text);
	if (files.length) {
		void addFiles(files);
	} else if (uris) {
		post({ type: 'drop', uris: uris.split(/\r?\n/).filter(uri => uri && !uri.startsWith('#')) });
	}
});
setInterval(renderTime, 1000);

window.addEventListener('message', (event: MessageEvent<MessageToPanel>) => {
	const message = event.data;
	switch (message.type) {
		case 'state':
			state = message.state;
			renderState();
			break;
		case 'transcript':
			transcript.reset(message.items);
			renderState();
			break;
		case 'item':
			transcript.set(message.item);
			empty.hidden = true;
			break;
		case 'append':
			transcript.append(message.id, message.text);
			break;
		case 'stats':
			stats = message.stats;
			renderStats();
			break;
		case 'history':
			if (historyAnchor) {
				closeMenu();
				toggleMenu(historyAnchor, {
					label: strings.history, empty: strings.noHistory,
					items: message.conversations.map(conversation => ({
						label: conversation.title, detail: new Date(conversation.date).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
						action: { icon: 'trash', title: strings.deleteConversation, run: () => post({ type: 'deleteConversation', id: conversation.id }) },
						run: () => post({ type: 'openConversation', id: conversation.id }),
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
		case 'draft':
			if (!input.value && !images.length) {
				input.value = message.text;
				images = [...message.images];
				renderComposer();
			}
			break;
		case 'dropped':
			if (message.paths.length) {
				insert(message.paths.join(' '));
			}
			void addFiles(message.images.map(image => new Blob([Uint8Array.from(atob(image.data), character => character.charCodeAt(0))], { type: image.mediaType })));
			break;
		case 'focus':
			input.focus();
			break;
	}
});
renderComposer();
post({ type: 'ready' });
