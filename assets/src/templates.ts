// Markup of the popup (layout, tiles, grid states) and of the widget's preview tiles.

import type {MediaFile, MediaFolder} from './types.js'
import {LANG} from './lang.js'
import {CLOSE_ICON, escapeHtml, fileMeta, iconFor, isImage} from './utils.js'

// `upload`: show the "Importer" button (an upload URL is set).
export const layoutTemplate = (upload: boolean): string => {
    const searchIcon = '<svg class="ml-search-icon" viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M11 11l3.5 3.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>'

    return `
        <header class="ml-header">
            <span class="ml-grabber" aria-hidden="true"></span>
            <h2 class="ml-heading">${LANG.title}</h2>
        </header>
        <div class="ml-toolbar">
            <nav class="ml-breadcrumb" aria-label="${LANG.breadcrumb}"></nav>
            <div class="ml-toolbar-actions">
                <button type="button" class="ml-icon-btn" data-ml-action="sort" title="${LANG.sortButton(LANG.sortAsc)}" aria-label="${LANG.sortButton(LANG.sortAsc)}" aria-haspopup="menu"><span class="icon-sort-alpha-asc"></span></button>
                <button type="button" class="ml-icon-btn" data-ml-action="open-folder" title="${LANG.openFolder}" aria-label="${LANG.openFolder}"><span class="icon-folder-open"></span></button>
                <button type="button" class="ml-icon-btn" data-ml-action="zoom" title="${LANG.zoom}" aria-label="${LANG.zoom}"><span class="icon-zoom-in"></span></button>
                <button type="button" class="ml-icon-btn" data-ml-action="actions" title="${LANG.actions}" aria-label="${LANG.actions}" aria-haspopup="menu"><span class="icon-more"></span></button>
                ${upload ? `<button type="button" class="ml-icon-btn" data-ml-action="upload" title="${LANG.upload}" aria-label="${LANG.upload}"><span class="icon-upload"></span></button>
                <input type="file" class="ml-upload-input" multiple hidden tabindex="-1">` : ''}
                <label class="ml-search-field">${searchIcon}
                    <input type="search" class="ml-search" placeholder="${LANG.search}" aria-label="${LANG.search}">
                </label>
            </div>
        </div>
        <div class="ml-body">
            <nav class="ml-tree" aria-label="${LANG.folders}"></nav>
            <div class="ml-content" tabindex="-1"></div>
        </div>
        <div class="ml-infos"></div>
        <footer class="ml-footer">
            <span class="ml-status" aria-live="polite"></span>
            <div class="ml-footer-actions">
                <button type="button" class="ml-btn" data-ml-action="cancel">${LANG.cancel}</button>
                <button type="button" class="ml-btn ml-btn-primary" data-ml-action="validate" disabled>${LANG.select}</button>
            </div>
        </footer>
        <div class="ml-alerts" aria-live="polite"></div>
        <div class="ml-context-menu" role="menu" hidden></div>
        <dialog class="ml-zoom"><img alt=""></dialog>
        <dialog class="ml-dialog"></dialog>`
}

// Keep in sync with the widget template.
// Multiple: the tile is focusable (arrow keys reorder it) and described by the hint `hintId`.
export const previewTemplate = (file: MediaFile, multiple: boolean, identifier: string, hintId = ''): string => {
    const name = escapeHtml(file.name)
    const reorder = multiple ? ` tabindex="0"${hintId ? ` aria-describedby="${escapeHtml(hintId)}"` : ''}` : ''
    return `<div class="ml-preview-item" data-file-id="${file.id}" title="${name}"${reorder}>
        <span class="ml-preview-thumb ml-thumb--${isImage(file) ? 'picture' : iconFor(file)}">${isImage(file) ? `<img src="${escapeHtml(file.url)}" alt="" loading="lazy">` : ''}</span>
        <span class="ml-preview-name">${name}</span>
        ${multiple ? `<button type="button" class="ml-preview-remove" data-action="${identifier}#remove" data-${identifier}-id-param="${file.id}" aria-label="${LANG.remove} ${name}" title="${LANG.remove}">
            ${CLOSE_ICON}
        </button>` : ''}
    </div>`
}

