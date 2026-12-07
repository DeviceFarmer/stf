import type {Control} from '@/core/control'
import {ApiError} from '@/core/api'
import {gettext, translate} from '@/core/i18n'
import {storeFiles} from '@/core/storage'
import {TransactionError} from '@/core/transaction'

interface StoredResource {
  href: string
}

const uploadErrors: Record<string, string> = {
  FS_ERROR_DOWNLOAD: gettext('The device could not download the uploaded file. Upload it again.')
  , FS_ERROR_TIMEOUT: gettext('Copying the file to the device timed out.')
  , FS_ERROR_IS_DIR: gettext('A folder with this name already exists.')
  , FS_ERROR_INVALID: gettext('The file cannot be saved to this location.')
  , FS_ERROR_NO_RESPONSE: gettext('The device stopped responding. Its provider may run an STF version without file upload.')
}

/** Readable reason for a failed upload: a device error code, a storage refusal or the device's own message. */
export function uploadErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 413) {
    return translate('The file is larger than the storage allows.')
  }
  if (error instanceof TransactionError && typeof error.code === 'string') {
    return uploadErrors[error.code] ? translate(uploadErrors[error.code]!) : error.code
  }
  // The storage unit refuses an oversized file mid-upload, and the browser then usually
  // sees a dropped connection rather than the 413.
  if (error instanceof ApiError && error.status === 0) {
    return translate('The upload was interrupted. The file may be larger than the storage allows.')
  }
  if (error instanceof ApiError) {
    return `${error.status} ${error.statusText}`
  }
  return error instanceof Error ? error.message : String(error)
}

/**
 * Why a batch cannot be uploaded as is, or null when it can. Every file lands in one folder
 * under its own name, so a dropped folder would be flattened and two files with the same
 * name would replace each other.
 */
export function batchProblem(files: File[]): string | null {
  // A dropped file carries its path within the drop: "./a.txt" or "/a.txt" at the top
  // level, "/dir/a.txt" inside a folder.
  if (files.some((file) => {
    const path = (file as File & {path?: string}).path
    return typeof path === 'string' && path.replace(/^\.?\//, '').includes('/')
  })) {
    return translate('Folders cannot be uploaded. Select the files inside them instead.')
  }
  const names = files.map((file) => file.name)
  const repeated = [...new Set(names.filter((name, index) => names.indexOf(name) !== index))]
  if (repeated.length) {
    return translate('Several files have the same name: {{names}}. Upload them one at a time.', {
      names: repeated.join(', ')
    })
  }
  return null
}

/**
 * Uploads a file to storage, then has the device copy it to `target`, replacing any file there.
 * Progress runs from 0 to 1: the upload is the first half and the copy to the device the second.
 */
export async function uploadFile(
  control: Control
, file: File
, target: string
, onProgress: (fraction: number) => void
): Promise<void> {
  // The device gets the name from the target. Storage puts the uploaded name in the href
  // unescaped, where a name such as "50%.txt" would break the download.
  const stored = new File([file], 'upload', {type: file.type})
  const response = await storeFiles<{resources: {file: StoredResource}}>('blob', [stored], {
    onProgress: (progress) => onProgress(progress.loaded / progress.total / 2)
  })
  onProgress(0.5)
  await control.fspush(response.resources.file.href, target)
    .progressed((result) => onProgress(0.5 + result.progress / 200))
  onProgress(1)
}
