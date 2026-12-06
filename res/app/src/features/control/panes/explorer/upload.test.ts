import {beforeEach, describe, expect, it, vi} from 'vitest'
import type {Control} from '@/core/control'
import {ApiError} from '@/core/api'
import {TransactionError, type TransactionResult} from '@/core/transaction'

const {storeFiles} = vi.hoisted(() => ({storeFiles: vi.fn()}))
vi.mock('@/core/storage', () => ({storeFiles}))
const {uploadErrorMessage, uploadFile} = await import('./upload')

function pushing(progress: number[]) {
  const promise = Promise.resolve({}) as Promise<unknown> & {progressed: (l: (r: {progress: number}) => void) => unknown}
  promise.progressed = (listener) => {
    progress.forEach((value) => listener({progress: value}))
    return promise
  }
  return promise
}

function failure(error: string) {
  return new TransactionError({error} as TransactionResult)
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('uploading a file to the device', () => {
  it('stores the file as a blob, then has the device copy it to the target', async() => {
    storeFiles.mockImplementation((_type, _files, options) => {
      options.onProgress({loaded: 5, total: 10})
      return Promise.resolve({resources: {file: {href: '/s/blob/id/hash'}}})
    })
    const fspush = vi.fn(() => pushing([50, 100]))
    const progress: number[] = []
    const file = new File(['data'], 'notes.txt')

    await uploadFile({fspush} as unknown as Control, file, '/sdcard/notes.txt', (value) => progress.push(value))

    expect(storeFiles).toHaveBeenCalledWith('blob', [file], expect.anything())
    expect(fspush).toHaveBeenCalledWith('/s/blob/id/hash', '/sdcard/notes.txt')
    expect(progress).toEqual([0.25, 0.5, 0.75, 1, 1])
  })

  it('does not ask the device to copy a file that storage refused', async() => {
    storeFiles.mockRejectedValue(new ApiError(413, 'Payload Too Large', null))
    const fspush = vi.fn()

    await expect(uploadFile({fspush} as unknown as Control, new File(['x'], 'big.bin'), '/sdcard/big.bin', () => {}))
      .rejects.toBeInstanceOf(ApiError)
    expect(fspush).not.toHaveBeenCalled()
  })
})

describe('upload error messages', () => {
  it('explains storage size limits and device error codes', () => {
    expect(uploadErrorMessage(new ApiError(413, 'Payload Too Large', null))).toBe('The file is larger than the storage allows.')
    expect(uploadErrorMessage(failure('FS_ERROR_IS_DIR'))).toBe('A folder with this name already exists.')
  })

  it('shows what the device reported for other failures', () => {
    expect(uploadErrorMessage(failure("Failure: 'couldn't create file: Read-only file system'")))
      .toBe("Failure: 'couldn't create file: Read-only file system'")
    expect(uploadErrorMessage(new ApiError(500, 'Internal Server Error', null))).toBe('500 Internal Server Error')
  })
})
