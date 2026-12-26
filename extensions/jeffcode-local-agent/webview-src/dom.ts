/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

type Child = Node | string | undefined;

/** Creates an element; `className` may hold several classes. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', ...children: Child[]): HTMLElementTagNameMap[K] {
	const element = document.createElement(tag);
	if (className) {
		element.className = className;
	}
	element.append(...children.filter(child => child !== undefined));
	return element;
}

export function icon(name: string): HTMLElement {
	const element = h('span', `codicon codicon-${name}`);
	element.setAttribute('aria-hidden', 'true');
	return element;
}

export function iconButton(name: string, label: string, onClick: () => void): HTMLButtonElement {
	const button = h('button', 'icon-button', icon(name));
	button.type = 'button';
	button.title = label;
	button.setAttribute('aria-label', label);
	button.addEventListener('click', onClick);
	return button;
}

/** Replaces `{0}` in a translated text. */
export function format(text: string, value: string | number): string {
	return text.replace('{0}', () => String(value));
}
