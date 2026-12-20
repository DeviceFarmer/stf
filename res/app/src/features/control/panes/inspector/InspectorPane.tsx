import {useEffect, useMemo, useRef, useState} from 'react'
import {
  ActionIcon, Alert, Badge, Button, Code, Group, ScrollArea, Table, Text, TextInput, Tooltip
} from '@mantine/core'
import {
  IconChevronDown, IconChevronRight, IconClick, IconRefresh, IconSearch
} from '@tabler/icons-react'
import {formatDate} from '@/core/date-format'
import {gettext, useTranslation} from '@/core/i18n'
import {CopyButton} from '@/ui/CopyButton'
import {NothingToShow} from '@/ui/NothingToShow'
import type {PaneProps} from '../../types'
import {loadSource, selectNode, hoverNode, setPicking, useInspector} from './inspector-store'
import {locatorsFor} from './locators'
import {nodeLabel, shortType, type UiNode, type UiTree} from './ui-source'
import classes from './InspectorPane.module.css'

const errorMessages: Record<string, string> = {
  IOS_APPIUM_NOT_INSTALLED: gettext(
    'Appium is not installed on the provider. Run "npm install -g appium" and ' +
    '"appium driver install xcuitest", then restart STF.'
  )
  , IOS_APPIUM_FAILED: gettext('Appium could not start on the provider. Check the provider log.')
  , IOS_APPIUM_SESSION_FAILED: gettext(
    'Appium could not start WebDriverAgent on the simulator. Check the provider log.'
  )
  , IOS_SOURCE_UNAVAILABLE: gettext('The simulator did not return its UI hierarchy. Try again.')
  , IOS_SOURCE_UNSUPPORTED: gettext('Inspecting is available on iOS simulators only.')
}

function matchesFilter(node: UiNode, filter: string) {
  return node.type.toLowerCase().includes(filter) ||
    Object.values(node.attributes).some(value => value.toLowerCase().includes(filter))
}

/** Nodes to list: everything under expanded nodes, or filter matches with their ancestors. */
function visibleNodes(tree: UiTree, collapsed: Set<number>, filter: string) {
  if (filter) {
    const shown = new Set<number>()
    for (const node of tree.nodes) {
      if (matchesFilter(node, filter)) {
        for (let current: UiNode | null = node; current && !shown.has(current.id); current = current.parent) {
          shown.add(current.id)
        }
      }
    }
    return tree.nodes.filter(node => shown.has(node.id))
  }
  const result: UiNode[] = []
  const walk = (nodes: UiNode[]) => {
    for (const node of nodes) {
      result.push(node)
      if (!collapsed.has(node.id)) {
        walk(node.children)
      }
    }
  }
  walk(tree.roots)
  return result
}

function TreeRow({node, selected, collapsed, filtering, serial, onToggle}: {
  node: UiNode
  selected: boolean
  collapsed: boolean
  filtering: boolean
  serial: string
  onToggle: (id: number) => void
}) {
  const label = nodeLabel(node)
  return (
    <div
      role='treeitem'
      aria-selected={selected}
      aria-level={node.depth + 1}
      {...(node.children.length ? {'aria-expanded': !collapsed} : {})}
      data-node={node.id}
      className={`${classes.row} ${selected ? classes.selected : ''}`}
      style={{paddingLeft: 4 + node.depth * 14}}
      onClick={() => selectNode(serial, node.id)}
      onMouseEnter={() => hoverNode(serial, node.id)}
    >
      {node.children.length && !filtering ?
        <ActionIcon
          size='xs'
          variant='subtle'
          color='gray'
          aria-label={collapsed ? 'Expand' : 'Collapse'}
          onClick={(event) => {
            event.stopPropagation()
            onToggle(node.id)
          }}
        >
          {collapsed ? <IconChevronRight size={12} /> : <IconChevronDown size={12} />}
        </ActionIcon> :
        <span className={classes.spacer} />}
      <span className={classes.type}>{shortType(node)}</span>
      {label && <span className={classes.label}>{label}</span>}
    </div>
  )
}