// Tiles are buttons: Tab reaches them, Space/Enter select a file (aria-pressed), Enter
// opens a folder, the ContextMenu key (or Shift+F10) opens the actions menu.
export const folderTile = (folder: MediaFolder): string => `
    <button type="button" class="ml-item ml-folder" data-folder-id="${folder.id}" title="${escapeHtml(folder.name)}">
        <span class="ml-thumb ml-thumb--folder"><span class="icon-folder" aria-hidden="true"></span></span>
        <span class="ml-title">${escapeHtml(folder.name)}</span>
    </button>`

export const fileTile = (file: MediaFile, selected: boolean): string => {
    const meta = fileMeta(file)
    return `
    <button type="button" class="ml-item ml-file ${selected ? 'active' : ''}" aria-pressed="${selected}" data-file-id="${file.id}" title="${escapeHtml(file.name)}">
        <span class="ml-thumb ml-thumb--${isImage(file) ? 'picture' : iconFor(file)}">
            ${isImage(file) ? `<img src="${escapeHtml(file.url)}" alt="" loading="lazy" decoding="async">` : ''}
        </span>
        <span class="ml-title">${escapeHtml(file.name)}</span>
        ${meta.length ? `<span class="ml-meta">${meta.map(part => `<span>${escapeHtml(part)}</span>`).join('<span class="ml-meta-sep"> · </span>')}</span>` : ''}
    </button>`
}

// The grid while it waits (spinner), or an error with a button running `action` ("retry", "reload").
export const gridStatus = (text: string, action?: string): string => action
    ? `<p class="ml-grid-status" role="alert">${text} <button type="button" class="ml-btn" data-ml-action="${action}">${LANG.retry}</button></p>`
    : `<p class="ml-grid-status" role="status"><span class="ml-spinner" aria-hidden="true"></span>${text}</p>`

// "Ce dossier est vide", and what can be done here. Upload has a visible button (the toolbar's
// is an icon whose name is only a tooltip, absent on touch screens), and the drag hint only
// shows where there's a mouse to drag with. The root can't hold files: the way forward is a folder.
export const emptyState = (root: boolean, upload: boolean): string => {
    let actions = ''
    if (root) {
        actions = `${upload ? `<p class="ml-empty-hint">${LANG.emptyRoot}</p>` : ''}
            <button type="button" class="ml-btn ml-btn-primary ml-empty-action" data-ml-action="new-folder">${LANG.newFolder}</button>`
    } else if (upload) {
        actions = `<button type="button" class="ml-btn ml-btn-primary ml-empty-action" data-ml-action="upload">${LANG.upload}</button>
            <p class="ml-empty-hint ml-empty-hint--drop">${LANG.emptyFolderDrop}</p>`
    }
    return `<div class="ml-empty">
        <span class="ml-empty-icon icon-folder-open" aria-hidden="true"></span>
        <p class="ml-empty-title">${LANG.emptyFolder}</p>
        ${actions}
    </div>`
}

// An error toast's content: the message and its dismiss button.
export const errorToast = (message: string): string => `<span>${escapeHtml(message)}</span>
    <button type="button" class="ml-alert-close" aria-label="${LANG.close}" title="${LANG.close}">${CLOSE_ICON}</button>`

// One row of the move dialog's folder list; `current`: the file's own folder (not a target).
export const moveRow = (folder: MediaFolder, current: boolean, children: string): string => `<li>
    <label class="ml-move-folder">
        <input type="radio" name="target" value="${folder.id}" ${current ? 'disabled' : ''}>
        <span class="icon-folder"></span> ${escapeHtml(folder.name)}
        ${current ? `<span class="ml-move-current">${LANG.currentFolder}</span>` : ''}
    </label>
    ${children}
</li>`
