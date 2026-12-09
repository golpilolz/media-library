import {Controller} from '@hotwired/stimulus';
import type {MediaFile, MediaFileInfo, MediaFolder, MenuItem} from './types.js'
import {LANG} from './lang.js'
import {byName, escapeHtml, EVENT_PREFIX, extension, isImage, reducedMotion, ROOT} from './utils.js'
import {fetchFileInfo, fetchFolderFiles, fetchJson, HttpError, postJson, uploadFile, withQuery} from './api.js'
import {closeDialog, closeOnCancel, nameField, openDialog, readName, selectName, showDialog} from './dialog.js'
import {closeContextMenu, openContextMenu} from './context-menu.js'
import {emptyState, errorToast, fileTile, folderTile, gridStatus, layoutTemplate, moveRow, previewTemplate} from './templates.js'
import {infoTemplate} from './info.js'
import {createUploadZone, type UploadZone} from './upload.js'
import {mountSheet, type Sheet} from './sheet.js'
import {CROP_TYPES, cropTemplate, cropToBlob, isCroppable, mountCropper} from './crop.js'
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
    private sortAsc = true
    // The image in the zoom dialog: its tile is where the zoom grows from and shrinks back to.
    private zoomedFileId: number | null = null
    // Set once the popup's layout is rendered and its listeners bound.
    private abort: AbortController | null = null
    private dropzone: UploadZone | null = null
    private sheet: Sheet | null = null
    private reorder: Reorder | null = null
    // Bumped by every open()/close(): an open() whose await resumes after a newer
    // open() or a close() must stop, or it would re-render or attach a second Dropzone.
    private session = 0
    // What "Retirer" / "Tout retirer" took out of the field, while its undo is offered.
    private undoable: { ids: number[], preview: string, timer: number } | null = null
    private opened = false
    // Pointer of the last press in the popup ("touch": a tap opens a folder), and until when a
    // dblclick is ignored (the second tap of a habitual double tap lands in the opened folder).
    private lastPointerType = ''
    private ignoreDblClickUntil = 0
    // Per-folder file loading: requests in flight, and folders whose last load failed.
    private loadingFiles = new WeakMap<MediaFolder, Promise<void>>()
    private failedFiles = new WeakSet<MediaFolder>()

    connect() {
        this.renderField()
        if (this.multipleValue && this.hasPreviewTarget) {
            this.reorder = mountReorder(this.previewTarget, item => this.reordered(item))
        }
        this.dispatchEvent('connect')
    }

    disconnect() {
        clearTimeout(this.undoable?.timer)
        this.reorder?.destroy()
        this.reorder = null
        this.teardown()
    }

    // ---- Stimulus actions ------------------------------------------------

    async open() {
        const session = ++this.session
        if (!this.abort) {
            this.contentTarget.innerHTML = layoutTemplate(this.uploadUrlValue !== '')
            this.bindEvents()
        }
        this.hideUndo()
        this.selectedFileIds = new Set(this.inputValues())
        this.clearSearch()
        // The chrome stays usable while loading (close, swipe the sheet): only the tree and the
        // grid wait, and the grid says so.
        this.find('.ml-tree').replaceChildren()
        this.find('.ml-content').innerHTML = gridStatus(LANG.loadingLibrary)
        this.renderUploadButton()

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
            this.find('.ml-content').innerHTML = gridStatus(LANG.errorLoadLibrary, 'reload')
            this.dispatchEvent('showPopup')
            return
        }
        this.setFolders(folders)

        this.render()
        void this.loadFiles(this.activeFolderId)
        await this.initDropzone(session)
        this.renderUploadButton()
        this.dispatchEvent('showPopup')
    }

    // Also run when the dialog closes on its own (a browser may force-close it on Escape).
    close() {
        this.closePopup()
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
        if (!this.undoable) {
            return
        }
        const {ids, preview} = this.undoable
        this.writeValue(ids, preview)
        this.dispatchEvent('restore', {ids})
        this.element.querySelector<HTMLElement>(`[data-action~="${this.identifier}#clear"]`)?.focus({preventScroll: true})
    }

    // Multiple: remove one file from the selection (preview tile's × button).
    remove({params: {id}}: { params: { id: number } }) {
        this.unselect(id)
        this.dispatchEvent('remove', {id})
    }

    // `animate` false: a swipe already took the sheet off screen.
    private closePopup(animate = true) {
        if (!this.opened) {
            return
        }
        this.opened = false
        this.session++
        closeContextMenu(this.menu)
        this.clearToasts()
        this.destroyDropzone()
        this.sheet?.reset()
        // The focus goes back once the dialog is closed: the page is inert until then.
        closeDialog(this.popupTarget, () => this.focusOpener(), animate)
        this.dispatchEvent('closePopup')
    }

    // Undo for a few seconds (8s, or until the focus leaves it: there's time to reach it with the
    // keyboard). The clear button just got hidden, so the focus moves to "Annuler".
    private offerUndo(ids: number[], preview: string) {
        if (!this.hasUndoTarget || ids.length === 0) {
            return
        }
        clearTimeout(this.undoable?.timer)
        const timer = window.setTimeout(() => {
            if (this.undoTarget.contains(document.activeElement)) {
                // Unless another clear() replaced this undo in the meantime.
                this.undoTarget.addEventListener('focusout', () => this.undoable?.ids === ids && this.hideUndo(), {once: true})
            } else {
                this.hideUndo()
            }
        }, 8000)
        this.undoable = {ids, preview, timer}
        this.undoTarget.hidden = false
        this.undoTarget.querySelector('button')?.focus({preventScroll: true})
    }

    // Any other change to the field ends the undo.
    private hideUndo() {
        clearTimeout(this.undoable?.timer)
        this.undoable = null
        if (!this.hasUndoTarget || this.undoTarget.hidden) {
            return
        }
        const focused = this.undoTarget.contains(document.activeElement)
        this.undoTarget.hidden = true
        if (focused) {
            this.emptyTargets.find(element => !element.hidden)?.focus({preventScroll: true})
        }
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

    private getFileFolder(id: number): MediaFolder | undefined {
        return this.folders.find(folder => folder.files?.some(file => file.id === id))
    }

    private getFile(id: number): MediaFile | undefined {
        return this.getFileFolder(id)?.files.find(file => file.id === id)
    }

    // The folders from the top level down to `id` (empty for the root).
    private path(id: number): MediaFolder[] {
        const path: MediaFolder[] = []
        for (let folder = this.getFolder(id); folder; folder = this.getFolder(folder.parent)) {
            path.unshift(folder)
        }
        return path
    }

    private openAncestors(id: number) {
        this.path(id).slice(0, -1).forEach(folder => this.openFolderIds.add(folder.id))
    }

    // The folders under `parent`, by name, as nested <ul>s: `row` renders one folder's <li>
    // around the markup of its own children ('' without any).
    private folderList(parent: number, row: (folder: MediaFolder, children: string) => string): string {
        const children = this.getChildFolders(parent).sort(byName(true))
        return children.length === 0 ? '' : `<ul>${children.map(folder => row(folder, this.folderList(folder.id, row))).join('')}</ul>`
    }

    // ---- Rendering -------------------------------------------------------

    private render() {
        this.renderUploadButton()
        this.renderTree()
        this.renderBreadcrumb()
        this.renderContent()
    }

    // A file needs a folder: at the root the button is disabled (and says why) instead of failing.
    // It's also disabled until Dropzone is loaded.
    private renderUploadButton() {
        const button = this.contentTarget.querySelector<HTMLButtonElement>('.ml-toolbar [data-ml-action="upload"]')
        if (button) {
            const root = this.activeFolderId === ROOT
            button.disabled = root || !this.dropzone
            button.title = root ? LANG.uploadRoot : LANG.upload
        }
    }

    private renderBreadcrumb() {
        const crumbs = [{id: ROOT, name: LANG.root}, ...this.path(this.activeFolderId)]
        const breadcrumb = this.find('.ml-breadcrumb')
        // A crumb that had the focus is replaced: hand it to the grid of the folder it opened.
        if (breadcrumb.contains(document.activeElement)) {
            this.find('.ml-content').focus({preventScroll: true})
        }
        breadcrumb.innerHTML = crumbs.map((crumb, index) => index === crumbs.length - 1
            ? `<span class="ml-crumb ml-crumb--current" aria-current="page">${escapeHtml(crumb.name)}</span>`
            : `<button type="button" class="ml-crumb" data-ml-action="navigate" data-folder-id="${crumb.id}">${escapeHtml(crumb.name)}</button><span class="ml-crumb-separator icon-chevron" aria-hidden="true"></span>`).join('')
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
        const label = (id: number, name: string, icon: string) =>
            `<button type="button" class="ml-tree-label" data-ml-action="navigate"${id === this.activeFolderId ? ' aria-current="true"' : ''}><span class="${icon}" aria-hidden="true"></span> ${escapeHtml(name)}</button>`
        const row = (folder: MediaFolder, children: string): string => {
            const open = this.openFolderIds.has(folder.id)
            const classes = ['ml-tree-item', open ? 'open' : '', folder.id === this.activeFolderId ? 'active' : ''].join(' ')
            return `<li class="${classes}" data-folder-id="${folder.id}">
                ${children ? `<button type="button" class="ml-expand" data-ml-action="toggle" aria-label="${open ? LANG.collapse : LANG.expand} ${escapeHtml(folder.name)}" aria-expanded="${open}"><span class="icon-chevron" aria-hidden="true"></span></button>` : '<span class="ml-expand"></span>'}
                ${label(folder.id, folder.name, open ? 'icon-folder-open' : 'icon-folder')}
                ${children}
            </li>`
        }

        // Keep the focus on the same row's button through the re-render.
        const focused = tree.contains(document.activeElement) ? document.activeElement as HTMLElement : null
        const focusedId = focused?.closest<HTMLElement>('[data-folder-id]')?.dataset.folderId
        const focusedPart = focused?.classList.contains('ml-expand') ? '.ml-expand' : '.ml-tree-label'

        tree.innerHTML = `<ul><li class="ml-tree-item open ${this.activeFolderId === ROOT ? 'active' : ''}" data-folder-id="${ROOT}">
            <span class="ml-expand"></span>
            ${label(ROOT, LANG.root, 'icon-folder-open')}
            ${this.folderList(ROOT, row)}
        </li></ul>`

        if (focusedId !== undefined) {
            tree.querySelector<HTMLElement>(`[data-folder-id="${focusedId}"] > ${focusedPart}`)?.focus({preventScroll: true})
        }
    }

    private renderContent() {
        const content = this.find('.ml-content')
        const current = this.getFolder(this.activeFolderId)
        const folders = this.getChildFolders(this.activeFolderId).sort(byName(this.sortAsc))
        const files = [...(current?.files ?? [])].sort(byName(this.sortAsc))

        // A focused tile is about to be replaced: keep the focus in the grid.
        if (content.contains(document.activeElement)) {
            content.focus({preventScroll: true})
        }

        if (current && current.files === undefined) {
            // Files not loaded yet (lazy mode): the subfolders, then a spinner, or the error and a retry.
            content.innerHTML = folders.map(folderTile).join('') + (this.failedFiles.has(current)
                ? gridStatus(LANG.errorLoadFolder, 'retry')
                : gridStatus(LANG.loadingFolder))
        } else if (folders.length === 0 && files.length === 0) {
            content.innerHTML = emptyState(this.activeFolderId === ROOT, this.uploadUrlValue !== '')
        } else {
            content.innerHTML = folders.map(folderTile).join('')
                + files.map(file => fileTile(file, this.selectedFileIds.has(file.id))).join('')
                + '<p class="ml-no-results" role="status" hidden></p>'
            // The search survives a re-render in the same folder (rename, upload, move, sort…).
            this.filter(this.find<HTMLInputElement>('.ml-search').value)
        }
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
                closeContextMenu(this.menu)
            }
        }, {signal})
        // Escape on the panel itself (nested dialogs handle their own): close the menu, else the popup.
        this.popupTarget.addEventListener('cancel', event => {
            if (event.target !== this.popupTarget) {
                return
            }
            event.preventDefault()
            if (!closeContextMenu(this.menu, true)) {
                this.closePopup()
            }
        }, {signal})
        this.popupTarget.addEventListener('close', event => {
            if (event.target === this.popupTarget) {
                this.closePopup()
            }
        }, {signal})
        this.find('.ml-content').addEventListener('scroll', () => closeContextMenu(this.menu), {signal})
        const zoom = this.find<HTMLDialogElement>('.ml-zoom')
        zoom.addEventListener('click', () => this.closeZoom(), {signal})
        zoom.addEventListener('cancel', event => {
            event.preventDefault()
            this.closeZoom()
        }, {signal})
        closeOnCancel(this.find<HTMLDialogElement>('.ml-dialog'), signal)
        this.sheet = mountSheet(this.popupTarget, this.find('.ml-header'), {
            signal,
            onStart: () => closeContextMenu(this.menu),
            onDismiss: () => this.closePopup(false),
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
    }

    private onClick(event: MouseEvent) {
        const target = event.target as HTMLElement
        const button = target.closest<HTMLElement>('[data-ml-action]')
        const folderId = Number(target.closest<HTMLElement>('[data-folder-id]')?.dataset.folderId)

        switch (button?.dataset.mlAction) {
            case 'sort': {
                // One button with a menu: a rarely changed setting doesn't need two toolbar slots.
                const {left, bottom} = button.getBoundingClientRect()
                openContextMenu(this.menu, [
                    {label: LANG.sortAsc, checked: this.sortAsc, action: () => this.setSort(true)},
                    {label: LANG.sortDesc, checked: !this.sortAsc, action: () => this.setSort(false)},
                ], left, bottom + 4)
                return
            }
            case 'open-folder': {
                const folder = this.highlightedFolder()
                if (folder) {
                    this.navigate(Number(folder.dataset.folderId))
                }
                return
            }
            case 'zoom':
                void this.zoom()
                return
            case 'actions': {
                const {left, bottom} = button.getBoundingClientRect()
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
                this.closePopup()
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

        if (target.closest('.ml-content')) {
            this.onTileClick(target, event)
        }
    }

    // A click in the grid: on a folder tile, a file tile, or beside the tiles (clears the selection).
    private onTileClick(target: HTMLElement, event: MouseEvent) {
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
        } else if (file) {
            this.toggleFile(file)
        } else {
            this.findAll('.ml-content .ml-item.active').forEach(item => this.setActive(item, false))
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

    // The folder tile a click highlighted, if any.
    private highlightedFolder(): HTMLElement | null {
        return this.find('.ml-content .ml-folder.active')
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
        // A retry: the grid shows the error until now, the spinner from now on.
        if (this.failedFiles.delete(folder) && this.activeFolderId === id) {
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

    // The given file (its Actions menu), else the first selected one (toolbar button). The image
    // grows from its tile's thumbnail and shrinks back into it (FLIP), from the center without one.
    private async zoom(file: MediaFile | undefined = this.getFile([...this.selectedFileIds][0])) {
        if (!file || !isImage(file)) {
            return
        }
        const dialog = this.find<HTMLDialogElement>('.ml-zoom')
        const img = dialog.querySelector('img')
        img.getAnimations().forEach(animation => animation.cancel())
        img.src = file.url
        this.zoomedFileId = file.id
        // Measurable before it's shown (the thumbnail already loaded it: cached).
        await img.decode().catch(() => undefined)
        showDialog(dialog)
        if (!reducedMotion()) {
            img.animate([
                {transform: this.zoomOrigin(img), opacity: 0},
                {opacity: 1, offset: .25},
                {transform: 'none', opacity: 1},
            ], {duration: 300, easing: 'cubic-bezier(.23, 1, .32, 1)'})
        }
    }

    private closeZoom() {
        const dialog = this.find<HTMLDialogElement>('.ml-zoom')
        const img = dialog.querySelector('img')
        if (dialog.open && !reducedMotion()) {
            img.animate([{transform: 'none'}, {transform: this.zoomOrigin(img)}],
                {duration: 220, easing: 'cubic-bezier(.4, 0, .2, 1)', fill: 'forwards'})
        }
        closeDialog(dialog, () => img.getAnimations().forEach(animation => animation.cancel()))
    }

    // Transform that puts the zoomed image over the file's thumbnail (covering it, as the
    // thumbnail crops), or a slight shrink when the tile isn't on screen.
    private zoomOrigin(img: HTMLImageElement): string {
        const thumb = this.find(`.ml-file[data-file-id="${this.zoomedFileId}"] .ml-thumb`)?.getBoundingClientRect()
        const to = img.getBoundingClientRect()
        if (!thumb || thumb.width === 0 || to.width === 0) {
            return 'scale(.92)'
        }
        const dx = thumb.left + thumb.width / 2 - (to.left + to.width / 2)
        const dy = thumb.top + thumb.height / 2 - (to.top + to.height / 2)
        const scale = Math.max(thumb.width / to.width, thumb.height / to.height)
        return `translate(${dx}px, ${dy}px) scale(${scale})`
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
        this.closePopup()
    }

    private inputValues(): number[] {
        return this.inputTargets.map(input => input.value).filter(value => value !== '').map(Number)
    }

    // `preview`: the preview markup to show (undo), else built from the files. A file the popup
    // didn't load keeps its current preview.
    private writeValue(ids: number[], preview?: string) {
        this.hideUndo()
        this.writeInputs(ids)
        if (this.hasPreviewTarget) {
            this.previewTarget.innerHTML = preview ?? ids.map(id => {
                const file = this.getFile(id)
                return file ? previewTemplate(file, this.multipleValue, this.identifier, this.reorderHintId()) : this.previewItem(id)?.outerHTML ?? ''
            }).join('')
        }
        this.renderField()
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

    // Multiple: the preview tiles were reordered (drag or arrow keys): the inputs follow.
    private reordered(item: HTMLElement) {
        const ids = [...this.previewTarget.querySelectorAll<HTMLElement>('.ml-preview-item')].map(tile => Number(tile.dataset.fileId))
        this.hideUndo()
        this.writeInputs(ids)
        if (this.hasStatusTarget) {
            this.statusTarget.textContent = LANG.movedTo(ids.indexOf(Number(item.dataset.fileId)) + 1, ids.length)
        }
        this.dispatchEvent('reorder', {ids})
    }

    // Take a file out of the field's value and its preview (× button, or the file was deleted).
    private unselect(id: number) {
        const ids = this.inputValues()
        if (!ids.includes(id)) {
            return
        }
        this.hideUndo()
        this.writeInputs(ids.filter(value => value !== id))
        this.previewItem(id)?.remove()
        this.renderField()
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

    // The field's empty or filled state, and its file count.
    private renderField() {
        const count = this.inputValues().length
        this.emptyTargets.forEach(element => element.hidden = count > 0)
        this.filledTargets.forEach(element => element.hidden = count === 0)
        if (this.hasCountTarget) {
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

    private get menu(): HTMLElement | null {
        return this.contentTarget.querySelector<HTMLElement>('.ml-context-menu')
    }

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
        openContextMenu(this.menu, items, x, y)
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
        return this.highlightedFolder()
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

    // A dialog with "Annuler" and the button `label` running `action` (see openDialog()).
    private ask(title: string, body: string, label: string, action: (dialog: HTMLDialogElement) => Promise<void>, {danger = false, className = ''} = {}): HTMLDialogElement {
        return openDialog(this.find<HTMLDialogElement>('.ml-dialog'), title, body, [
            {label: LANG.cancel},
            {label, className: danger ? 'ml-btn-danger' : 'ml-btn-primary', action},
        ], className)
    }

    // A name field with the current name selected, saved by `save`.
    private askName(title: string, current: string, save: (name: string) => Promise<void>) {
        selectName(this.ask(title, nameField(current), LANG.rename, dialog => save(readName(dialog))))
    }

    private renameFile(file: MediaFile) {
        this.askName(LANG.titleRenameFile, file.name, async name => {
            await this.persist('rename-file', {file, name}, this.renameFileUrlValue, {file: file.id, name}, LANG.errorRenameFile)
            file.name = name
            this.renamePreview(file.id, name)
            // No toast: the new name is on screen.
            this.renderContent()
        })
    }

    private renameFolder(folder: MediaFolder) {
        this.askName(LANG.titleRenameFolder, folder.name, async name => {
            await this.persist('rename-folder', {folder, name}, this.renameFolderUrlValue, {folder: folder.id, name}, LANG.errorRenameFolder)
            folder.name = name
            this.render()
        })
    }

    private addFolder() {
        const parent = this.activeFolderId
        this.ask(LANG.titleAddFolder, nameField(), LANG.add, async dialog => {
            const name = readName(dialog)
            // A listener that answered replaces the endpoint, even if it resolves without an id.
            const response = await this.respond<{ id?: number } | undefined>('add-folder', {parent: this.getFolder(parent) ?? null, name}, () => this.createFolder(name, parent))
            // Without a backend id, use a temporary negative one.
            const id = response?.id ?? Math.min(0, ...this.folders.map(folder => folder.id)) - 1
            this.folders.push({id, name, parent, files: []})
            this.render()
        })
    }

    // Persist a folder with the folder_url endpoint, when no add-folder listener answered.
    private async createFolder(name: string, parent: number): Promise<{ id: number } | undefined> {
        if (this.folderUrlValue === '') {
            return undefined
        }
        try {
            const json = await postJson(this.folderUrlValue, {name, parent}, this.csrfTokenValue)
            if (typeof json.id !== 'number') {
                throw new Error('The folder endpoint answered without an id')
            }
            return {id: json.id}
        } catch (error) {
            console.error(error)
            throw new Error(LANG.errorAddFolder)
        }
    }

    private moveFile(file: MediaFile) {
        const source = this.getFileFolder(file.id)
        const list = this.folderList(ROOT, (folder, children) => moveRow(folder, folder.id === source?.id, children))
        this.ask(LANG.titleMoveFile, `<div class="ml-move-list">${list}</div>`, LANG.move, async dialog => {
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
            this.toast(LANG.successMoveFile(target.name))
        })
    }

    private deleteFile(file: MediaFile) {
        // Warn before the problem: the field loses a file it shows.
        const inField = this.inputValues().includes(file.id)
        const body = `<p>${LANG.confirmDeleteFile}</p>${inField ? `<p class="ml-dialog-note">${LANG.confirmDeleteSelected}</p>` : ''}`
        this.ask(LANG.titleDeleteFile(file.name), body, LANG.delete, async () => {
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
            this.toast(LANG.successDeleteFile)
        }, {danger: true})
    }

    // Show the file's details: what the popup knows right away, then what a file-info listener
    // (respondWith a promise of a partial MediaFileInfo) or the file_info endpoint answers.
    private async fileInfo(file: MediaFile) {
        const path = this.path(this.getFileFolder(file.id)?.id ?? ROOT).map(folder => folder.name)
        const local: MediaFileInfo = {...file, path}

        const dialog = openDialog(this.find<HTMLDialogElement>('.ml-dialog'), LANG.titleFileInfo, infoTemplate(local, true), [{label: LANG.close, className: 'ml-btn-primary'}], 'ml-dialog--info')
        // Replaced when another dialog opens in the meantime: then the answer is dropped.
        const body = dialog.querySelector<HTMLElement>('.ml-dialog-body')

        let info: Partial<MediaFileInfo> | undefined
        let failed = false
        try {
            info = await this.respond<Partial<MediaFileInfo> | undefined>('file-info', {file}, async () =>
                this.fileInfoUrlValue === '' ? undefined : fetchFileInfo(this.fileInfoUrlValue, file.id))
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
        const dialog = this.ask(LANG.titleCropFile, cropTemplate(file.url), LANG.cropSave, async () => {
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
            this.toast(LANG.successCropFile)
        }, {className: 'ml-dialog--crop'})
        const cropper = mountCropper(dialog)
    }

    // Store a cropped image as a new file of `detail.folder`: a crop-file listener can answer
    // with a promise of {id, name?, url}, otherwise it's POSTed to upload_url.
    private async saveCrop(detail: { file: MediaFile, folder: MediaFolder, crop: object, blob: Blob, name: string }): Promise<MediaFile> {
        const response = await this.respond<Partial<MediaFile>>('crop-file', detail, async () => {
            try {
                if (this.uploadUrlValue === '') {
                    throw new Error('No upload_url and no crop-file listener')
                }
                return await uploadFile(this.uploadUrlValue, detail.blob, detail.name, detail.folder.id, this.csrfTokenValue)
            } catch (error) {
                console.error(error)
                throw new Error(LANG.errorCropFile)
            }
        })
        if (typeof response?.id !== 'number' || typeof response.url !== 'string') {
            console.error('crop-file: respondWith() must resolve with {id, url}', response)
            throw new Error(LANG.errorCropFile)
        }
        return {size: null, width: null, height: null, ...response, id: response.id, name: response.name ?? detail.name, url: response.url}
    }

    // Persist a change with the bundle endpoint `url` (POST JSON `body`) unless a listener of
    // `event` answers. An empty url means the change only lives in the popup. A listener's
    // rejection is shown as is; an endpoint failure is logged and shown as `messages[status]`
    // (e.g. 409), else `errorMessage`.
    private persist(event: string, detail: object, url: string, body: object, errorMessage: string, messages: Record<number, string> = {}): Promise<unknown> {
        return this.respond(event, detail, async () => {
            if (url === '') {
                return
            }
            try {
                await postJson(url, body, this.csrfTokenValue)
            } catch (error) {
                console.error(error)
                throw new Error((error instanceof HttpError && messages[error.status]) || errorMessage)
            }
        })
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
                    this.toast(LANG.successUploadFile(folder?.name ?? ''))
                }
            },
            onError: message => this.toast(message, 'danger'),
        }) ?? this.dropzone
    }

    // The "Importer" buttons: the file picker, for touch screens and the keyboard.
    private pickFiles() {
        if (this.activeFolderId === ROOT) {
            this.toast(LANG.uploadRoot, 'danger')
            return
        }
        if (!this.dropzone) {
            this.toast(LANG.errorUpload, 'danger')
            return
        }
        this.find<HTMLInputElement>('.ml-upload-input').click()
    }

    private destroyDropzone() {
        this.dropzone?.destroy()
        this.dropzone = null
    }

    // ---- Helpers ---------------------------------------------------------

    // Success: announced politely by the .ml-alerts live region, gone after 5s.
    // Error: role="alert", and it stays until dismissed (×) or the popup closes, so there's
    // time to read it; the same error isn't stacked twice (e.g. several failed uploads).
    private toast(message: string, type: 'success' | 'danger' = 'success') {
        const toasts = this.find('.ml-alerts')
        const toast = document.createElement('div')
        toast.className = `ml-alert ml-alert--${type}`
        // Matches the CSS exit transition of .ml-alert.out.
        const dismiss = () => {
            toast.classList.add('out')
            setTimeout(() => toast.remove(), 150)
        }
        if (type === 'success') {
            toast.textContent = message
            setTimeout(dismiss, 5000)
        } else {
            [...toasts.querySelectorAll('.ml-alert--danger')].filter(other => other.firstElementChild?.textContent === message).forEach(other => other.remove())
            toast.setAttribute('role', 'alert')
            toast.innerHTML = errorToast(message)
            toast.querySelector('button').addEventListener('click', dismiss)
        }
        toasts.append(toast)
    }

    private clearToasts() {
        this.contentTarget.querySelector('.ml-alerts')?.replaceChildren()
    }

    // Dispatch an event a listener can answer with event.detail.respondWith(promise): that
    // promise, else `fallback()` (the bundle endpoint).
    private respond<T>(name: string, detail: object, fallback: () => Promise<T>): Promise<T> {
        let answer: Promise<T> | null = null
        this.dispatchEvent(name, {...detail, respondWith: (promise: Promise<T>) => answer = promise})
        return (answer as Promise<T> | null) ?? fallback()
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
