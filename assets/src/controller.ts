'use strict';

import {Controller} from '@hotwired/stimulus';
import type {MediaFile, MediaFileInfo, MediaFolder, MenuItem, DialogButton} from './types.js'
import {LANG} from './lang.js'
import {byName, escapeHtml, EVENT_PREFIX, extension, fileMeta, iconFor, isImage, ROOT} from './utils.js'
import {fetchFileInfo, fetchFolderFiles, fetchJson, HttpError, postJson, uploadFile, withQuery} from './api.js'
import {closeDialog, closeOnCancel, labelForm, openDialog, readTitle, showDialog} from './dialog.js'
import {closeContextMenu, isContextMenuOpen, openContextMenu} from './context-menu.js'
import {layoutTemplate, previewTemplate} from './templates.js'
import {infoTemplate} from './info.js'
import {createUploadZone, type UploadZone} from './upload.js'
import {mountSheet, type Sheet} from './sheet.js'
import {CROP_TYPES, cropTemplate, cropToBlob, isCroppable, mountCropper, type Cropper} from './crop.js'
import {mountReorder, type Reorder} from './reorder.js'

// The popup's Stimulus controller: state, rendering and actions. Markup and the
// self-contained pieces (dialogs, context menu, cropper, upload, HTTP calls) live in the sibling modules.
export default class extends Controller {
    static targets = ['input', 'popup', 'content', 'preview', 'empty', 'filled', 'count', 'undo', 'status']
    static values = {
        foldersUrl: String,
        // Empty (e.g. a theme's own widget markup without it): every file comes with the folders.
        folderFilesUrl: {type: String, default: ''},
        uploadUrl: {type: String, default: ''},
        folderUrl: {type: String, default: ''},
        renameFileUrl: {type: String, default: ''},
        renameFolderUrl: {type: String, default: ''},
        moveFileUrl: {type: String, default: ''},
        deleteFileUrl: {type: String, default: ''},
        fileInfoUrl: {type: String, default: ''},
        csrfToken: {type: String, default: ''},
        multiple: {type: Boolean, default: false},
    }

    declare readonly inputTargets: HTMLInputElement[]
    declare readonly popupTarget: HTMLDialogElement
    declare readonly contentTarget: HTMLElement
    declare readonly hasPreviewTarget: boolean
    declare readonly previewTarget: HTMLElement
    declare readonly emptyTargets: HTMLElement[]
    declare readonly filledTargets: HTMLElement[]
    declare readonly hasCountTarget: boolean
    declare readonly countTarget: HTMLElement
    declare readonly hasUndoTarget: boolean
    declare readonly undoTarget: HTMLElement
    declare readonly hasStatusTarget: boolean
    declare readonly statusTarget: HTMLElement
    declare readonly foldersUrlValue: string
    declare readonly folderFilesUrlValue: string
    declare readonly uploadUrlValue: string
    declare readonly folderUrlValue: string
    declare readonly renameFileUrlValue: string
    declare readonly renameFolderUrlValue: string
    declare readonly moveFileUrlValue: string
    declare readonly deleteFileUrlValue: string
    declare readonly fileInfoUrlValue: string
    declare readonly csrfTokenValue: string
    declare readonly multipleValue: boolean

    private folders: MediaFolder[] = []
    private activeFolderId: number = ROOT
    private openFolderIds = new Set<number>()
    private selectedFileIds = new Set<number>()
    private highlightedFolderId: number | null = null
    private sortAsc = true
    private rendered = false
    private abort: AbortController | null = null
    private dropzone: UploadZone | null = null
    private sheet: Sheet | null = null
    private reorder: Reorder | null = null
    // Set by a swipe that took the sheet off screen: close() then skips the exit animation.
    private swiped = false
    // Bumped by every open()/close(): an open() whose await resumes after a newer
    // open() or a close() must stop, or it would re-render or attach a second Dropzone.
    private session = 0
    // What "Retirer" / "Tout retirer" took out of the field, while its undo is offered.
    private undoIds: number[] = []
    private undoPreview = ''
    private undoTimer = 0
    private opened = false
    // Pointer of the last press in the popup ("touch": a tap opens a folder), and until when a
    // dblclick is ignored (the second tap of a habitual double tap lands in the opened folder).
    private lastPointerType = ''
    private ignoreDblClickUntil = 0
    // Per-folder file loading: requests in flight, and folders whose last load failed.
    private loadingFiles = new WeakMap<MediaFolder, Promise<void>>()
    private failedFiles = new WeakSet<MediaFolder>()

    connect() {
        this.toggleButtons()
        if (this.multipleValue && this.hasPreviewTarget) {
            this.reorder = mountReorder(this.previewTarget, item => this.reordered(item))
        }
        this.dispatchEvent('connect')
    }

    disconnect() {
        clearTimeout(this.undoTimer)
        this.reorder?.destroy()
        this.reorder = null
        this.teardown()
    }

    // ---- Stimulus actions ------------------------------------------------

    async open() {
        const session = ++this.session
        if (!this.rendered) {
            this.contentTarget.innerHTML = layoutTemplate(this.uploadUrlValue !== '')
            this.bindEvents()
            this.rendered = true
        }
        this.hideUndo()
        this.selectedFileIds = new Set(this.inputValues())
        this.clearSearch()
        // The chrome stays usable while loading (close, swipe the sheet): only the tree and the
        // grid wait, and the grid says so.
        this.find('.ml-tree').replaceChildren()
        this.find('.ml-content').innerHTML = `<p class="ml-grid-status" role="status"><span class="ml-spinner" aria-hidden="true"></span>${LANG.loadingLibrary}</p>`
        const uploadButton = this.contentTarget.querySelector<HTMLButtonElement>('[data-ml-action="upload"]')
        if (uploadButton) {
            uploadButton.disabled = true
        }

        // A native modal <dialog>: top layer, inert page behind, focus kept inside, Escape = cancel.
        this.sheet?.reset()
        showDialog(this.popupTarget)
        this.opened = true
        // Start on the grid rather than on the close button: Tab then goes through the tiles.
        this.find('.ml-content').focus({preventScroll: true})

        let folders: MediaFolder[] | null = null
        try {
            // With the folder_files endpoint, folders come without files: each folder's files
            // are loaded when it's opened (loadFiles), not the whole library at once.
            folders = await fetchJson<MediaFolder[]>(this.lazyFiles() ? withQuery(this.foldersUrlValue, {files: '0'}) : this.foldersUrlValue)
        } catch (error) {
            console.error(error)
        }
        if (session !== this.session) {
            return
        }
        if (folders === null) {
            this.find('.ml-content').innerHTML = `<p class="ml-grid-status" role="alert">${LANG.errorLoadLibrary}
                <button type="button" class="ml-btn" data-ml-action="reload">${LANG.retry}</button></p>`
            this.dispatchEvent('showPopup')
            return
        }
        this.setFolders(folders)

        this.render()
        void this.loadFiles(this.activeFolderId)
        await this.initDropzone(session)
        this.dispatchEvent('showPopup')
    }

