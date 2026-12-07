import {useCallback, useEffect, useMemo, useRef, useState, type FormEvent} from 'react'
import {
  ActionIcon
  , Alert
  , Box
  , Anchor
  , Breadcrumbs
  , FileButton
  , Group
  , Loader
  , Paper
  , Progress
  , Stack
  , Table
  , Text
  , TextInput
  , Tooltip
  , UnstyledButton
} from '@mantine/core'
import {Dropzone} from '@mantine/dropzone'
import {
  IconAlertCircle
  , IconCornerLeftUp
  , IconDownload
  , IconFolderOpen
  , IconFolderRoot
  , IconPlayerPlay
  , IconUpload
} from '@tabler/icons-react'
import {createDeviceStore} from '@/core/device-store'
import {translate, useTranslation} from '@/core/i18n'
import {errorMessage, openConfirm} from '@/ui/modals'
import {NothingToShow} from '@/ui/NothingToShow'
import {notifyFailure} from '@/ui/notify'
import type {PaneProps} from '../../types'
import {
  compareEntries
  , fileIcon
  , fileIsDir
  , formatFileDate
  , formatFileSize
  , formatPermissionMode
  , normalizePath
  , type FileEntry
} from './fileUtils'
import {batchProblem, uploadErrorMessage, uploadFile} from './upload'
import classes from './ExplorerPane.module.css'

const explorerPaths = createDeviceStore<string>('/')

function cleanPath(path: string): string {
  const normalized = normalizePath(path)
  return normalized.length > 1 ? normalized.replace(/\/$/, '') : normalized
}

function parentPath(path: string): string {
  return cleanPath(path.split('/').slice(0, -1).join('/'))
}

function saveFile(href: string, name: string) {
  const link = document.createElement('a')
  link.href = href
  link.download = name
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
}

function PathBreadcrumbs({path, onOpen}: {path: string, onOpen: (path: string) => void}) {
  const segments = path.split('/').filter(Boolean)
  return (
    <Breadcrumbs separatorMargin={4} className={classes.breadcrumbs}>
      <Anchor component='button' type='button' size='sm' onClick={() => onOpen('/')} className={classes.crumb}>
        <IconFolderRoot size={16} />
      </Anchor>
      {segments.map((segment, index) => {
        const target = `/${segments.slice(0, index + 1).join('/')}`
        return index === segments.length - 1 ?
          <Text key={target} size='sm' fw={600}>{segment}</Text> :
          <Anchor key={target} component='button' type='button' size='sm' onClick={() => onOpen(target)}>
            {segment}
          </Anchor>
      })}
    </Breadcrumbs>
  )
}

function EntryName({entry, busy, onOpen}: {entry: FileEntry, busy: boolean, onOpen: () => void}) {
  const {icon: Icon, color} = fileIcon(entry)
  const directory = fileIsDir(entry.mode)
  return (
    <UnstyledButton onClick={onOpen} className={classes.name} data-directory={directory || undefined}>
      <Group gap='xs' wrap='nowrap'>
        <Box c={`${color}.6`} className={classes.icon}>
          <Icon size={18} />
        </Box>
        <Text size='sm' fw={directory ? 500 : 400} className={classes.nameText}>{entry.name}</Text>
        {busy && <Loader size={14} />}
        {!directory && !busy && <IconDownload size={14} className={classes.downloadHint} />}
      </Group>
    </UnstyledButton>
  )
}

