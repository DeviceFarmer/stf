import type {UiNode, UiTree} from './ui-source'

export interface Locator {
  // The Appium locator strategy, as passed to findElement.
  strategy: string
  value: string
  matches: number
}

type Condition = [attribute: string, value: string]

function present(value: string | undefined): value is string {
  return Boolean(value && value.trim())
}

function count(tree: UiTree, test: (node: UiNode) => boolean) {
  return tree.nodes.reduce((total, node) => total + (test(node) ? 1 : 0), 0)
}

function matchesAll(node: UiNode, type: string | null, conditions: Condition[]) {
  return (!type || node.type === type) &&
    conditions.every(([attribute, value]) => node.attributes[attribute] === value)
}

function javaString(value: string) {
  return '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'
}

function xpathString(value: string) {
  if (!value.includes('"')) {
    return '"' + value + '"'
  }
  if (!value.includes('\'')) {
    return '\'' + value + '\''
  }
  return 'concat(' + value.split('"').map(part => '"' + part + '"').join(', \'"\', ') + ')'
}

function predicateString(value: string) {
  return '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'
}

function xpathFor(conditions: Condition[], type: string) {
  return '//' + type + '[' + conditions.map(([attribute, value]) =>
    '@' + attribute + '=' + xpathString(value)).join(' and ') + ']'
}

export function absoluteXpath(tree: UiTree, node: UiNode) {
  const steps: string[] = []
  for (let current: UiNode | null = node; current; current = current.parent) {
    steps.unshift(current.type + '[' + current.position + ']')
  }
  return '/' + tree.rootTag + '/' + steps.join('/')
}

/** Picks the first candidate that finds only this element, falling back to the first one. */
function best(tree: UiTree, node: UiNode, candidates: Condition[][]) {
  const usable = candidates.filter(conditions => conditions.length &&
    conditions.every(([, value]) => present(value)))
  const scored = usable.map(conditions => ({
    conditions, matches: count(tree, other => matchesAll(other, node.type, conditions))
  }))
  return scored.find(item => item.matches === 1) || null
}

function androidLocators(tree: UiTree, node: UiNode): Locator[] {
  const attributes = node.attributes
  const id = attributes['resource-id']
  const description = attributes['content-desc']
  const text = attributes.text
  const locators: Locator[] = []
  if (present(id)) {
    locators.push({strategy: 'id', value: id
      , matches: count(tree, other => other.attributes['resource-id'] === id)})
  }
  if (present(description)) {
    locators.push({strategy: 'accessibility id', value: description
      , matches: count(tree, other => other.attributes['content-desc'] === description)})
  }
  const candidates: Condition[][] = [
    [['resource-id', id ?? '']]
    , [['content-desc', description ?? '']]
    , [['text', text ?? '']]
    , [['resource-id', id ?? ''], ['text', text ?? '']]
    , [['resource-id', id ?? ''], ['content-desc', description ?? '']]
  ]
  const unique = best(tree, node, candidates)
  const selectorMethods: Record<string, string> = {
    'resource-id': 'resourceId', 'content-desc': 'description', text: 'text'
  }
  if (unique) {
    locators.push({
      strategy: '-android uiautomator'
      , value: 'new UiSelector().className(' + javaString(node.type) + ')' + unique.conditions
        .map(([attribute, value]) => '.' + selectorMethods[attribute] + '(' + javaString(value) + ')')
        .join('')
      , matches: 1
    })
  }
  else {
    const instance = tree.nodes.filter(other => other.type === node.type).indexOf(node)
    locators.push({
      strategy: '-android uiautomator'
      , value: 'new UiSelector().className(' + javaString(node.type) + ').instance(' + instance + ')'
      , matches: 1
    })
  }
  locators.push(unique ?
    {strategy: 'xpath', value: xpathFor(unique.conditions, node.type), matches: 1} :
    {strategy: 'xpath', value: absoluteXpath(tree, node), matches: 1})
  locators.push({strategy: 'class name', value: node.type
    , matches: count(tree, other => other.type === node.type)})
  return locators
}

function iosLocators(tree: UiTree, node: UiNode): Locator[] {
  const {name, label, value} = node.attributes
  const locators: Locator[] = []
  if (present(name)) {
    locators.push({strategy: 'accessibility id', value: name
      , matches: count(tree, other => other.attributes.name === name)})
  }
  const unique = best(tree, node, [
    [['name', name ?? '']]
    , [['label', label ?? '']]
    , [['value', value ?? '']]
    , [['name', name ?? ''], ['value', value ?? '']]
    , [['label', label ?? ''], ['value', value ?? '']]
  ])
  const typeCondition = 'type == ' + predicateString(node.type)
  if (unique) {
    const predicate = unique.conditions.map(([attribute, text]) =>
      attribute + ' == ' + predicateString(text)).join(' AND ')
    locators.push({strategy: '-ios predicate string', value: typeCondition + ' AND ' + predicate
      , matches: 1})
    locators.push({strategy: '-ios class chain', value: '**/' + node.type + '[`' + predicate + '`]'
      , matches: 1})
    locators.push({strategy: 'xpath', value: xpathFor(unique.conditions, node.type), matches: 1})
  }
  else {
    const sameType = tree.nodes.filter(other => other.type === node.type)
    locators.push({strategy: '-ios class chain'
      , value: '**/' + node.type + '[' + (sameType.indexOf(node) + 1) + ']', matches: 1})
    locators.push({strategy: 'xpath', value: absoluteXpath(tree, node), matches: 1})
  }
  locators.push({strategy: 'class name', value: node.type
    , matches: count(tree, other => other.type === node.type)})
  return locators
}

export function locatorsFor(tree: UiTree, node: UiNode): Locator[] {
  return tree.platform === 'iOS' ? iosLocators(tree, node) : androidLocators(tree, node)
}
