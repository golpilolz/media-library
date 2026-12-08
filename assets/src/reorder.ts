// Reordering of the multiple widget's preview tiles: drag one (a mouse after a few pixels, a
// finger or pen after a long press, so a swipe still scrolls the page), or focus it and use the
// arrow keys. The tiles sit in equal grid slots, so a drag only permutes which tile fills which
// slot: the slots are measured once, when the drag starts.

const ITEM = '.ml-preview-item'
const LONG_PRESS = 350
const SLOP = 6
const SETTLE = 200
const EASE = 'cubic-bezier(.2, 0, 0, 1)'

export interface Reorder {
    destroy(): void
}

// `onChange` runs after a drop or a key press that changed the order, with the moved tile.
export function mountReorder(list: HTMLElement, onChange: (item: HTMLElement) => void): Reorder {
    const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const items = () => [...list.querySelectorAll<HTMLElement>(ITEM)]

    // Slide the other tiles from where they're drawn to their new place (FLIP).
    const flip = (move: () => void, skip?: HTMLElement) => {
        const before = new Map(items().map(item => [item, item.getBoundingClientRect()]))
        move()
        if (reduced()) {
            return
        }
        for (const item of items()) {
            const from = before.get(item)
            if (item === skip || !from) {
                continue
            }
            const to = item.getBoundingClientRect()
            const dx = from.left - to.left
            const dy = from.top - to.top
            if (dx || dy) {
                item.animate({transform: [`translate(${dx}px, ${dy}px)`, 'none']}, {duration: SETTLE, easing: EASE})
            }
        }
    }

    // ---- Pointer ----

    let pending: {item: HTMLElement, pointerId: number, x: number, y: number, touch: boolean} | null = null
    let timer = 0
    let drag: {item: HTMLElement, start: number, index: number, dx: number, dy: number, slots: DOMRect[], origin: DOMRect} | null = null

    // The grid's position, so the slots follow a page scrolled during the drag.
    const gridRect = () => (list.parentElement ?? list).getBoundingClientRect()

    const begin = (x: number, y: number) => {
        if (!pending) {
            return
        }
        const {item, pointerId} = pending
        pending = null
        const all = items()
        const rect = item.getBoundingClientRect()
        const origin = gridRect()
        drag = {
            item,
            start: all.indexOf(item),
            index: all.indexOf(item),
            dx: x - rect.left,
            dy: y - rect.top,
            slots: all.map(other => other.getBoundingClientRect()),
            origin,
        }
        try {
            item.setPointerCapture(pointerId)
        } catch {
            // The pointer is already gone: the next pointerup/cancel ends the drag.
        }
        item.classList.add('ml-dragging')
        list.classList.add('ml-reordering')
        follow(x, y)
    }

    // Slot i, moved by however much the page scrolled since the drag started.
    const slot = (i: number): {left: number, top: number, width: number, height: number} => {
        const now = gridRect()
        const s = drag.slots[i]
        return {left: s.left + now.left - drag.origin.left, top: s.top + now.top - drag.origin.top, width: s.width, height: s.height}
    }

    const follow = (x: number, y: number) => {
        // The slot nearest the dragged tile's center.
        const width = drag.slots[0].width
        const height = drag.slots[0].height
        const cx = x - drag.dx + width / 2
        const cy = y - drag.dy + height / 2
        let nearest = drag.index
        let best = Infinity
        drag.slots.forEach((_, i) => {
            const s = slot(i)
            const distance = (s.left + s.width / 2 - cx) ** 2 + (s.top + s.height / 2 - cy) ** 2
            if (distance < best) {
                best = distance
                nearest = i
            }
        })
        if (nearest !== drag.index) {
            const {item} = drag
            const others = items().filter(other => other !== item)
            flip(() => others[nearest] ? others[nearest].before(item) : others[others.length - 1].after(item), item)
            drag.index = nearest
        }
        const s = slot(drag.index)
        drag.item.style.translate = `${x - drag.dx - s.left}px ${y - drag.dy - s.top}px`
    }

    const drop = () => {
        if (!drag) {
            return
        }
        const {item, start, index} = drag
        drag = null
        list.classList.remove('ml-reordering')
        const from = item.style.translate || '0px 0px'
        item.style.translate = ''
        const done = () => item.classList.remove('ml-dragging')
        if (reduced()) {
            done()
        } else {
            item.animate({translate: [from, '0px 0px']}, {duration: SETTLE, easing: EASE}).finished.then(done, done)
        }
        if (index !== start) {
            onChange(item)
        }
    }

    const cancelPending = () => {
        clearTimeout(timer)
        pending = null
    }

    // Registered for good, not when a drag starts: a touchmove listener added during the touch
    // can't cancel its scroll anymore (the browser checks for one at touchstart). And on the grid:
    // the multiple widget's list is `display: contents`, a box-less element the browser doesn't
    // count, so its touchmoves would come uncancelable.
    const touchRoot = list.parentElement ?? list
    const onTouchMove = (event: TouchEvent) => {
        if (drag && event.cancelable) {
            event.preventDefault()
        }
    }

    const onPointerDown = (event: PointerEvent) => {
        const target = event.target as HTMLElement
        const item = target.closest<HTMLElement>(ITEM)
        if (drag || !item || !event.isPrimary || event.button !== 0 || target.closest('button') || items().length < 2) {
            return
        }
        const touch = event.pointerType !== 'mouse'
        pending = {item, pointerId: event.pointerId, x: event.clientX, y: event.clientY, touch}
        if (touch) {
            timer = window.setTimeout(() => begin(pending.x, pending.y), LONG_PRESS)
        } else {
            // Keep the moves (and the release) even when a fast mouse leaves the tiles.
            item.setPointerCapture(event.pointerId)
        }
    }

    const onPointerMove = (event: PointerEvent) => {
        if (drag) {
            follow(event.clientX, event.clientY)
            return
        }
        if (!pending || event.pointerId !== pending.pointerId) {
            return
        }
        const moved = Math.hypot(event.clientX - pending.x, event.clientY - pending.y) > SLOP
        if (moved && pending.touch) {
            // Moved before the long press: it's a scroll.
            cancelPending()
        } else if (moved) {
            begin(event.clientX, event.clientY)
        } else if (pending.touch) {
            pending.x = event.clientX
            pending.y = event.clientY
        }
    }

    const onPointerUp = () => {
        cancelPending()
        drop()
    }

    // A long press would otherwise open the image's menu (Android) before the drag starts.
    const onContextMenu = (event: Event) => {
        if (pending?.touch || drag) {
            event.preventDefault()
        }
    }

    // The browser's own drag of the image would take over the mouse.
    const onDragStart = (event: Event) => event.preventDefault()

    // ---- Keyboard ----

    const onKeyDown = (event: KeyboardEvent) => {
        const item = event.target as HTMLElement
        if (!item.matches?.(ITEM) || event.altKey || event.ctrlKey || event.metaKey) {
            return
        }
        const all = items()
        const index = all.indexOf(item)
        const rtl = getComputedStyle(list).direction === 'rtl'
        const step: Record<string, number> = {
            ArrowLeft: rtl ? 1 : -1, ArrowUp: -1, ArrowRight: rtl ? -1 : 1, ArrowDown: 1,
            Home: -index, End: all.length - 1 - index,
        }
        if (!(event.key in step)) {
            return
        }
        event.preventDefault()
        const to = Math.max(0, Math.min(all.length - 1, index + step[event.key]))
        if (to === index) {
            return
        }
        flip(() => to < index ? all[to].before(item) : all[to].after(item))
        // Moving the element in the DOM drops its focus.
        item.focus({preventScroll: true})
        onChange(item)
    }

    list.addEventListener('pointerdown', onPointerDown)
    list.addEventListener('pointermove', onPointerMove)
    list.addEventListener('pointerup', onPointerUp)
    list.addEventListener('pointercancel', onPointerUp)
    list.addEventListener('contextmenu', onContextMenu)
    list.addEventListener('dragstart', onDragStart)
    touchRoot.addEventListener('touchmove', onTouchMove, {passive: false})
    list.addEventListener('keydown', onKeyDown)

    return {
        destroy() {
            cancelPending()
            drop()
            list.removeEventListener('pointerdown', onPointerDown)
            list.removeEventListener('pointermove', onPointerMove)
            list.removeEventListener('pointerup', onPointerUp)
            list.removeEventListener('pointercancel', onPointerUp)
            list.removeEventListener('contextmenu', onContextMenu)
            list.removeEventListener('dragstart', onDragStart)
            touchRoot.removeEventListener('touchmove', onTouchMove)
            list.removeEventListener('keydown', onKeyDown)
        },
    }
}
