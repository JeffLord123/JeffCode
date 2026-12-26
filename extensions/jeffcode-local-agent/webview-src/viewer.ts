/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import type { IImage } from '../src/protocol';
import type { Strings } from '../src/strings';
import { h, iconButton } from './dom';
import { toUrl } from './images';

/** Shows pictures over the whole panel. A click zooms, the arrows go from one to the next. */
export function openViewer(images: readonly IImage[], start: number, strings: Strings, onOpen: (image: IImage) => void): void {
	const focused = document.activeElement;
	let index = start;
	const picture = h('img', 'viewer-picture');
	const name = h('span', 'viewer-name');
	const stage = h('div', 'viewer-stage', picture);
	const close = () => {
		viewer.remove();
		if (focused instanceof HTMLElement) {
			focused.focus();
		}
	};
	const move = (step: number) => {
		index = (index + step + images.length) % images.length;
		render();
	};
	const previous = iconButton('chevron-left', strings.previous, () => move(-1));
	const next = iconButton('chevron-right', strings.next, () => move(1));
	const closeButton = iconButton('close', strings.close, close);
	const viewer = h('div', 'viewer', h('div', 'viewer-bar', name, previous, next, iconButton('link-external', strings.openPicture, () => onOpen(images[index])), closeButton), stage);
	viewer.setAttribute('role', 'dialog');
	viewer.setAttribute('aria-modal', 'true');
	viewer.setAttribute('aria-label', strings.viewPicture);
	const render = () => {
		const image = images[index];
		stage.classList.remove('zoomed');
		picture.src = toUrl(image);
		picture.alt = image.name ?? '';
		name.textContent = [image.name, images.length > 1 ? `${index + 1}/${images.length}` : ''].filter(part => !!part).join(' · ');
		previous.hidden = next.hidden = images.length < 2;
	};
	picture.addEventListener('click', event => {
		const box = picture.getBoundingClientRect();
		const x = (event.clientX - box.left) / box.width;
		const y = (event.clientY - box.top) / box.height;
		if (stage.classList.toggle('zoomed')) {
			stage.scrollLeft = x * stage.scrollWidth - stage.clientWidth / 2;
			stage.scrollTop = y * stage.scrollHeight - stage.clientHeight / 2;
		}
	});
	stage.addEventListener('click', event => {
		if (event.target === stage) {
			close();
		}
	});
	viewer.addEventListener('keydown', event => {
		if (event.key === 'Escape') {
			close();
		} else if (event.key === 'ArrowLeft') {
			move(-1);
		} else if (event.key === 'ArrowRight') {
			move(1);
		} else if (event.key === 'Tab') {
			const buttons = [...viewer.querySelectorAll<HTMLElement>('button:not([hidden])')];
			const position = buttons.indexOf(document.activeElement as HTMLElement);
			buttons[(position + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length].focus();
		} else {
			return;
		}
		event.preventDefault();
		event.stopPropagation();
	});
	render();
	document.body.append(viewer);
	closeButton.focus();
}