export default function ExplorerPane({device, control}: PaneProps) {
  const {t} = useTranslation()
  const serial = device.serial
  const path = explorerPaths.useValue(serial)
  const [search, setSearch] = useState(path)
  const [files, setFiles] = useState<FileEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [retrieving, setRetrieving] = useState<Record<string, boolean>>({})
  const [upload, setUpload] = useState<{name: string, index: number, total: number, fraction: number} | null>(null)
  const requestId = useRef(0)
  // Set before the replace prompt opens, so a second drop cannot start another batch.
  const uploading = useRef(false)
  // Clears the file input, or picking the same file again would not fire a change.
  const resetFileInput = useRef<() => void>(null)

  const listDir = useCallback((target: string) => {
    const dir = cleanPath(target)
    const id = ++requestId.current
    explorerPaths.set(serial, dir)
    setSearch(dir)
    setLoading(true)
    setError(null)
    control.fslist(dir)
      .then((result) => {
        if (id === requestId.current) {
          setFiles(Array.isArray(result.body) ? result.body : [])
        }
      })
      .catch((err) => {
        if (id === requestId.current) {
          setFiles([])
          setError(errorMessage(err))
        }
      })
      .finally(() => {
        if (id === requestId.current) {
          setLoading(false)
        }
      })
  }, [control, serial])

  useEffect(() => {
    listDir(explorerPaths.get(serial))
  }, [listDir, serial])

  const sorted = useMemo(() => files.slice().sort(compareEntries), [files])

  function dirEnterLocation(event: FormEvent) {
    event.preventDefault()
    if (search) {
      listDir(search)
    }
  }

  function getFile(name: string) {
    const file = cleanPath(`${path}/${name}`)
    setRetrieving((state) => ({...state, [file]: true}))
    control.fsretrieve(file)
      .then((result) => {
        if (result.body) {
          saveFile(result.body.href, name)
        }
      })
      .catch((err) => {
        notifyFailure(err, translate('Failed to download file'))
      })
      .finally(() => {
        setRetrieving((state) => {
          const next = {...state}
          delete next[file]
          return next
        })
      })
  }

  async function uploadFiles(selected: File[]) {
    // While a listing loads, files may still hold the previous folder's entries. After a
    // failed listing there is nothing to check for files that would be replaced.
    if (!selected.length || uploading.current || loading || error) {
      return
    }
    const problem = batchProblem(selected)
    if (problem) {
      notifyFailure(problem, t('Upload failed'))
      resetFileInput.current?.()
      return
    }
    uploading.current = true
    try {
      await uploadBatch(selected)
    }
    finally {
      uploading.current = false
      setUpload(null)
      resetFileInput.current?.()
    }
  }

  async function uploadBatch(selected: File[]) {
    const dir = path
    // A folder of the same name is not replaced: the device refuses it.
    const listed = new Set(files.filter((entry) => !fileIsDir(entry.mode)).map((entry) => entry.name))
    const replaced = selected.filter((file) => listed.has(file.name)).map((file) => file.name)
    if (replaced.length && !await openConfirm({
      title: t('Replace files?')
      , message: t('These files already exist in {{dir}} and will be replaced: {{names}}', {
        dir
        , names: replaced.join(', ')
      })
      , confirmLabel: t('Replace')
    })) {
      return
    }
    for (const [index, file] of selected.entries()) {
      setUpload({name: file.name, index, total: selected.length, fraction: 0})
      try {
        await uploadFile(control, file, cleanPath(`${dir}/${file.name}`), (fraction) => {
          setUpload((state) => state && {...state, fraction})
        })
      }
      catch (err) {
        notifyFailure(uploadErrorMessage(err), t('Failed to upload {{name}}', {name: file.name}))
      }
    }
    if (explorerPaths.get(serial) === dir) {
      listDir(dir)
    }
  }

  function openEntry(entry: FileEntry) {
    if (fileIsDir(entry.mode)) {
      listDir(`${path}/${entry.name}`)
    }
    else {
      getFile(entry.name)
    }
  }

  return (
    <Stack gap='sm' className='stf-explorer'>
      <Paper withBorder p='xs' className={classes.toolbar}>
        <Stack gap={6}>
          <form name='explorerForm' onSubmit={dirEnterLocation}>
            <Group gap='xs' wrap='nowrap'>
              <ActionIcon
                variant='default'
                size='lg'
                onClick={() => listDir(parentPath(path))}
                disabled={path === '/'}
                className='stf-explorer-up'
              >
                <IconCornerLeftUp size={18} />
              </ActionIcon>
              <TextInput
                className={classes.location}
                value={search}
                onChange={(event) => setSearch(event.currentTarget.value)}
                leftSection={<IconFolderOpen size={16} />}
                rightSection={loading ? <Loader size={14} /> : undefined}
                autoCorrect='off'
                autoCapitalize='off'
                spellCheck={false}
                autoComplete='off'
                name='path'
                styles={{input: {fontFamily: 'var(--mantine-font-family-monospace)'}}}
              />
              <ActionIcon type='submit' variant='filled' size='lg' className='stf-explorer-go'>
                <IconPlayerPlay size={16} />
              </ActionIcon>
              <FileButton onChange={uploadFiles} resetRef={resetFileInput} multiple>
                {(props) => (
                  <Tooltip label={t('Upload files to this folder')}>
                    <ActionIcon
                      {...props}
                      variant='default'
                      size='lg'
                      loading={Boolean(upload)}
                      disabled={loading || Boolean(error)}
                      aria-label={t('Upload files to this folder')}
                      className='stf-explorer-upload'
                    >
                      <IconUpload size={16} />
                    </ActionIcon>
                  </Tooltip>
                )}
              </FileButton>
            </Group>
          </form>
          <PathBreadcrumbs path={path} onOpen={listDir} />
          {upload && (
            <Stack gap={2} className='stf-explorer-progress'>
              <Text size='xs' c='dimmed' truncate>
                {upload.total > 1 ?
                  t('Uploading {{name}} ({{index}} of {{total}})', {
                    name: upload.name, index: upload.index + 1, total: upload.total
                  }) :
                  t('Uploading {{name}}', {name: upload.name})}
              </Text>
              <Progress value={upload.fraction * 100} size='sm' />
            </Stack>
          )}
        </Stack>
      </Paper>

      {error && (
        <Alert color='red' variant='light' icon={<IconAlertCircle size={18} />} title={t('Error')}>
          {error}
        </Alert>
      )}

      <Dropzone
        onDrop={uploadFiles}
        activateOnClick={false}
        enablePointerEvents
        disabled={Boolean(upload) || loading || Boolean(error)}
        multiple
        className={classes.dropzone}
      >
        <Paper withBorder className={`selectable ${classes.listing}`}>
          <Table.ScrollContainer minWidth={560} type='native'>
            <Table striped highlightOnHover verticalSpacing={6} className='stf-explorer-table'>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>{t('Name')}</Table.Th>
                  <Table.Th w={100}>{t('Size')}</Table.Th>
                  <Table.Th w={190}>{t('Date')}</Table.Th>
                  <Table.Th w={130}>{t('Permissions')}</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {sorted.map((entry) => (
                  <Table.Tr key={entry.name} data-name={entry.name}>
                    <Table.Td>
                      <EntryName
                        entry={entry}
                        busy={Boolean(retrieving[cleanPath(`${path}/${entry.name}`)])}
                        onOpen={() => openEntry(entry)}
                      />
                    </Table.Td>
                    <Table.Td>
                      <Text size='sm' c='dimmed' className={classes.nowrap}>
                        {fileIsDir(entry.mode) ? '-' : formatFileSize(entry.size)}
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      <Text size='sm' c='dimmed' ff='monospace' className={classes.nowrap}>
                        {formatFileDate(entry.mtimeMs ?? entry.mtime)}
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      <Text size='sm' ff='monospace' fs='italic' className={classes.nowrap}>
                        {formatPermissionMode(entry.mode)}
                      </Text>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
          {!loading && !error && sorted.length === 0 && (
            <NothingToShow message={t('This folder is empty')} icon={<IconFolderOpen size={30} />} />
          )}
        </Paper>
      </Dropzone>
      <Text size='xs' c='dimmed'>{t('Drop files on the list to upload them to this folder.')}</Text>
    </Stack>
  )
}
