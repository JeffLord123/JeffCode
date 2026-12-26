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

/** Replaces `{0}`, `{1}` and so on in a translated text. */
export function format(text: string, ...values: readonly (string | number)[]): string {
	return text.replace(/\{(?<index>\d)\}/g, (match, index) => String(values[Number(index)] ?? match));
}

/** Creates a part of a drawing. */
export function svg<K extends keyof SVGElementTagNameMap>(tag: K, attributes: Readonly<Record<string, string | number>>, ...children: readonly SVGElement[]): SVGElementTagNameMap[K] {
	const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
	for (const [name, value] of Object.entries(attributes)) {
		element.setAttribute(name, String(value));
	}
	element.append(...children);
	return element;
}

/** Bytes in GB, with a decimal while it matters. */
export function gigabytes(bytes: number): string {
	const value = bytes / 1024 ** 3;
	return value.toFixed(value < 100 ? 1 : 0);
}

/** A row of choices, one of which is pressed. */
export function segments<T extends string>(label: string, items: readonly { readonly id: T; readonly label: string; readonly title?: string }[], current: T | undefined, onChoose: (id: T) => void): HTMLElement {
	const group = h('div', 'segments', ...items.map(item => {
		const button = h('button', 'segment', item.label);
		button.type = 'button';
		button.title = item.title ?? item.label;
		button.setAttribute('aria-pressed', String(item.id === current));
		button.addEventListener('click', () => onChoose(item.id));
		return button;
	}));
	group.setAttribute('role', 'group');
	group.setAttribute('aria-label', label);
	return group;
}
