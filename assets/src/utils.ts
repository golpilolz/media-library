// Constants and pure helpers (no DOM state).

import type {MediaFile} from './types.js'
import {LANG} from './lang.js'

export const ROOT = 0
export const EVENT_PREFIX = 'golpilolz_media-library'
export const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'svg', 'bmp']
const ICONS: Record<string, string[]> = {
    pdf: ['pdf'],
    doc: ['doc', 'docx', 'odt', 'rtf'],
    xls: ['xls', 'xlsx', 'ods', 'csv'],
    zip: ['zip', 'rar', '7z', 'gz', 'tar'],
}

export const escapeHtml = (value: unknown): string => String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

// The file name's extension: the query string, the fragment and dots in directories don't count.
export const extension = (url: string): string => {
    const path = url.split(/[?#]/)[0]
    const name = path.slice(path.lastIndexOf('/') + 1)
    const dot = name.lastIndexOf('.')
    return dot === -1 ? '' : name.slice(dot + 1).toLowerCase()
}

export const isImage = (file: MediaFile): boolean => IMAGE_EXTENSIONS.includes(extension(file.url))

export const iconFor = (file: MediaFile): string => familyOf(extension(file.url))

// The family of an extension: an ICONS key, or 'txt' for anything else.
export const familyOf = (ext: string): string => {
    for (const [icon, extensions] of Object.entries(ICONS)) {
        if (extensions.includes(ext)) {
            return icon
        }
    }
    return 'txt'
}

export const byName = (asc: boolean) => (a: { name: string }, b: { name: string }): number =>
    (asc ? 1 : -1) * a.name.localeCompare(b.name, undefined, {sensitivity: 'base', numeric: true})

export const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max)

export const reducedMotion = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches

// Follow one pointer until it's released: `move` on each pointermove, `end` on pointerup/cancel.
export const trackPointer = (element: HTMLElement, pointerId: number, move: (event: PointerEvent) => void, end: (event: PointerEvent) => void) => {
    const abort = new AbortController()
    const stop = (event: PointerEvent) => {
        abort.abort()
        end(event)
    }
    element.setPointerCapture(pointerId)
    element.addEventListener('pointermove', move, {signal: abort.signal})
    element.addEventListener('pointerup', stop, {signal: abort.signal})
    element.addEventListener('pointercancel', stop, {signal: abort.signal})
}

export const CLOSE_ICON = '<svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/></svg>'

// 1536 -> "1,5 Ko" (LANG units, base 1024).
export const formatSize = (bytes: number): string => {
    const units = LANG.sizeUnits
    let value = bytes
    let unit = 0
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024
        unit++
    }
    const digits = unit === 0 || value >= 100 ? 0 : 1
    return `${value.toLocaleString(LANG.locale, {maximumFractionDigits: digits})} ${units[unit]}`
}

// ["1,5 Mo", "1600 × 900"], without what isn't known.
export const fileMeta = (file: MediaFile): string[] => [
    typeof file.size === 'number' ? formatSize(file.size) : null,
    file.width && file.height ? `${file.width} × ${file.height}` : null,
].filter((part): part is string => part !== null)

// What a person calls the file ("Image JPEG", "Document Word"…) rather than its MIME type.
export const fileKind = (ext: string, mimeType?: string | null): string | null => {
    const name = ext === 'jpg' ? 'JPEG' : ext.toUpperCase()
    if (IMAGE_EXTENSIONS.includes(ext)) {
        return LANG.kindImage(name)
    }
    switch (ext === '' ? '' : familyOf(ext)) {
        case 'pdf':
            return LANG.kindPdf
        case 'doc':
            return LANG.kindDocument(['doc', 'docx'].includes(ext) ? 'Word' : ext === 'odt' ? 'OpenDocument' : name)
        case 'xls':
            return ext === 'csv' ? LANG.kindCsv : LANG.kindSpreadsheet(['xls', 'xlsx'].includes(ext) ? 'Excel' : 'OpenDocument')
        case 'zip':
            return LANG.kindArchive(name)
    }
    if (ext === 'txt' || mimeType?.startsWith('text/')) {
        return LANG.kindText
    }
    if (mimeType?.startsWith('image/')) {
        return LANG.kindImage('').trim()
    }
    return ext ? LANG.kindFile(name) : mimeType ?? null
}