function NodeDetails({tree, node}: {tree: UiTree, node: UiNode}) {
  const {t} = useTranslation()
  const locators = useMemo(() => locatorsFor(tree, node), [tree, node])
  const rect = node.rect
  return (
    <div className={classes.details}>
      <Text fw={600} size='sm' mb={4}>{t('Locators')}</Text>
      <div className='stf-inspector-locators'>
        {locators.map(locator => (
          <div key={locator.strategy + locator.value} className={classes.locator}>
            <Group gap={6} wrap='nowrap'>
              <Text size='xs' fw={600} className={classes.type}>{locator.strategy}</Text>
              <Tooltip label={t('Elements this locator finds on the current screen')}>
                <Badge size='xs' variant='light' className={classes.badge}
                  color={locator.matches === 1 ? 'teal' : 'orange'}>
                  {locator.matches === 1 ? t('unique') : t('{{count}} matches', {count: locator.matches})}
                </Badge>
              </Tooltip>
              <div className={classes.copy}><CopyButton value={locator.value} /></div>
            </Group>
            <Code block className={classes.code}>{locator.value}</Code>
          </div>
        ))}
      </div>
      <Text fw={600} size='sm' mt='sm' mb={4}>{t('Attributes')}</Text>
      <Table withTableBorder withColumnBorders fz='xs' className='stf-inspector-attributes'>
        <Table.Tbody>
          {rect && tree.platform === 'Android' && (
            <Table.Tr>
              <Table.Td className={classes.strategy}>rect</Table.Td>
              <Table.Td className={classes.value} colSpan={2}>
                {`x=${rect.x} y=${rect.y} width=${rect.width} height=${rect.height}`}
              </Table.Td>
            </Table.Tr>
          )}
          {Object.entries(node.attributes).map(([name, value]) => (
            <Table.Tr key={name}>
              <Table.Td className={classes.strategy}>{name}</Table.Td>
              <Table.Td className={classes.value}>{value}</Table.Td>
              <Table.Td className={classes.copy}><CopyButton value={value} /></Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </div>
  )
}

export default function InspectorPane({device, control}: PaneProps) {
  const {t} = useTranslation()
  const {serial} = device
  const inspector = useInspector(serial)
  const {tree, selected, loading, error, picking} = inspector
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set())
  const [filter, setFilter] = useState('')
  const treeRef = useRef<HTMLDivElement>(null)
  const ios = device.platform === 'iOS'
  const query = filter.trim().toLowerCase()
  const selectedNode = tree && selected !== null ? tree.nodes[selected] ?? null : null

  useEffect(() => setCollapsed(new Set()), [tree])

  useEffect(() => () => setPicking(serial, false), [serial])

  // Open the branches around an element picked on the screen and bring it into view.
  useEffect(() => {
    if (!selectedNode) {
      return
    }
    setCollapsed(current => {
      let changed = false
      const next = new Set(current)
      for (let node = selectedNode.parent; node; node = node.parent) {
        changed = next.delete(node.id) || changed
      }
      return changed ? next : current
    })
    requestAnimationFrame(() => {
      treeRef.current?.querySelector(`[data-node="${selectedNode.id}"]`)
        ?.scrollIntoView({block: 'nearest'})
    })
  }, [selectedNode])

  const rows = useMemo(() => tree ? visibleNodes(tree, collapsed, query) : [], [tree, collapsed, query])

  function toggle(id: number) {
    setCollapsed(current => {
      const next = new Set(current)
      if (!next.delete(id)) {
        next.add(id)
      }
      return next
    })
  }

  function refresh() {
    loadSource(device, control)
  }

  return (
    <div className={`${classes.root} stf-inspector`}>
      <Group className={classes.toolbar} gap='xs'>
        <Button
          size='xs'
          leftSection={<IconRefresh size={14} />}
          loading={loading}
          onClick={refresh}
        >
          {tree ? t('Refresh') : t('Inspect screen')}
        </Button>
        <Tooltip label={t('Click an element on the device screen to select it')}>
          <Button
            size='xs'
            variant={picking ? 'filled' : 'light'}
            leftSection={<IconClick size={14} />}
            disabled={!tree}
            aria-pressed={picking}
            onClick={() => setPicking(serial, !picking)}
          >
            {t('Select element')}
          </Button>
        </Tooltip>
        <TextInput
          size='xs'
          className={classes.grow}
          placeholder={t('Filter by type, id, text…')}
          aria-label={t('Filter elements')}
          leftSection={<IconSearch size={14} />}
          value={filter}
          disabled={!tree}
          onChange={(event) => setFilter(event.currentTarget.value)}
        />
        {inspector.capturedAt && (
          <Text size='xs' c='dimmed' ml='auto'>
            {t('Captured {{time}}', {time: formatDate(inspector.capturedAt, 'mediumTime')})}
          </Text>
        )}
      </Group>
      {error && (
        <Alert color='red' variant='light' className='stf-inspector-error'>
          {errorMessages[error] ? t(errorMessages[error]) : error}
        </Alert>
      )}
      {loading && ios && !tree && (
        <Alert color='blue' variant='light'>
          {t('The first inspection of a simulator starts WebDriverAgent through Appium, which can take a minute or more.')}
        </Alert>
      )}
      {!tree ?
        <NothingToShow
          message={t('Capture the UI hierarchy to browse elements and copy their locators.')}
        /> :
        <div className={classes.panels} onMouseLeave={() => hoverNode(serial, null)}>
          <ScrollArea className={classes.tree} viewportRef={treeRef} type='auto'>
            <div role='tree' aria-label={t('UI hierarchy')}>
              {rows.map(node => (
                <TreeRow
                  key={node.id}
                  node={node}
                  selected={node.id === selected}
                  collapsed={collapsed.has(node.id)}
                  filtering={Boolean(query)}
                  serial={serial}
                  onToggle={toggle}
                />
              ))}
              {!rows.length && <Text size='xs' c='dimmed' p='xs'>{t('No elements match the filter.')}</Text>}
            </div>
          </ScrollArea>
          <ScrollArea className={classes.detailsScroll} type='auto'>
            {selectedNode ?
              <NodeDetails tree={tree} node={selectedNode} /> :
              <Text size='sm' c='dimmed' p='sm'>
                {t('Select an element in the tree, or use Select element and click the device screen.')}
              </Text>}
          </ScrollArea>
        </div>}
    </div>
  )
}