    // Also run when the dialog closes on its own (a browser may force-close it on Escape).
    close() {
        if (!this.opened) {
            return
        }
        this.opened = false
        this.session++
        this.closeContextMenu()
        this.clearAlerts()
        this.destroyDropzone()
        this.sheet?.reset()
        // The focus goes back once the dialog is closed: the page is inert until then.
        closeDialog(this.popupTarget, () => this.focusOpener(), !this.swiped)
        this.swiped = false
        this.dispatchEvent('closePopup')
    }

    clear() {
        const ids = this.inputValues()
        const preview = this.hasPreviewTarget ? this.previewTarget.innerHTML : ''
        this.writeValue([])
        this.dispatchEvent('clear')
        this.offerUndo(ids, preview)
    }

    // Put back what the last clear() removed: the ids and their previews (the files may not be
    // loaded in the popup, so the preview markup is kept as it was).
    undo() {
        const ids = this.undoIds
        if (ids.length === 0) {
            return
        }
        const preview = this.undoPreview
        this.hideUndo()
        this.writeInputs(ids)
        if (this.hasPreviewTarget) {
            this.previewTarget.innerHTML = preview
        }
        this.toggleButtons()
        this.dispatchEvent('restore', {ids})
        this.element.querySelector<HTMLElement>(`[data-action~="${this.identifier}#clear"]`)?.focus({preventScroll: true})
    }

    // Undo for a few seconds (8s, or until the focus leaves it: there's time to reach it with the
    // keyboard). The clear button just got hidden, so the focus moves to "Annuler".
    private offerUndo(ids: number[], preview: string) {
        if (!this.hasUndoTarget || ids.length === 0) {
            return
        }
        this.undoIds = ids
        this.undoPreview = preview
        this.undoTarget.hidden = false
        const button = this.undoTarget.querySelector('button')
        button?.focus({preventScroll: true})
        clearTimeout(this.undoTimer)
        this.undoTimer = window.setTimeout(() => {
            if (this.undoTarget.contains(document.activeElement)) {
                // Unless another clear() replaced this undo in the meantime.
                this.undoTarget.addEventListener('focusout', () => this.undoIds === ids && this.hideUndo(), {once: true})
            } else {
                this.hideUndo()
            }
        }, 8000)
    }

    // Any other change to the field ends the undo.
    private hideUndo() {
        clearTimeout(this.undoTimer)
        this.undoIds = []
        this.undoPreview = ''
        if (!this.hasUndoTarget || this.undoTarget.hidden) {
            return
        }
        const focused = this.undoTarget.contains(document.activeElement)
        this.undoTarget.hidden = true
        if (focused) {
            [...this.emptyTargets].find(element => !element.hidden)?.focus({preventScroll: true})
        }
    }

    // Multiple: remove one file from the selection (preview tile's × button).
    remove({params: {id}}: { params: { id: number } }) {
        this.unselect(id)
        this.dispatchEvent('remove', {id})
    }

    // ---- Data ------------------------------------------------------------

    private setFolders(folders: MediaFolder[]) {
        // files undefined = not loaded yet (lazy mode).
        this.folders = folders.map(folder => ({...folder, parent: folder.parent ?? ROOT, files: folder.files ?? (this.lazyFiles() ? undefined : [])}))

        const active = this.folders.find(folder => folder.active)
        if (active) {
            this.activeFolderId = active.id
        } else if (!this.getFolder(this.activeFolderId)) {
            this.activeFolderId = ROOT
        }
        for (const folder of this.folders) {
            if (folder.open) {
                this.openFolderIds.add(folder.id)
            }
        }
        this.openAncestors(this.activeFolderId)
    }

    private getFolder(id: number | null): MediaFolder | undefined {
        return this.folders.find(folder => folder.id === id)
    }

    private getChildFolders(parent: number): MediaFolder[] {
        return this.folders.filter(folder => folder.parent === parent)
    }

    private getFile(id: number): MediaFile | undefined {
        for (const folder of this.folders) {
            const file = folder.files?.find(file => file.id === id)
            if (file) {
                return file
            }
        }
        return undefined
    }

    private getFileFolder(id: number): MediaFolder | undefined {
        return this.folders.find(folder => folder.files?.some(file => file.id === id))
    }

    private openAncestors(id: number) {
        let folder = this.getFolder(id)
        while (folder && folder.parent !== ROOT) {
            this.openFolderIds.add(folder.parent)
            folder = this.getFolder(folder.parent)
        }
    }

    // ---- Rendering -------------------------------------------------------

    private render() {
        this.renderUploadButton()
        this.renderTree()
        this.renderBreadcrumb()
        this.renderContent()
    }

    // A file needs a folder: at the root the button is disabled (and says why) instead of failing.
    // Under "Ce dossier est vide": what can be done here. Upload has a visible button (the
    // toolbar's is an icon whose name is only a tooltip, absent on touch screens), and the drag
    // hint only shows where there's a mouse to drag with. At the root, which can't hold files,
    // the way forward is a folder.
    private emptyActions(): string {
        const upload = this.uploadUrlValue !== ''
        if (this.activeFolderId === ROOT) {
            return `${upload ? `<p class="ml-empty-hint">${LANG.emptyRoot}</p>` : ''}
                <button type="button" class="ml-btn ml-btn-primary ml-empty-action" data-ml-action="new-folder">${LANG.newFolder}</button>`
        }
        if (!upload) {
            return ''
        }
        return `<button type="button" class="ml-btn ml-btn-primary ml-empty-action" data-ml-action="upload">${LANG.upload}</button>
            <p class="ml-empty-hint ml-empty-hint--drop">${LANG.emptyFolderDrop}</p>`
    }

    private renderUploadButton() {
        const button = this.contentTarget.querySelector<HTMLButtonElement>('[data-ml-action="upload"]')
        if (button) {
            const root = this.activeFolderId === ROOT
            button.disabled = root
            button.title = root ? LANG.uploadRootDisabled : LANG.upload
        }
    }

