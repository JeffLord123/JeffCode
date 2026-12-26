/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { h, icon } from './dom';

export interface IMenuItem {
	readonly label: string;
	readonly detail?: string;
	readonly checked?: boolean;
	/** Icons at the right of the label, with what they mean. */
	readonly badges?: readonly { readonly icon: string; readonly title: string; readonly warning?: boolean }[];
	readonly action?: { readonly icon: string; readonly title: string; run(): void };
	run(): void;
}

export interface IMenuOptions {
	readonly label: string;
	readonly items: readonly IMenuItem[];
	readonly note?: string;
	/** Choices about the list itself, above it. */
	readonly tabs?: { readonly label: string; readonly items: readonly { readonly label: string; readonly checked: boolean; run(): void }[] };
	/** Shows a field to look for an item, with its placeholder and what to say when nothing matches. */
	readonly search?: { readonly placeholder: string; readonly noMatch: string };
	readonly empty?: string;
}

let current: { readonly anchor: HTMLElement; close(): void } | undefined;

export function closeMenu(): void {
	current?.close();
}

/** Opens a list next to a button, or closes it when it is already open there. */
export function toggleMenu(anchor: HTMLElement, options: IMenuOptions): void {
	const wasOpen = current?.anchor === anchor;
	closeMenu();
	if (!wasOpen) {
		openMenu(anchor, options);
	}
}

function openMenu(anchor: HTMLElement, options: IMenuOptions): void {
	const list = h('div', 'menu-list');
	list.setAttribute('role', 'menu');
	list.setAttribute('aria-label', options.label);
	const menu = h('div', 'menu');
	const search = options.search && h('input', 'menu-search');
	if (search && options.search) {
		search.placeholder = options.search.placeholder;
		search.setAttribute('aria-label', options.search.placeholder);
		menu.append(search);
	}
	if (options.tabs) {
		const tabs = h('div', 'menu-tabs', ...options.tabs.items.map(item => {
			const button = h('button', 'menu-tab', item.label);
			button.type = 'button';
			button.setAttribute('aria-pressed', String(item.checked));
			button.addEventListener('click', () => item.run());
			return button;
		}));
		tabs.setAttribute('role', 'group');
		tabs.setAttribute('aria-label', options.tabs.label);
		menu.append(tabs);
	}
	menu.append(list);
	if (options.note) {
		menu.append(h('div', 'menu-note', options.note));
	}

	const close = () => {
		current = undefined;
		menu.remove();
		anchor.setAttribute('aria-expanded', 'false');
		window.removeEventListener('pointerdown', onPointerDown, true);
		window.removeEventListener('blur', close);
		window.removeEventListener('resize', close);
	};
	const onPointerDown = (event: PointerEvent) => {
		if (event.target instanceof Node && !menu.contains(event.target) && !anchor.contains(event.target)) {
			close();
		}
	};

	const render = (filter: string) => {
		const words = filter.toLowerCase().split(/\s+/);
		const items = options.items.filter(item => words.every(word => `${item.label} ${item.detail ?? ''}`.toLowerCase().includes(word)));
		list.replaceChildren(...items.map(item => {
			const button = h('button', 'menu-item',
				h('span', 'menu-check', item.checked ? icon('check') : undefined),
				h('span', 'menu-text', h('span', 'menu-label', item.label), item.detail ? h('span', 'menu-detail', item.detail) : undefined),
				...(item.badges ?? []).map(badge => {
					const element = icon(badge.icon);
					element.classList.add('menu-badge');
					element.classList.toggle('warning', !!badge.warning);
					element.title = badge.title;
					element.removeAttribute('aria-hidden');
					element.setAttribute('role', 'img');
					element.setAttribute('aria-label', badge.title);
					return element;
				}));
			button.type = 'button';
			button.setAttribute('role', 'menuitemradio');
			button.setAttribute('aria-checked', String(!!item.checked));
			button.addEventListener('click', () => {
				close();
				anchor.focus();
				item.run();
			});
			const row = h('div', 'menu-row', button);
			if (item.action) {
				const { icon: name, title, run } = item.action;
				const action = h('button', 'icon-button', icon(name));
				action.type = 'button';
				action.title = title;
				action.setAttribute('aria-label', `${title}: ${item.label}`);
				action.addEventListener('click', () => run());
				row.append(action);
			}
			return row;
		}));
		if (!items.length) {
			list.append(h('div', 'menu-empty', options.items.length ? options.search?.noMatch ?? '' : options.empty ?? ''));
		}
	};
	render('');
	search?.addEventListener('input', () => render(search.value));

	menu.addEventListener('keydown', event => {
		const buttons = [...list.querySelectorAll<HTMLElement>('.menu-item')];
		const index = buttons.indexOf(document.activeElement as HTMLElement);
		if (event.key === 'Escape') {
			close();
			anchor.focus();
		} else if (event.key === 'ArrowDown') {
			buttons[Math.min(index + 1, buttons.length - 1)]?.focus();
		} else if (event.key === 'ArrowUp') {
			(index > 0 ? buttons[index - 1] : search ?? buttons[0])?.focus();
		} else if (event.key === 'Enter' && document.activeElement === search) {
			buttons[0]?.click();
		} else {
			return;
		}
		event.preventDefault();
		event.stopPropagation();
	});

	document.body.append(menu);
	const box = anchor.getBoundingClientRect();
	const margin = 8;
	menu.style.maxWidth = `${window.innerWidth - margin * 2}px`;
	const below = window.innerHeight - box.bottom;
	if (below >= box.top) {
		menu.style.top = `${box.bottom + 4}px`;
		menu.style.maxHeight = `${below - margin - 4}px`;
	} else {
		menu.style.bottom = `${window.innerHeight - box.top + 4}px`;
		menu.style.maxHeight = `${box.top - margin - 4}px`;
	}
	menu.style.left = `${Math.max(margin, Math.min(box.left, window.innerWidth - margin - menu.offsetWidth))}px`;
	anchor.setAttribute('aria-expanded', 'true');
	current = { anchor, close };
	window.addEventListener('pointerdown', onPointerDown, true);
	window.addEventListener('blur', close);
	window.addEventListener('resize', close);
	(search ?? list.querySelector<HTMLElement>('[aria-checked="true"]') ?? list.querySelector<HTMLElement>('.menu-item'))?.focus();
}
