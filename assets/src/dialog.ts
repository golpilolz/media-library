// The popup's modal dialogs (native <dialog>, reused for every action).

import type {DialogButton} from './types.js'
import {LANG} from './lang.js'
import {escapeHtml} from './utils.js'

// Bumped by every showDialog()/closeDialog(): a close whose exit animation ends after the
// dialog was reopened must not close it.
const generations = new WeakMap<HTMLDialogElement, number>()
const bump = (dialog: HTMLDialogElement): number => {
    const generation = (generations.get(dialog) ?? 0) + 1
    generations.set(dialog, generation)
    return generation
}

// showModal(), also on a dialog still playing its exit animation (which is then dropped).
export const showDialog = (dialog: HTMLDialogElement) => {
    bump(dialog)
    dialog.classList.remove('ml-closing')
    if (!dialog.open) {
        dialog.showModal()
    }
}

// Close with an exit animation: the "ml-closing" class plays it (CSS), then the dialog closes
// and `done` runs. Right away when the dialog is already closed, nothing animates, or
// `animate` is false (a swipe already took the sheet off screen).
export const closeDialog = (dialog: HTMLDialogElement, done?: () => void, animate = true) => {
    if (!dialog.open) {
        done?.()
        return
    }
    const generation = bump(dialog)
    if (!animate) {
        dialog.close()
        done?.()
        return
    }
    dialog.classList.add('ml-closing')
    // The dialog's own animations only: a descendant's (the spinner) never ends.
    const animations = dialog.getAnimations().map(animation => animation.finished)
    const timeout = new Promise(resolve => setTimeout(resolve, 600))
    void Promise.race([Promise.allSettled(animations), timeout]).then(() => {
        if (generations.get(dialog) !== generation) {
            return
        }
        dialog.classList.remove('ml-closing')
        dialog.close()
        done?.()
    })
}

// Escape on a nested dialog: animate its exit instead of the native instant close.
export const closeOnCancel = (dialog: HTMLDialogElement, signal: AbortSignal) => {
    dialog.addEventListener('cancel', event => {
        if (event.target === dialog) {
            event.preventDefault()
            closeDialog(dialog)
        }
    }, {signal})
}

// Fill `dialog` and open it. A button's action may be async: it keeps the dialog open
// (and shows the error's message) when it throws.
export const openDialog = (dialog: HTMLDialogElement, title: string, body: string, buttons: DialogButton[], className = ''): HTMLDialogElement => {
    // No <form> here: the widget usually sits inside the page's Symfony form, where a nested
    // <form> is dropped by the HTML parser. All buttons are type="button" for the same reason.
    dialog.className = `ml-dialog ${className}`
    dialog.innerHTML = `<div class="ml-dialog-form">
        <header class="ml-dialog-title">${escapeHtml(title)}</header>
        <div class="ml-dialog-body">${body}</div>
        <p class="ml-dialog-error" hidden></p>
        <footer class="ml-dialog-buttons">${buttons.map((button, index) =>
        `<button type="button" class="ml-btn ${button.className ?? ''}" data-index="${index}">${escapeHtml(button.label)}</button>`).join('')}
        </footer>
    </div>`

    const error = dialog.querySelector<HTMLElement>('.ml-dialog-error')
    const run = async (button: DialogButton, element: HTMLButtonElement) => {
        error.hidden = true
        element.disabled = true
        try {
            await button.action?.(dialog)
            closeDialog(dialog)
        } catch (e) {
            error.textContent = e instanceof Error ? e.message : LANG.errorAction
            error.hidden = false
        } finally {
            element.disabled = false
        }
    }

    const elements = [...dialog.querySelectorAll<HTMLButtonElement>('.ml-dialog-buttons button')]
    elements.forEach(element => {
        element.addEventListener('click', () => run(buttons[Number(element.dataset.index)], element))
    })
    // Enter in an input triggers the last (primary) button.
    dialog.querySelector('.ml-dialog-body').addEventListener('keydown', (event: KeyboardEvent) => {
        if (event.key === 'Enter' && (event.target as HTMLElement).matches('input')) {
            event.preventDefault()
            const primary = elements[elements.length - 1]
            if (!primary.disabled) {
                run(buttons[buttons.length - 1], primary)
            }
        }
    })

    showDialog(dialog)
    return dialog
}

export const nameField = (value = ''): string => `<label class="ml-label">${LANG.name}
    <input type="text" class="ml-input" name="name" value="${escapeHtml(value)}" required autofocus>
</label>`

// The trimmed value of nameField()'s input; throws (shown in the dialog) when it's blank.
export const readName = (dialog: HTMLDialogElement): string => {
    const name = dialog.querySelector<HTMLInputElement>('[name="name"]').value.trim()
    if (name === '') {
        throw new Error(LANG.emptyName)
    }
    return name
}

// As in the Finder: the name is selected without its extension, ready to be typed over.
export const selectName = (dialog: HTMLDialogElement) => {
    const input = dialog.querySelector<HTMLInputElement>('[name="name"]')
    const dot = input.value.lastIndexOf('.')
    input.focus()
    input.setSelectionRange(0, dot > 0 ? dot : input.value.length)
}