    private renderBreadcrumb() {
        const path: MediaFolder[] = []
        let folder = this.getFolder(this.activeFolderId)
        while (folder) {
            path.unshift(folder)
            folder = this.getFolder(folder.parent)
        }
        const crumbs = [{id: ROOT, name: LANG.root}, ...path]
        const breadcrumb = this.find('.ml-breadcrumb')
        // A crumb that had the focus is replaced: hand it to the grid of the folder it opened.
        if (breadcrumb.contains(document.activeElement)) {
            this.find('.ml-content').focus({preventScroll: true})
        }
        breadcrumb.innerHTML = crumbs.map((crumb, index) => index === crumbs.length - 1
            ? `<span class="ml-crumb ml-crumb--current" aria-current="page">${escapeHtml(crumb.name)}</span>`
            : `<button type="button" class="ml-crumb" data-ml-action="navigate" data-folder-id="${crumb.id}">${escapeHtml(crumb.name)}</button><span class="ml-crumb-separator" aria-hidden="true">›</span>`).join('')
        const search = this.find<HTMLInputElement>('.ml-search')
        search.placeholder = LANG.searchIn(crumbs[crumbs.length - 1].name)
        search.setAttribute('aria-label', search.placeholder)
    }

    private updateFooter() {
        const count = this.selectedFileIds.size
        this.find('.ml-status').textContent = count === 0 ? LANG.noSelection : count === 1 ? LANG.oneSelected : LANG.manySelected(count)
        this.find<HTMLButtonElement>('[data-ml-action="validate"]').disabled = count === 0
    }

    private renderTree() {
        const tree = this.find('.ml-tree')
        const branch = (parent: number): string => {
            const children = this.getChildFolders(parent).sort(byName(true))
            if (children.length === 0) {
                return ''
            }
            return `<ul>${children.map(folder => {
                const hasChildren = this.getChildFolders(folder.id).length > 0
                const open = this.openFolderIds.has(folder.id)
                const classes = ['ml-tree-item', open ? 'open' : '', folder.id === this.activeFolderId ? 'active' : ''].join(' ')
                return `<li class="${classes}" data-folder-id="${folder.id}">
                    ${hasChildren ? `<button type="button" class="ml-expand" data-ml-action="toggle" aria-label="${open ? LANG.collapse : LANG.expand} ${escapeHtml(folder.name)}" aria-expanded="${open}">›</button>` : '<span class="ml-expand"></span>'}
                    ${label(folder.id, folder.name, open ? 'icon-folder-open' : 'icon-folder')}
                    ${hasChildren ? branch(folder.id) : ''}
                </li>`
            }).join('')}</ul>`
        }
        const label = (id: number, name: string, icon: string) =>
            `<button type="button" class="ml-tree-label" data-ml-action="navigate"${id === this.activeFolderId ? ' aria-current="true"' : ''}><span class="${icon}" aria-hidden="true"></span> ${escapeHtml(name)}</button>`

        // Keep the focus on the same row's button through the re-render.
        const focused = tree.contains(document.activeElement) ? document.activeElement as HTMLElement : null
        const focusedId = focused?.closest<HTMLElement>('[data-folder-id]')?.dataset.folderId
        const focusedPart = focused?.classList.contains('ml-expand') ? '.ml-expand' : '.ml-tree-label'

        tree.innerHTML = `<ul><li class="ml-tree-item open ${this.activeFolderId === ROOT ? 'active' : ''}" data-folder-id="${ROOT}">
            <span class="ml-expand"></span>
            ${label(ROOT, LANG.root, 'icon-folder-open')}
            ${branch(ROOT)}
        </li></ul>`

        if (focusedId !== undefined) {
            tree.querySelector<HTMLElement>(`[data-folder-id="${focusedId}"] > ${focusedPart}`)?.focus({preventScroll: true})
        }
    }

    private renderContent() {
        const content = this.find('.ml-content')
        const folders = this.getChildFolders(this.activeFolderId).sort(byName(this.sortAsc))
        const files = [...(this.getFolder(this.activeFolderId)?.files ?? [])].sort(byName(this.sortAsc))

        this.highlightedFolderId = null
        // A focused tile is about to be replaced: keep the focus in the grid.
        if (content.contains(document.activeElement)) {
            content.focus({preventScroll: true})
        }

        // Tiles are buttons: Tab reaches them, Space/Enter select a file (aria-pressed), Enter
        // opens a folder, the ContextMenu key (or Shift+F10) opens the actions menu.
        const folderTiles = folders.map(folder => `
            <button type="button" class="ml-item ml-folder" data-folder-id="${folder.id}" title="${escapeHtml(folder.name)}">
                <span class="ml-thumb ml-thumb--folder"><span class="icon-folder" aria-hidden="true"></span></span>
                <span class="ml-title">${escapeHtml(folder.name)}</span>
            </button>`).join('')

        // Files not loaded yet (lazy mode): the subfolders, then a spinner, or the error and a retry.
        const current = this.getFolder(this.activeFolderId)
        if (current && current.files === undefined) {
            content.innerHTML = folderTiles + (this.failedFiles.has(current)
                ? `<p class="ml-grid-status" role="alert">${LANG.errorLoadFolder}
                    <button type="button" class="ml-btn" data-ml-action="retry">${LANG.retry}</button></p>`
                : `<p class="ml-grid-status" role="status"><span class="ml-spinner" aria-hidden="true"></span>${LANG.loadingFolder}</p>`)
            this.updateFooter()
            return
        }

        if (folders.length === 0 && files.length === 0) {
            content.innerHTML = `<div class="ml-empty">
                <span class="ml-empty-icon icon-folder-open" aria-hidden="true"></span>
                <p class="ml-empty-title">${LANG.emptyFolder}</p>
                ${this.emptyActions()}
            </div>`
            this.updateFooter()
            return
        }

        content.innerHTML = folderTiles
            + files.map(file => {
                const selected = this.selectedFileIds.has(file.id)
                return `
            <button type="button" class="ml-item ml-file ${selected ? 'active' : ''}" aria-pressed="${selected}" data-file-id="${file.id}" title="${escapeHtml(file.name)}">
                <span class="ml-thumb ml-thumb--${isImage(file) ? 'picture' : iconFor(file)}">
                    ${isImage(file) ? `<img src="${escapeHtml(file.url)}" alt="" loading="lazy" decoding="async">` : ''}
                </span>
                <span class="ml-title">${escapeHtml(file.name)}</span>
                ${fileMeta(file).length ? `<span class="ml-meta">${fileMeta(file).map(part => `<span>${escapeHtml(part)}</span>`).join('<span class="ml-meta-sep"> · </span>')}</span>` : ''}
            </button>`
            }).join('')
            + '<p class="ml-no-results" role="status" hidden></p>'
        // The search survives a re-render in the same folder (rename, upload, move, sort…).
        this.filter(this.find<HTMLInputElement>('.ml-search').value)
        this.updateFooter()
    }

    private clearSearch() {
        this.find<HTMLInputElement>('.ml-search').value = ''
    }

    // ---- Events ----------------------------------------------------------

