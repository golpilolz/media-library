// Calls to the bundle's endpoints. They answer {"result": "success", …}; anything else
// (or an HTTP error) rejects with an HttpError: the server message, or the HTTP status.

import type {MediaFile, MediaFileInfo} from './types.js'

export class HttpError extends Error {
    constructor(message: string, readonly status: number) {
        super(message)
    }
}

const ACCEPT_JSON = {Accept: 'application/json'}

const send = async (url: string, init: RequestInit): Promise<any> => {
    const response = await fetch(url, init)
    const json = await response.json().catch(() => null)
    if (!response.ok || json?.result !== 'success') {
        throw new HttpError(json?.message ?? `HTTP ${response.status}`, response.status)
    }
    return json
}

// The widget's CSRF token on write requests (empty token: CSRF protection is off).
export const csrfHeaders = (csrfToken: string): Record<string, string> => csrfToken === '' ? {} : {'X-CSRF-Token': csrfToken}

// A file of an endpoint response, without the extra keys (e.g. upload's `parent`).
export const toMediaFile = ({id, name, url, size = null, width = null, height = null}: any): MediaFile =>
    ({id, name, url, size, width, height})

// `url` with these query parameters set.
export const withQuery = (url: string, params: Record<string, string>): string => {
    const target = new URL(url, window.location.href)
    Object.entries(params).forEach(([key, value]) => target.searchParams.set(key, value))
    return target.toString()
}

// GET `url`?folder=<id>: the files of one folder (folder_files endpoint), loaded when it's opened.
export const fetchFolderFiles = async (url: string, folder: number): Promise<MediaFile[]> => {
    const json = await send(withQuery(url, {folder: String(folder)}), {headers: ACCEPT_JSON})
    return (json.files ?? []).map(toMediaFile)
}

export const fetchJson = async <T>(url: string): Promise<T> => {
    const response = await fetch(url, {headers: ACCEPT_JSON})
    if (!response.ok) {
        throw new Error(`${response.status} ${response.statusText}`)
    }
    return response.json()
}

export const postJson = (url: string, body: object, csrfToken = ''): Promise<any> => send(url, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', ...ACCEPT_JSON, ...csrfHeaders(csrfToken)},
    body: JSON.stringify(body),
})

// Same request as a Dropzone upload: multipart fields `file` and `folder`.
export const uploadFile = async (url: string, file: Blob, name: string, folder: number, csrfToken = ''): Promise<MediaFile> => {
    const formData = new FormData()
    formData.append('file', file, name)
    formData.append('folder', String(folder))
    const json = await send(url, {method: 'POST', headers: {...ACCEPT_JSON, ...csrfHeaders(csrfToken)}, body: formData})
    return toMediaFile(json.file)
}

// GET `url`?file=<id>: the file details of the file_info endpoint.
export const fetchFileInfo = async (url: string, id: number): Promise<MediaFileInfo> => {
    const json = await send(withQuery(url, {file: String(id)}), {headers: ACCEPT_JSON})
    return json.file
}
