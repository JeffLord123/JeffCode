/*---------------------------------------------------------------------------------------------
 *  Copyright (c) JeffCode contributors. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** How far the mouse goes before a press becomes a drag, in pixels. */
const threshold = 5;
/** How close to an end the list scrolls by itself, and how fast, in pixels. */
const scrollEdge = 28;
const scrollStep = 6;

interface IDrag {
	readonly tab: HTMLElement;
	readonly pointer: number;
	readonly startX: number;
	readonly startScroll: number;
	x: number;
	/** Where the tabs were at the start, in the list. */
	places: readonly { readonly tab: HTMLElement; readonly left: number; readonly width: number }[];
	from: number;
	to: number;
	isMoving: boolean;
	frame?: number;
}

/**
 * Moves the tabs of a list with the mouse: the tab follows it, and the others make room. It does not use
 * the drag and drop of the browser, which is for the files and would reach the workbench.
 */
export class TabDrag {

	private _drag: IDrag | undefined;
	private _skipsClick = false;

	/**
	 * @param _onDrop called with the tab, and the one it is now before, if any.
	 * @param _onEnd called once nothing moves anymore, dropped or not.
	 */
	constructor(private readonly _list: HTMLElement, private readonly _onDrop: (tab: HTMLElement, before: HTMLElement | undefined) => void, private readonly _onEnd: () => void) {
		_list.addEventListener('pointermove', event => this._move(event));
		_list.addEventListener('pointerup', event => event.pointerId === this._drag?.pointer && this._end(true));
		_list.addEventListener('pointercancel', event => event.pointerId === this._drag?.pointer && this._end(false));
		_list.addEventListener('lostpointercapture', () => this._drag?.isMoving && this._end(false));
		// Letting a tab go is not choosing it.
		_list.addEventListener('click', event => {
			if (this._skipsClick) {
				event.stopPropagation();
			}
		}, true);
		window.addEventListener('keydown', event => {
			if (event.key === 'Escape' && this._drag?.isMoving) {
				event.preventDefault();
				event.stopPropagation();
				this._end(false);
			}
		}, true);
	}

	get isMoving(): boolean {
		return !!this._drag?.isMoving;
	}

	/** Watches a tab. */
	add(tab: HTMLElement): void {
		tab.addEventListener('pointerdown', event => {
			// A finger scrolls the list.
			if (event.button === 0 && event.pointerType !== 'touch' && !(event.target instanceof Element && event.target.closest('button'))) {
				this._drag = { tab, pointer: event.pointerId, startX: event.clientX, startScroll: this._list.scrollLeft, x: event.clientX, places: [], from: 0, to: 0, isMoving: false };
			}
		});
	}

	cancel(): void {
		if (this._drag) {
			this._end(false);
		}
	}

	private _move(event: PointerEvent): void {
		const drag = this._drag;
		if (!drag || event.pointerId !== drag.pointer) {
			return;
		}
		if (!(event.buttons & 1)) {
			this._end(false); // It was let go out of the panel.
			return;
		}
		drag.x = event.clientX;
		if (!drag.isMoving) {
			if (Math.abs(drag.x - drag.startX) < threshold || this._list.childElementCount < 2) {
				return;
			}
			drag.places = [...this._list.children].filter(child => child instanceof HTMLElement).map(tab => ({ tab, left: tab.offsetLeft, width: tab.offsetWidth }));
			drag.from = drag.to = drag.places.findIndex(({ tab }) => tab === drag.tab);
			drag.isMoving = true;
			drag.tab.setPointerCapture(drag.pointer);
			drag.tab.classList.add('dragged');
			this._list.classList.add('dragging');
			this._scroll();
		}
		this._place();
	}

	/** Puts the tab under the mouse, and the others around it. */
	private _place(): void {
		const { places, from, tab, x, startX, startScroll } = this._drag!;
		const own = places[from];
		const first = places[0].left;
		const last = places[places.length - 1];
		const left = Math.min(Math.max(own.left + x - startX + this._list.scrollLeft - startScroll, first), last.left + last.width - own.width);
		tab.style.transform = `translateX(${left - own.left}px)`;
		// A neighbor makes room once the tab covers half of it, whatever their widths.
		const to = places.filter((place, index) => index < from ? left > place.left + place.width / 2 : index > from && left + own.width > place.left + place.width / 2).length;
		this._drag!.to = to;
		const room = places.length > 1 ? own.width + places[1].left - places[0].left - places[0].width : 0;
		places.forEach((place, index) => {
			if (index !== from) {
				const shift = index > from && index <= to ? -room : index < from && index >= to ? room : 0;
				place.tab.style.transform = shift ? `translateX(${shift}px)` : '';
			}
		});
	}

	/** Shows the tabs that are out of sight while the mouse stays at an end. */
	private _scroll(): void {
		const drag = this._drag;
		if (!drag?.isMoving) {
			return;
		}
		const { left, right } = this._list.getBoundingClientRect();
		const step = drag.x < left + scrollEdge ? -scrollStep : drag.x > right - scrollEdge ? scrollStep : 0;
		const before = this._list.scrollLeft;
		if (step) {
			this._list.scrollLeft += step;
			if (this._list.scrollLeft !== before) {
				this._place();
			}
		}
		drag.frame = requestAnimationFrame(() => this._scroll());
	}

	private _end(isDropped: boolean): void {
		const drag = this._drag!;
		this._drag = undefined;
		if (!drag.isMoving) {
			return;
		}
		cancelAnimationFrame(drag.frame ?? 0);
		this._skipsClick = true;
		setTimeout(() => this._skipsClick = false);
		this._list.classList.remove('dragging');
		drag.tab.classList.remove('dragged');
		for (const { tab } of drag.places) {
			tab.style.transform = '';
		}
		if (drag.tab.hasPointerCapture(drag.pointer)) {
			drag.tab.releasePointerCapture(drag.pointer);
		}
		if (isDropped && drag.to !== drag.from) {
			const others = drag.places.filter((_, index) => index !== drag.from);
			this._onDrop(drag.tab, others[drag.to]?.tab);
		}
		this._onEnd();
	}
}