    private bindEvents() {
        this.abort = new AbortController()
        const signal = this.abort.signal
        const root = this.contentTarget

        root.addEventListener('pointerdown', event => this.lastPointerType = (event as PointerEvent).pointerType, {signal})
        root.addEventListener('click', event => this.onClick(event as MouseEvent), {signal})
        root.addEventListener('dblclick', event => this.onDblClick(event as MouseEvent), {signal})
        root.addEventListener('contextmenu', event => this.onContextMenu(event as MouseEvent), {signal})
        root.addEventListener('keydown', event => {
            const target = event.target as HTMLElement
            if (event.key !== 'Enter') {
                return
            }
            // Enter in the search box must not submit the surrounding Symfony form.
            if (target.matches('.ml-search')) {
                event.preventDefault()
            }
            // Enter on a folder tile opens it (a click only highlights it).
            if (target.matches('.ml-content .ml-folder')) {
                event.preventDefault()
                this.navigate(Number(target.dataset.folderId))
            }
        }, {signal})
        root.addEventListener('input', event => {
            if ((event.target as HTMLElement).matches('.ml-search')) {
                this.filter((event.target as HTMLInputElement).value)
            }
        }, {signal})
        // Files picked with the "Importer" button.
        root.addEventListener('change', event => {
            const input = event.target as HTMLInputElement
            if (input.matches('.ml-upload-input')) {
                this.dropzone?.addFiles([...(input.files ?? [])])
                input.value = ''
            }
        }, {signal})
        document.addEventListener('click', event => {
            // The "Actions" and sort buttons open the menu: this same click must not close it.
            if (!(event.target as HTMLElement).closest('.ml-context-menu, [data-ml-action="actions"], [data-ml-action="sort"]')) {
                this.closeContextMenu()
            }
        }, {signal})
        // Escape on the panel itself (nested dialogs handle their own): close the menu, else the popup.
        this.popupTarget.addEventListener('cancel', event => {
            if (event.target !== this.popupTarget) {
                return
            }
            event.preventDefault()
            const menu = this.find('.ml-context-menu')
            if (isContextMenuOpen(menu)) {
                closeContextMenu(menu, true)
            } else {
                this.close()
            }
        }, {signal})
        this.popupTarget.addEventListener('close', event => {
            if (event.target === this.popupTarget) {
                this.close()
            }
        }, {signal})
        this.find('.ml-content').addEventListener('scroll', () => this.closeContextMenu(), {signal})
        this.find('.ml-zoom').addEventListener('click', event => closeDialog(event.currentTarget as HTMLDialogElement), {signal})
        closeOnCancel(this.find<HTMLDialogElement>('.ml-zoom'), signal)
        closeOnCancel(this.find<HTMLDialogElement>('.ml-dialog'), signal)
        this.sheet = mountSheet(this.popupTarget, this.find('.ml-header'), {
            signal,
            onStart: () => this.closeContextMenu(),
            onDismiss: () => {
                this.swiped = true
                this.close()
            },
        })
    }

    private teardown() {
        this.opened = false
        this.session++
        this.abort?.abort()
        this.abort = null
        this.sheet?.reset()
        this.sheet = null
        this.destroyDropzone()
        this.rendered = false
    }

    private onClick(event: MouseEvent) {
        const target = event.target as HTMLElement
        const action = target.closest<HTMLElement>('[data-ml-action]')?.dataset.mlAction
        const folderId = Number(target.closest<HTMLElement>('[data-folder-id]')?.dataset.folderId)

        switch (action) {
            case 'sort': {
                // One button with a menu: a rarely changed setting doesn't need two toolbar slots.
                const {left, bottom} = target.closest('[data-ml-action]').getBoundingClientRect()
                openContextMenu(this.find('.ml-context-menu'), [
                    {label: LANG.sortAsc, checked: this.sortAsc, action: () => this.setSort(true)},
                    {label: LANG.sortDesc, checked: !this.sortAsc, action: () => this.setSort(false)},
                ], left, bottom + 4)
                return
            }
            case 'open-folder':
                if (this.highlightedFolderId !== null) {
                    this.navigate(this.highlightedFolderId)
                }
                return
            case 'zoom':
                this.zoom()
                return
            case 'actions': {
                const {left, bottom} = target.closest('[data-ml-action]').getBoundingClientRect()
                this.openMenu(this.actionTarget(), left, bottom + 4)
                return
            }
            case 'upload':
                this.pickFiles()
                return
            case 'new-folder':
                this.addFolder()
                return
            case 'retry':
                void this.loadFiles(this.activeFolderId)
                return
            case 'reload':
                void this.open()
                return
            case 'cancel':
                this.close()
                return
            case 'validate':
                this.select([...this.selectedFileIds])
                return
            case 'toggle':
                this.toggleFolder(folderId)
                return
            case 'navigate':
                this.navigate(folderId)
                return
        }

        if (!target.closest('.ml-content')) {
            return
        }

        const folder = target.closest<HTMLElement>('.ml-folder')
        const file = target.closest<HTMLElement>('.ml-file')

        // Touch: a tap opens the folder, as in iOS Files (detail 0: a keyboard click, Space).
        if (folder && event.detail > 0 && this.lastPointerType === 'touch') {
            this.ignoreDblClickUntil = event.timeStamp + 500
            this.navigate(Number(folder.dataset.folderId))
            return
        }
        if (folder) {
            this.highlight(folder)
            this.highlightedFolderId = Number(folder.dataset.folderId)
        } else if (file) {
            this.toggleFile(file)
        } else {
            this.findAll('.ml-content .ml-item.active').forEach(item => this.setActive(item, false))
            this.highlightedFolderId = null
            this.selectedFileIds.clear()
        }
        this.updateFooter()
    }

    private onDblClick(event: MouseEvent) {
        if (event.timeStamp < this.ignoreDblClickUntil) {
            return
        }
        const target = event.target as HTMLElement
        const folder = target.closest<HTMLElement>('.ml-content .ml-folder')
        const file = target.closest<HTMLElement>('.ml-content .ml-file')

        if (folder) {
            this.navigate(Number(folder.dataset.folderId))
        } else if (file && !this.multipleValue) {
            this.select([Number(file.dataset.fileId)])
        }
    }

    // The "active" class, plus aria-pressed on a file tile (its selected state).
    private setActive(item: HTMLElement, active: boolean) {
        item.classList.toggle('active', active)
        if (item.matches('.ml-file')) {
            item.setAttribute('aria-pressed', String(active))
        }
    }

    private highlight(item: HTMLElement) {
        this.findAll('.ml-content .ml-folder.active').forEach(other => this.setActive(other, false))
        if (!this.multipleValue) {
            this.findAll('.ml-content .ml-item.active').forEach(other => this.setActive(other, false))
            this.selectedFileIds.clear()
        }
        this.setActive(item, true)
    }

