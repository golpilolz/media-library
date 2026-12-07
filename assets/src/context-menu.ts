// The hand-made context menu (right-click, the ContextMenu key or the "Actions" button).
// It's position: fixed, see CLAUDE.md about transforms on ancestors.

import type {MenuItem} from './types.js'
import {escapeHtml} from './utils.js'

// Element that had the focus when each menu opened: it gets it back when the menu closes.
const openers = new WeakMap<HTMLElement, HTMLElement>()

// Where supported, the menu is a manual popover: it's shown in the top layer, above the modal
// panel and outside its containing block, so a transform on the panel doesn't offset it.
// `hidden` stays in sync either way (it's what hides the menu without popover support).
const POPOVER = typeof HTMLElement !== 'undefined' && 'showPopover' in HTMLElement.prototype
// The Popover API, missing from the DOM typings of the TypeScript this package uses.
type Popover = HTMLElement & { showPopover(): void, hidePopover(): void }

export const openContextMenu = (menu: HTMLElement, items: MenuItem[], x: number, y: number) => {
    if (document.activeElement instanceof HTMLElement && !menu.contains(document.activeElement)) {
        openers.set(menu, document.activeElement)
    }
    menu.innerHTML = items.map((item, index) =>
        (item.danger && index > 0 ? '<hr class="ml-context-separator">' : '')
        + `<button type="button" role="${item.checked === undefined ? 'menuitem' : 'menuitemradio'}"${item.checked === undefined ? '' : ` aria-checked="${item.checked}"`} class="ml-context-item${item.danger ? ' ml-context-item--danger' : ''}${item.checked === undefined ? '' : ' ml-context-item--radio'}" data-index="${index}" tabindex="-1">${escapeHtml(item.label)}</button>`).join('')
    const buttons = [...menu.querySelectorAll<HTMLButtonElement>('.ml-context-item')]
    buttons.forEach(button => {
        button.addEventListener('click', () => {
            // Back to the opener first, so a dialog the action opens returns the focus there.
            closeContextMenu(menu, true)
            items[Number(button.dataset.index)].action()
        })
    })
    // Arrow keys, Home and End move between items; Tab and Escape leave the menu.
    menu.onkeydown = (event: KeyboardEvent) => {
        // Handled here, on keydown: preventing it stops the popup <dialog>'s cancel, which Chrome
        // doesn't always let a page cancel (only once per user activation).
        if (event.key === 'Escape') {
            event.preventDefault()
            closeContextMenu(menu, true)
            return
        }
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
        const next = {
            ArrowDown: (index + 1) % buttons.length,
            ArrowUp: (index - 1 + buttons.length) % buttons.length,
            Home: 0,
            End: buttons.length - 1,
        }[event.key]
        if (next !== undefined) {
            event.preventDefault()
            buttons[next].focus()
        } else if (event.key === 'Tab') {
            event.preventDefault()
            closeContextMenu(menu, true)
        }
    }
    menu.hidden = false
    if (POPOVER) {
        menu.setAttribute('popover', 'manual')
        if (!menu.matches(':popover-open')) {
            (menu as Popover).showPopover()
        }
    }

    // Keep the menu inside the viewport.
    const {innerWidth, innerHeight} = window
    const {width, height} = menu.getBoundingClientRect()
    const left = Math.max(4, Math.min(x, innerWidth - width - 4))
    const top = Math.max(4, Math.min(y, innerHeight - height - 4))
    menu.style.left = `${left}px`
    menu.style.top = `${top}px`
    // The entrance grows from the pointer (or the button), even when the menu was pushed back
    // inside the viewport.
    menu.style.transformOrigin = `${x - left}px ${y - top}px`
    buttons[0]?.focus()
}

export const isContextMenuOpen = (menu: HTMLElement | null): boolean => menu !== null && !menu.hidden

// `restoreFocus`: give the focus back to the menu's opener (keyboard close, item chosen).
export const closeContextMenu = (menu: HTMLElement | null, restoreFocus = false) => {
    if (!menu || menu.hidden) {
        return
    }
    if (POPOVER && menu.matches(':popover-open')) {
        (menu as Popover).hidePopover()
    }
    menu.hidden = true
    const opener = openers.get(menu)
    openers.delete(menu)
    if (restoreFocus && opener?.isConnected) {
        opener.focus({preventScroll: true})
    }
}
