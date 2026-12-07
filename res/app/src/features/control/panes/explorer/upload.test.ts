import {beforeEach, describe, expect, it, vi} from 'vitest'
import type {Control} from '@/core/control'
import {ApiError} from '@/core/api'
import {TransactionError, type TransactionResult} from '@/core/transaction'

const {storeFiles} = vi.hoisted(() => ({storeFiles: vi.fn()}))
vi.mock('@/core/storage', () => ({storeFiles}))
const {batchProblem, uploadErrorMessage, uploadFile} = await import('./upload')

function pushing(progress: number[]) {
  type Pushing = Promise<unknown> & {progressed: (listener: (result: {progress: number}) => void) => unknown}
  const promise = Promise.resolve({}) as Pushing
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
    const file = new File(['data'], '50% done.txt')

    await uploadFile({fspush} as unknown as Control, file, '/sdcard/notes.txt', (value) => progress.push(value))

    // Storage puts the uploaded name into the href unescaped, so the real name stays out of it.
    const [type, [stored]] = storeFiles.mock.calls[0]!
    expect(type).toBe('blob')
    expect(stored.name).toBe('upload')
    expect(await stored.text()).toBe('data')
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
    expect(uploadErrorMessage(failure('FS_ERROR_NO_RESPONSE')))
      .toBe('The device stopped responding. Its provider may run an STF version without file upload.')
  })

  it('suggests the size limit when the connection drops mid-upload', () => {
    expect(uploadErrorMessage(new ApiError(0, '', null)))
      .toBe('The upload was interrupted. The file may be larger than the storage allows.')
  })

  it('shows what the device reported for other failures', () => {
    expect(uploadErrorMessage(failure("Failure: 'couldn't create file: Read-only file system'")))
      .toBe("Failure: 'couldn't create file: Read-only file system'")
    expect(uploadErrorMessage(new ApiError(500, 'Internal Server Error', null))).toBe('500 Internal Server Error')
  })
})

describe('checking a batch before upload', () => {
  function dropped(name: string, path?: string) {
    const file = new File(['x'], name)
    if (path !== undefined) {
      Object.defineProperty(file, 'path', {value: path})
    }
    return file
  }

  it('accepts picked files and files dropped on their own', () => {
    expect(batchProblem([dropped('a.txt'), dropped('b.txt', './b.txt'), dropped('c.txt', '/c.txt')])).toBeNull()
  })

  it('refuses files from a dropped folder', () => {
    expect(batchProblem([dropped('a.txt', '/photos/a.txt')]))
      .toBe('Folders cannot be uploaded. Select the files inside them instead.')
  })

  it('refuses files that would replace each other', () => {
    expect(batchProblem([dropped('a.txt'), dropped('b.txt'), dropped('a.txt')]))
      .toBe('Several files have the same name: a.txt. Upload them one at a time.')
  })
})