    private toggleFile(item: HTMLElement) {
        const id = Number(item.dataset.fileId)
        if (this.multipleValue) {
            const active = !item.classList.contains('active')
            this.setActive(item, active)
            active ? this.selectedFileIds.add(id) : this.selectedFileIds.delete(id)
            return
        }
        this.highlight(item)
        this.highlightedFolderId = null
        this.selectedFileIds = new Set([id])
    }

    private navigate(id: number) {
        this.clearSearch()
        this.activeFolderId = id
        this.openAncestors(id)
        if (id !== ROOT) {
            this.openFolderIds.add(id)
        }
        this.render()
        void this.loadFiles(id)
    }

    private lazyFiles(): boolean {
        return this.folderFilesUrlValue !== ''
    }

    // Load a folder's files the first time it's shown, then show them if it's still the current one.
    private loadFiles(id: number): Promise<void> {
        const folder = this.getFolder(id)
        if (!folder || folder.files !== undefined || !this.lazyFiles()) {
            return Promise.resolve()
        }
        const pending = this.loadingFiles.get(folder)
        if (pending) {
            return pending
        }
        const session = this.session
        this.failedFiles.delete(folder)
        const load = fetchFolderFiles(this.folderFilesUrlValue, id).then(files => {
            folder.files = files
        }, error => {
            console.error(error)
            this.failedFiles.add(folder)
        }).finally(() => {
            this.loadingFiles.delete(folder)
            // Drop the answer if the popup was closed or reopened (the folders were replaced) meanwhile.
            if (session === this.session && this.activeFolderId === id && this.getFolder(id) === folder) {
                this.renderContent()
            }
        })
        this.loadingFiles.set(folder, load)
        if (this.activeFolderId === id) {
            this.renderContent()
        }
        return load
    }

    // Updates the row in place rather than re-rendering the tree, so the chevron's rotation plays.
    private toggleFolder(id: number) {
        const open = !this.openFolderIds.has(id)
        open ? this.openFolderIds.add(id) : this.openFolderIds.delete(id)
        const item = this.find(`.ml-tree [data-folder-id="${id}"]`)
        if (!item) {
            this.renderTree()
            return
        }
        item.classList.toggle('open', open)
        const expand = item.querySelector<HTMLElement>(':scope > .ml-expand')
        expand?.setAttribute('aria-expanded', String(open))
        expand?.setAttribute('aria-label', `${open ? LANG.collapse : LANG.expand} ${this.getFolder(id)?.name ?? ''}`)
        const icon = item.querySelector(':scope > .ml-tree-label > [class^="icon-"]')
        if (icon) {
            icon.className = open ? 'icon-folder-open' : 'icon-folder'
        }
    }

    private filter(search: string) {
        const needle = search.trim().toLocaleUpperCase()
        const items = this.findAll('.ml-content .ml-item')
        items.forEach(item => {
            const title = item.querySelector('.ml-title')?.textContent ?? ''
            item.hidden = needle !== '' && !title.toLocaleUpperCase().includes(needle)
        })
        // Say so when the search hides every tile (an empty folder has its own message).
        const message = this.find('.ml-no-results')
        if (message) {
            const none = items.length > 0 && items.every(item => item.hidden)
            message.textContent = none ? LANG.noResults(search.trim()) : ''
            message.hidden = !none
        }
    }

    // The given file (its Actions menu), else the first selected one (toolbar button).
    private zoom(file: MediaFile | undefined = this.getFile([...this.selectedFileIds][0])) {
        if (!file || !isImage(file)) {
            return
        }
        const dialog = this.find<HTMLDialogElement>('.ml-zoom')
        dialog.querySelector('img').src = file.url
        showDialog(dialog)
    }

    // ---- Selection / form value -----------------------------------------

    // Files already in the field may sit in folders not loaded in this session: they're kept as they are.
    private select(ids: number[]) {
        const current = this.inputValues()
        const kept = ids.filter(id => this.getFile(id) !== undefined || current.includes(id))
        if (kept.length === 0) {
            return
        }
        const files = kept.map(id => this.getFile(id)).filter((file): file is MediaFile => file !== undefined)
        this.writeValue(kept)
        this.dispatchEvent('select', {files, ids: kept})
        this.close()
    }

    private inputValues(): number[] {
        return this.inputTargets.map(input => input.value).filter(value => value !== '').map(Number)
    }

    private writeValue(ids: number[]) {
        this.hideUndo()
        this.writeInputs(ids)
        if (this.hasPreviewTarget) {
            // A file the popup didn't load keeps its current preview.
            this.previewTarget.innerHTML = ids.map(id => {
                const file = this.getFile(id)
                return file ? previewTemplate(file, this.multipleValue, this.identifier, this.reorderHintId()) : this.previewItem(id)?.outerHTML ?? ''
            }).join('')
        }
        this.toggleButtons()
    }

    // Single: one hidden input. Multiple: one hidden input per id (name ends with []); an empty
    // multiple field disables its input so it submits nothing ('' would be an invalid choice).
    private writeInputs(ids: number[]) {
        const [first, ...extra] = this.inputTargets
        extra.forEach(input => input.remove())
        first.value = ids.length > 0 ? String(ids[0]) : ''
        first.disabled = this.multipleValue && ids.length === 0
        let previous = first
        for (const id of ids.slice(1)) {
            const input = first.cloneNode() as HTMLInputElement
            input.removeAttribute('id')
            input.value = String(id)
            previous.after(input)
            previous = input
        }
        first.dispatchEvent(new Event('change', {bubbles: true}))
    }

    // Multiple: the preview tiles were reordered (drag or arrow keys): the inputs follow. An id
    // without a tile (none should be) keeps its place at the end.
    private reordered(item: HTMLElement) {
        const current = this.inputValues()
        const tiles = [...this.previewTarget.querySelectorAll<HTMLElement>('.ml-preview-item')]
            .map(tile => Number(tile.dataset.fileId))
            .filter(id => current.includes(id))
        const ids = [...tiles, ...current.filter(id => !tiles.includes(id))]
        this.hideUndo()
        this.writeInputs(ids)
        if (this.hasStatusTarget) {
            this.statusTarget.textContent = LANG.movedTo(ids.indexOf(Number(item.dataset.fileId)) + 1, ids.length)
        }
        this.dispatchEvent('reorder', {ids})
    }

    // Take a file out of the field's value and its preview (× button, or the file was deleted).
    private unselect(id: number) {
        if (!this.inputValues().includes(id)) {
            return
        }
        this.hideUndo()
        this.writeInputs(this.inputValues().filter(value => value !== id))
        this.previewItem(id)?.remove()
        this.toggleButtons()
    }

    // Multiple: the id of the widget's hidden "arrow keys reorder" hint, described by each tile.
    private reorderHintId(): string {
        return this.element.querySelector('.ml-field-reorder-hint')?.id ?? ''
    }

    // The field's preview of a chosen file, if any.
    private previewItem(id: number): HTMLElement | null {
        return this.hasPreviewTarget ? this.previewTarget.querySelector<HTMLElement>(`.ml-preview-item[data-file-id="${id}"]`) : null
    }

    // Keep the field's preview in line with a file renamed in the popup.
    private renamePreview(id: number, name: string) {
        const item = this.previewItem(id)
        if (!item) {
            return
        }
        item.title = name
        item.querySelector('.ml-preview-name').textContent = name
        item.querySelector('.ml-preview-remove')?.setAttribute('aria-label', `${LANG.remove} ${name}`)
    }

    private toggleButtons() {
        const filled = this.inputValues().length > 0
        this.emptyTargets.forEach(element => element.hidden = filled)
        this.filledTargets.forEach(element => element.hidden = !filled)
        if (this.hasCountTarget) {
            const count = this.inputValues().length
            this.countTarget.textContent = LANG.fileCount(count)
        }
    }

    // The sort button shows the current order (icon and label).
    private setSort(asc: boolean) {
        this.sortAsc = asc
        const button = this.find('[data-ml-action="sort"]')
        const label = LANG.sortButton(asc ? LANG.sortAsc : LANG.sortDesc)
        button.title = label
        button.setAttribute('aria-label', label)
        button.querySelector('span').className = asc ? 'icon-sort-alpha-asc' : 'icon-sort-alpha-desc'
        this.renderContent()
    }

    // ---- Context menu ----------------------------------------------------

    // Right-click, or the ContextMenu key / Shift+F10 on a focused tile.
    private onContextMenu(event: MouseEvent) {
        const target = event.target as HTMLElement
        if (!target.closest('.ml-content')) {
            return
        }
        event.preventDefault()

        const item = target.closest<HTMLElement>('.ml-item')
        let {clientX: x, clientY: y} = event
        // From the keyboard there's no pointer position (Chrome: pointerType ''): open over the tile.
        if (('pointerType' in event && (event as PointerEvent).pointerType === '') || (x === 0 && y === 0)) {
            const rect = (item ?? target).getBoundingClientRect()
            x = rect.left + rect.width / 2
            y = rect.top + rect.height / 2
        }
        this.openMenu(item, x, y)
    }

    // The menu of a folder or file tile, or of the current folder (`item` null).
    private openMenu(item: HTMLElement | null, x: number, y: number) {
        let items: MenuItem[]
        if (item?.matches('.ml-folder')) {
            const folder = this.getFolder(Number(item.dataset.folderId))
            items = [
                {label: LANG.openFolder, action: () => this.navigate(folder.id)},
                {label: LANG.rename, action: () => this.renameFolder(folder)},
            ]
        } else if (item?.matches('.ml-file')) {
            const file = this.getFile(Number(item.dataset.fileId))
            items = [
                ...(isImage(file) ? [{label: LANG.zoom, action: () => this.zoom(file)}] : []),
                {label: LANG.info, action: () => this.fileInfo(file)},
                {label: LANG.rename, action: () => this.renameFile(file)},
                ...(isCroppable(file) ? [{label: LANG.crop, action: () => this.cropFile(file)}] : []),
                {label: LANG.move, action: () => this.moveFile(file)},
                {label: LANG.delete, action: () => this.deleteFile(file), danger: true},
            ]
        } else {
            items = [{label: LANG.newFolder, action: () => this.addFolder()}]
        }
        openContextMenu(this.find('.ml-context-menu'), items, x, y)
    }

    // The "Actions" button (touch screens get no right-click on iOS) acts on the one selected
    // file, else the highlighted folder, else the current folder.
    private actionTarget(): HTMLElement | null {
        if (this.selectedFileIds.size === 1) {
            const file = this.find(`.ml-content .ml-file[data-file-id="${[...this.selectedFileIds][0]}"]`)
            if (file) {
                return file
            }
        }
        if (this.highlightedFolderId !== null) {
            return this.find(`.ml-content .ml-folder[data-folder-id="${this.highlightedFolderId}"]`)
        }
        return null
    }

    private closeContextMenu() {
        closeContextMenu(this.contentTarget.querySelector<HTMLElement>('.ml-context-menu'))
    }

    // After the popup closes, the browser gives the focus back to the button that opened it,
    // unless that button got hidden (empty → filled): then focus the field's visible open button.
    private focusOpener() {
        const active = document.activeElement as HTMLElement | null
        if (active && active !== document.body && !active.closest('[hidden]') && !this.popupTarget.contains(active)) {
            return
        }
        const buttons = this.element.querySelectorAll<HTMLElement>(`[data-action~="${this.identifier}#open"]`)
        ;[...buttons].find(button => !button.closest('[hidden]'))?.focus({preventScroll: true})
    }

    // ---- Actions with dialogs -------------------------------------------
    //
    // Each action dispatches an event (e.g. "golpilolz_media-library:rename-file").
    // A listener can persist the change by calling event.detail.respondWith(promise):
    // the dialog waits for it and keeps the change local only once it resolves.

    private renameFile(file: MediaFile) {
        this.dialog(LANG.titleRenameFile, labelForm(file.name), [
            {label: LANG.cancel},
            {
                label: LANG.rename, className: 'ml-btn-primary', action: async dialog => {
                    const name = readTitle(dialog)
                    await this.persist('rename-file', {file, name}, this.renameFileUrlValue, {file: file.id, name}, LANG.errorRenameFile)
                    file.name = name
                    this.renamePreview(file.id, name)
                    // No toast: the new name is on screen.
                    this.renderContent()
                },
            },
        ])
        this.selectName(file.name)
    }

    private renameFolder(folder: MediaFolder) {
        this.dialog(LANG.titleRenameFolder, labelForm(folder.name), [
            {label: LANG.cancel},
            {
                label: LANG.rename, className: 'ml-btn-primary', action: async dialog => {
                    const name = readTitle(dialog)
                    await this.persist('rename-folder', {folder, name}, this.renameFolderUrlValue, {folder: folder.id, name}, LANG.errorRenameFolder)
                    folder.name = name
                    this.render()
                },
            },
        ])
        this.selectName(folder.name)
    }

    // As in the Finder: the name is selected without its extension, ready to be typed over.
    private selectName(name: string) {
        const input = this.find<HTMLInputElement>('.ml-dialog [name="title"]')
        const dot = name.lastIndexOf('.')
        input.focus()
        input.setSelectionRange(0, dot > 0 ? dot : name.length)
    }

    private addFolder() {
        const parent = this.activeFolderId
        this.dialog(LANG.titleAddFolder, labelForm(), [
            {label: LANG.cancel},
            {
                label: LANG.add, className: 'ml-btn-primary', action: async dialog => {
                    const name = readTitle(dialog)
                    let response: { id?: number } | undefined
                    try {
                        // A listener that answered replaces the endpoint, even if it resolves without an id.
                        let answered = false
                        response = await this.emit<{ id?: number }>('add-folder', {parent: this.getFolder(parent) ?? null, name}, () => answered = true)
                        if (!answered) {
                            response = await this.createFolder(name, parent)
                        }
                    } catch (error) {
                        console.error(error)
                        throw new Error(LANG.errorAddFolder)
                    }
                    // Without a backend id, use a temporary negative one.
                    const id = response?.id ?? Math.min(0, ...this.folders.map(folder => folder.id)) - 1
                    this.folders.push({id, name, type: 'folder', parent, active: false, open: false, files: []})
                    this.render()
                },
            },
        ])
    }

    // Persist a folder with the folder_url endpoint, when no add-folder listener answered.
    private async createFolder(name: string, parent: number): Promise<{ id?: number } | undefined> {
        if (this.folderUrlValue === '') {
            return undefined
        }
        const json = await postJson(this.folderUrlValue, {name, parent}, this.csrfTokenValue)
        if (typeof json.id !== 'number') {
            throw new Error('The folder endpoint answered without an id')
        }
        return {id: json.id}
    }

    private moveFile(file: MediaFile) {
        const source = this.getFileFolder(file.id)
        const branch = (parent: number): string => {
            const children = this.getChildFolders(parent).sort(byName(true))
            return children.length === 0 ? '' : `<ul>${children.map(folder => `<li>
                <label class="ml-move-folder">
                    <input type="radio" name="target" value="${folder.id}" ${folder.id === source?.id ? 'disabled' : ''}>
                    <span class="icon-folder"></span> ${escapeHtml(folder.name)}
                    ${folder.id === source?.id ? `<span class="ml-move-current">${LANG.currentFolder}</span>` : ''}
                </label>
                ${branch(folder.id)}
            </li>`).join('')}</ul>`
        }

        this.dialog(LANG.titleMoveFile, `<div class="ml-move-list">${branch(ROOT)}</div>`, [
            {label: LANG.cancel},
            {
                label: LANG.move, className: 'ml-btn-primary', action: async dialog => {
                    const checked = dialog.querySelector<HTMLInputElement>('[name="target"]:checked')
                    if (!checked) {
                        throw new Error(LANG.emptyTarget)
                    }
                    const target = this.getFolder(Number(checked.value))
                    await this.persist('move-file', {file, folder: target}, this.moveFileUrlValue, {file: file.id, folder: target.id}, LANG.errorMoveFile)
                    if (source) {
                        source.files = source.files.filter(other => other.id !== file.id)
                    }
                    // A folder not loaded yet gets the file from the server when it's opened.
                    if (target.files) {
                        target.files = [...target.files, file]
                    }
                    this.renderContent()
                    // Unlike a rename, the result isn't on screen: the file left this folder.
                    this.alert(LANG.successMoveFile(target.name))
                },
            },
        ])
    }

    // Dispatch the event, then persist the change with the bundle endpoint `url` (POST JSON `body`)
    // when no listener answered. An empty url means the change only lives in the popup.
    // A listener's rejection is shown as is; an endpoint failure is logged and shown as `errorMessage`.
    // `messages`: the error shown for an HTTP status (e.g. 409), instead of `errorMessage`.
    private async persist(event: string, detail: object, url: string, body: object, errorMessage: string, messages: Record<number, string> = {}): Promise<void> {
        let answered = false
        await this.emit(event, detail, () => answered = true)
        if (answered || url === '') {
            return
        }
        try {
            await postJson(url, body, this.csrfTokenValue)
        } catch (error) {
            console.error(error)
            throw new Error((error instanceof HttpError && messages[error.status]) || errorMessage)
        }
    }

    private deleteFile(file: MediaFile) {
        // Warn before the problem: the field loses a file it shows.
        const inField = this.inputValues().includes(file.id)
        this.dialog(LANG.titleDeleteFile(file.name), `<p>${LANG.confirmDeleteFile}</p>${inField ? `<p class="ml-dialog-note">${LANG.confirmDeleteSelected}</p>` : ''}`, [
            {label: LANG.cancel},
            {
                label: LANG.delete, className: 'ml-btn-danger', action: async () => {
                    // 409: a foreign key still references the File (see the controller).
                    await this.persist('delete-file', {file}, this.deleteFileUrlValue, {file: file.id}, LANG.errorDeleteFile, {409: LANG.errorFileInUse})
                    const folder = this.getFileFolder(file.id)
                    if (folder) {
                        folder.files = folder.files.filter(other => other.id !== file.id)
                    }
                    this.selectedFileIds.delete(file.id)
                    // The field must not keep submitting a deleted file.
                    this.unselect(file.id)
                    this.renderContent()
                    this.alert(LANG.successDeleteFile)
                },
            },
        ])
    }

    // Show the file's details: what the popup knows right away, then what a file-info listener
    // (respondWith a promise of a partial MediaFileInfo) or the file_info endpoint answers.
    private async fileInfo(file: MediaFile) {
        const path: string[] = []
        for (let folder = this.getFileFolder(file.id); folder; folder = this.getFolder(folder.parent)) {
            path.unshift(folder.name)
        }
        const local: MediaFileInfo = {...file, path}

        this.dialog(LANG.titleFileInfo, infoTemplate(local, true), [{label: LANG.close, className: 'ml-btn-primary'}], 'ml-dialog--info')
        const dialog = this.find<HTMLDialogElement>('.ml-dialog')
        // Replaced when another dialog opens in the meantime: then the answer is dropped.
        const body = dialog.querySelector<HTMLElement>('.ml-dialog-body')

        let info: Partial<MediaFileInfo> | undefined
        let failed = false
        try {
            let answered = false
            info = await this.emit<Partial<MediaFileInfo>>('file-info', {file}, () => answered = true)
            if (!answered && this.fileInfoUrlValue !== '') {
                info = await fetchFileInfo(this.fileInfoUrlValue, file.id)
            }
        } catch (error) {
            console.error(error)
            failed = true
        }
        if (!body.isConnected || !dialog.open) {
            return
        }
        // The popup's name, folder and URL stay authoritative: they include unsaved local changes.
        body.innerHTML = infoTemplate({...local, ...info, name: local.name, url: local.url, path: local.path}, false)
        if (failed) {
            const error = dialog.querySelector<HTMLElement>('.ml-dialog-error')
            error.textContent = LANG.errorFileInfo
            error.hidden = false
        }
    }

    // Crop an image into a new file of the same folder: the original is kept. The canvas does
    // the cropping, then the result goes to the upload endpoint, unless a crop-file listener answers.
    private cropFile(file: MediaFile) {
        let cropper: Cropper
        this.dialog(LANG.titleCropFile, cropTemplate(file.url), [
            {label: LANG.cancel},
            {
                label: LANG.cropSave, className: 'ml-btn-primary', action: async () => {
                    const rect = cropper.crop()
                    if (!rect) {
                        throw new Error(LANG.errorCropLoad)
                    }
                    const folder = this.getFileFolder(file.id)
                    const ext = extension(file.url)
                    const name = LANG.croppedName(file.name.replace(/\.[^.]+$/, ''), ext)
                    let blob: Blob
                    try {
                        blob = await cropToBlob(cropper.image, rect, CROP_TYPES[ext])
                    } catch (error) {
                        console.error(error)
                        throw new Error(LANG.errorCropFile)
                    }
                    const cropped = await this.saveCrop({file, folder, crop: rect, blob, name})
                    folder.files = [...(folder.files ?? []), cropped]
                    if (!this.multipleValue) {
                        this.selectedFileIds.clear()
                    }
                    this.selectedFileIds.add(cropped.id)
                    this.renderContent()
                    this.alert(LANG.successCropFile)
                },
            },
        ], 'ml-dialog--crop')
        cropper = mountCropper(this.find<HTMLDialogElement>('.ml-dialog'))
    }

    // Store a cropped image as a new file of `detail.folder`: a crop-file listener can answer
    // with a promise of {id, name?, url}, otherwise it's POSTed to upload_url.
    private async saveCrop(detail: { file: MediaFile, folder: MediaFolder, crop: object, blob: Blob, name: string }): Promise<MediaFile> {
        let answered = false
        const response = await this.emit<Partial<MediaFile>>('crop-file', detail, () => answered = true)
        if (answered) {
            if (typeof response?.id !== 'number' || typeof response.url !== 'string') {
                console.error('crop-file: respondWith() must resolve with {id, url}', response)
                throw new Error(LANG.errorCropFile)
            }
            return {size: null, width: null, height: null, ...response, id: response.id, name: response.name ?? detail.name, url: response.url}
        }

        try {
            if (this.uploadUrlValue === '') {
                throw new Error('No upload_url and no crop-file listener')
            }
            return await uploadFile(this.uploadUrlValue, detail.blob, detail.name, detail.folder.id, this.csrfTokenValue)
        } catch (error) {
            console.error(error)
            throw new Error(LANG.errorCropFile)
        }
    }

    private dialog(title: string, body: string, buttons: DialogButton[], className = '') {
        openDialog(this.find<HTMLDialogElement>('.ml-dialog'), title, body, buttons, className)
    }

    // ---- Upload (Dropzone) ----------------------------------------------

    private async initDropzone(session: number) {
        if (this.uploadUrlValue === '' || this.dropzone) {
            return
        }
        this.dropzone = await createUploadZone({
            url: this.uploadUrlValue,
            csrfToken: this.csrfTokenValue,
            element: this.find('.ml-content'),
            previews: this.find('.ml-infos'),
            currentFolder: () => this.activeFolderId,
            isCurrent: () => session === this.session && !this.dropzone,
            onSending: (file, folder, xhr, formData) =>
                this.dispatchEvent('upload-sending', {file, folder: this.getFolder(folder) ?? null, xhr, formData}),
            onUploaded: (file, parent) => {
                const folder = this.getFolder(parent)
                // A folder not loaded yet (file dropped on its tile) gets it when it's opened.
                if (folder?.files) {
                    folder.files = [...folder.files, file]
                    this.renderContent()
                }
                // Only when the new tile isn't on screen (dropped on a folder's tile).
                if (parent !== this.activeFolderId) {
                    this.alert(LANG.successUploadFile(folder?.name ?? ''))
                }
            },
            onError: message => this.alert(message, 'danger'),
        }) ?? this.dropzone
    }

    // The "Importer" button: the file picker, for touch screens and the keyboard.
    private pickFiles() {
        if (this.activeFolderId === ROOT) {
            this.alert(LANG.errorUploadRoot, 'danger')
            return
        }
        if (!this.dropzone) {
            this.alert(LANG.errorUpload, 'danger')
            return
        }
        this.find<HTMLInputElement>('.ml-upload-input').click()
    }

    private destroyDropzone() {
        this.dropzone?.destroy()
        this.dropzone = null
    }

    // ---- Helpers ---------------------------------------------------------

    // A toast. Success: announced politely by the .ml-alerts live region, gone after 5s.
    // Error: role="alert", and it stays until dismissed (×) or the popup closes, so there's
    // time to read it; the same error isn't stacked twice (e.g. several failed uploads).
    private alert(message: string, type: 'success' | 'danger' = 'success') {
        const alerts = this.find('.ml-alerts')
        const alert = document.createElement('div')
        alert.className = `ml-alert ml-alert--${type}`
        const dismiss = () => {
            alert.classList.add('out')
            setTimeout(() => alert.remove(), 300)
        }
        if (type === 'success') {
            alert.textContent = message
            setTimeout(dismiss, 5000)
        } else {
            [...alerts.querySelectorAll('.ml-alert--danger')].filter(other => other.firstElementChild?.textContent === message).forEach(other => other.remove())
            alert.setAttribute('role', 'alert')
            alert.innerHTML = `<span>${escapeHtml(message)}</span>
                <button type="button" class="ml-alert-close" aria-label="${LANG.close}" title="${LANG.close}">
                    <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/></svg>
                </button>`
            alert.querySelector('button').addEventListener('click', dismiss)
        }
        alerts.append(alert)
    }

    private clearAlerts() {
        this.contentTarget.querySelector('.ml-alerts')?.replaceChildren()
    }

    // Dispatch an event a listener can answer asynchronously with event.detail.respondWith(promise).
    // onRespond is called when a listener answers, to tell it apart from a promise resolving to undefined.
    private async emit<T = unknown>(name: string, detail: object, onRespond?: () => void): Promise<T | undefined> {
        let pending: Promise<T> | undefined
        this.dispatchEvent(name, {
            ...detail,
            respondWith: (promise: Promise<T>) => {
                pending = promise
                onRespond?.()
            },
        })
        return pending
    }

    private dispatchEvent(name: string, payload: object = {}) {
        this.dispatch(name, {detail: payload, prefix: EVENT_PREFIX})
    }

    private find<T extends HTMLElement = HTMLElement>(selector: string): T {
        return this.contentTarget.querySelector<T>(selector)
    }

    private findAll<T extends HTMLElement = HTMLElement>(selector: string): T[] {
        return [...this.contentTarget.querySelectorAll<T>(selector)]
    }
}
