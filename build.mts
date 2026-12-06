//
// Copyright © 2022-2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
//

import cp from 'node:child_process'
import fs from 'node:fs'
import {createRequire} from 'node:module'
import path from 'node:path'

import type protobufjs from 'protobufjs'
import type {Diagnostic} from 'typescript'
import type {Configuration, Stats} from 'webpack'

var requireFromRoot = createRequire(import.meta.url)

function runCommand(command: string, args: string[]) {
  return new Promise<void>(function(resolve, reject) {
    var child = cp.spawn(command, args, {
      stdio: 'inherit'
    , env: Object.assign({}, process.env, {
        PATH: path.join(import.meta.dirname, 'node_modules', '.bin') +
          path.delimiter + process.env.PATH
      })
    })
    child.on('error', reject)
    child.on('exit', function(code, signal) {
      if (code === 0) {
        resolve()
        return
      }
      reject(new Error([command].concat(args).join(' ') + ' exited with ' +
        (signal ? 'signal ' + signal : 'code ' + code)))
    })
  })
}

async function jsonlint() {
  var files = fs.readdirSync('.', {withFileTypes: true})
    .filter(function(entry) {
      return entry.isFile() && !entry.name.startsWith('.') && entry.name.endsWith('.json')
    })
    .map(function(entry) {
      return entry.name
    })
  if (fs.existsSync('.yo-rc.json')) {
    files.unshift('.yo-rc.json')
  }
  var invalid = files.filter(function(file) {
    try {
      JSON.parse(fs.readFileSync(file, 'utf8'))
      return false
    }
    catch (error) {
      console.error(file + ': ' + (error as Error).message)
      return true
    }
  })
  if (invalid.length > 0) {
    throw new Error('Invalid JSON in ' + invalid.join(', '))
  }
}

async function eslint() {
  var ESLint = (await import('eslint')).ESLint
  var cli = new ESLint({
    cache: true
  , fix: false
  , errorOnUnmatchedPattern: false
  })

  var results = await cli.lintFiles([
    'lib/**/*.ts'
    , 'res/app/src/**/*.{ts,tsx}'
    , 'res/app/*.ts'
    , 'res/common/**/*.{ts,mts}'
    , '*.{ts,mts}'
    , 'test/**/*.mts'
    , 'tools/ios-prototype/**/*.mts'
    , 'test/playwright/**/*.ts'
    , '.github/scripts/**/*.mts'
  ])
  var formatter = await cli.loadFormatter('stylish')
  console.log(await formatter.format(results))

  var errorCount = results.reduce(function(total, result) {
    return total + result.errorCount
  }, 0)

  if (errorCount > 0) {
    throw new Error('ESLint error')
  }
}

async function checkversion() {
  console.log('Checking STF version...')
  await runCommand('./bin/stf', ['-V'])
}

interface WireTypesOptions {
  proto: string
  namespace?: string
  out: string
  name: string
  codes: boolean
}

async function writeWireTypes(options: WireTypesOptions) {
  var protobuf = (await import('protobufjs')).default
  var root = new protobuf.Root().loadSync(options.proto, {keepCase: true})
  root.resolveAll()
  var namespace = (options.namespace ?
    root.lookup(options.namespace) :
    root) as protobufjs.Namespace
  var scalars: Record<string, string> = {
    double: 'number'
  , float: 'number'
  , int32: 'number'
  , uint32: 'number'
  , sint32: 'number'
  , fixed32: 'number'
  , sfixed32: 'number'
  , bool: 'boolean'
  , string: 'string'
  , bytes: 'Buffer'
  }
  var types = namespace.nestedArray.filter(function(nested): nested is protobufjs.Type {
    return nested instanceof protobuf.Type
  })
  var enums = namespace.nestedArray.filter(function(nested): nested is protobufjs.Enum {
    return nested instanceof protobuf.Enum
  })
  function valueType(field: protobufjs.Field) {
    if (field.resolvedType instanceof protobuf.Type) {
      return field.resolvedType.name
    }
    if (field.resolvedType instanceof protobuf.Enum) {
      return 'number'
    }
    if (!scalars[field.type]) {
      throw new Error(options.proto + ' uses the unsupported protobuf type ' + field.type)
    }
    return scalars[field.type]
  }
  var reserved = [
    'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do'
  , 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'import'
  , 'in', 'instanceof', 'new', 'null', 'return', 'super', 'switch', 'this', 'throw', 'true', 'try'
  , 'typeof', 'var', 'void', 'while', 'with'
  ]
  function parameterName(field: protobufjs.Field) {
    return reserved.indexOf(field.name) === -1 ? field.name : field.name + 'Value'
  }
  function argumentType(field: protobufjs.Field) {
    var type = valueType(field)
    if (field.resolvedType instanceof protobuf.Enum) {
      type = 'number | string'
    }
    if (field.resolvedType instanceof protobuf.Type) {
      type = '(' + type + ' | Partial<' + type + 'Fields>)'
    }
    return field.repeated ? 'Array<' + type + '>' : type
  }
  function fieldType(field: protobufjs.Field) {
    if (field.repeated) {
      return valueType(field) + '[]'
    }
    return field.required ? valueType(field) : valueType(field) + ' | null'
  }
  var lines: string[] = []
  enums.forEach(function(type) {
    lines.push('export interface ' + type.name + 'Values {')
    Object.keys(type.values).forEach(function(name) {
      lines.push('  readonly ' + name + ': ' + type.values[name])
    })
    lines.push('}', '')
  })
  types.forEach(function(type) {
    lines.push('export interface ' + type.name + 'Fields {')
    type.fieldsArray.forEach(function(field) {
      lines.push('  ' + field.name + ': ' + fieldType(field))
    })
    lines.push('}', '')
    lines.push('export interface ' + type.name + ' extends ' + type.name + 'Fields {')
    if (options.codes) {
      lines.push('  $code: number')
    }
    lines.push('  encode(): Buffer', '  encodeNB(): Buffer', '}', '')
    lines.push('export interface ' + type.name + 'Constructor {')
    lines.push('  new(values: Partial<' + type.name + 'Fields>): ' + type.name)
    lines.push('  new(' + type.fieldsArray.map(function(field) {
      return parameterName(field) + '?: ' + argumentType(field) + ' | null'
    }).join(', ') + '): ' + type.name)
    lines.push('  decode(buffer: Buffer | Uint8Array): ' + type.name)
    if (options.codes) {
      lines.push('  $code: number')
    }
    lines.push('  prototype: ' + type.name, '}', '')
  })
  lines.push('export interface ' + options.name + ' {')
  enums.forEach(function(type) {
    lines.push('  ' + type.name + ': ' + type.name + 'Values')
  })
  types.forEach(function(type) {
    lines.push('  ' + type.name + ': ' + type.name + 'Constructor')
  })
  if (options.codes) {
    lines.push('  ReverseMessageType: Record<number, keyof MessageTypeValues>')
  }
  lines.push('}', '')
  fs.mkdirSync(path.dirname(options.out), {recursive: true})
  fs.writeFileSync(options.out, lines.join('\n'))
}

async function wireTypes() {
  await writeWireTypes({
    proto: path.join(process.cwd(), 'lib', 'wire', 'wire.proto')
  , out: path.join(process.cwd(), 'lib', 'types', 'wire.d.ts')
  , name: 'Wire'
  , codes: true
  })
  await writeWireTypes({
    proto: requireFromRoot.resolve('@devicefarmer/stfservice-prebuilt/prebuilt/noarch/wire.proto')
  , namespace: 'jp.co.cyberagent.stf.proto'
  , out: path.join(process.cwd(), 'lib', 'types', 'stfservice-wire.d.ts')
  , name: 'StfServiceWire'
  , codes: false
  })
}

async function typecheck() {
  await runCommand('tsc', ['-p', 'res/app/tsconfig.json'])
  await runCommand('tsc', ['-p', 'lib/tsconfig.json', '--noEmit'])
  await runCommand('tsc', ['-p', 'tsconfig.json'])
}

async function compile() {
  var ts = (await import('typescript')).default
  var configPath = path.join(process.cwd(), 'lib', 'tsconfig.json')
  var host = Object.assign({}, ts.sys, {
    onUnRecoverableConfigFileDiagnostic: function(diagnostic: Diagnostic) {
      throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))
    }
  })
  var config = ts.getParsedCommandLineOfConfigFile(configPath, {}, host)
  if (!config) {
    throw new Error('Unable to read ' + configPath)
  }
  var program = ts.createProgram(config.fileNames, config.options)
  var result = program.emit()
  var diagnostics = config.errors.concat(ts.getPreEmitDiagnostics(program), result.diagnostics)
  if (diagnostics.length === 0) {
    return
  }
  console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCanonicalFileName: function(fileName: string) {
      return fileName
    }
  , getCurrentDirectory: ts.sys.getCurrentDirectory
  , getNewLine: function() {
      return ts.sys.newLine
    }
  }))
  throw new Error('TypeScript error')
}

async function clean() {
  await Promise.all([
    './tmp'
    , './res/build'
    , '.eslintcache'
  ].map(function(target) {
    return fs.promises.rm(target, {recursive: true, force: true})
  }))
}

async function runWebpack(label: string, config: Configuration) {
  var webpack = (await import('webpack')).default
  return new Promise<Stats>(function(resolve, reject) {
    webpack(config, function(err, stats) {
      if (err) {
        reject(err)
        return
      }

      console.log('[' + label + ']', (stats as Stats).toString({
        colors: true
      }))
      if ((stats as Stats).hasErrors()) {
        reject(new Error(label + ' compiled with errors'))
        return
      }
      resolve(stats as Stats)
    })
  })
}

// For production
async function webpackBuild() {
  var config = (await import('./webpack.config.mts')).webpack
  var stats = await runWebpack('webpack', config)

  // Save stats to a json file
  // Can be analyzed in http://webpack.github.io/analyse/
  fs.mkdirSync('./tmp', {recursive: true})
  fs.writeFileSync(path.join('./tmp', 'stats.json'), JSON.stringify(stats.toJson()))
}

async function webpackOthers() {
  var webpack = (await import('webpack')).default
  var config = Object.create((await import('./res/common/status/webpack.config.mts')).default)
  config.plugins = config.plugins.concat(
    new webpack.DefinePlugin({
      'process.env': {
        NODE_ENV: JSON.stringify('production')
      }
    })
  )
  config.devtool = false

  await runWebpack('webpack-others', config)
}

var poDir = './res/common/lang/po'
var potFile = path.join(poDir, 'stf.pot')
var translationsDir = './res/common/lang/translations'
var langsFile = './res/common/lang/langs.json'
var translatingDoc = './doc/TRANSLATING.md'

async function extractTranslations() {
  var GettextExtractor = (await import('gettext-extractor')).default.GettextExtractor
  var JsExtractors = (await import('gettext-extractor')).default.JsExtractors
  var extractor = new GettextExtractor()
  var singular = {arguments: {text: 0}}

  extractor
    .createJsParser([
      JsExtractors.callExpression(['t', 'gettext', 'translate'], singular)
    , JsExtractors.callExpression(['tn', 'translatePlural'], {
        arguments: {text: 1, textPlural: 2}
      })
    ])
    .parseFilesGlob('./res/app/src/**/*.@(ts|tsx)', {
      ignore: ['./res/app/src/**/*.test.@(ts|tsx)']
    })

  return extractor
}

function poFiles() {
  return fs.readdirSync(poDir).filter(function(name) {
    return /\.po$/.test(name)
  }).map(function(name) {
    return path.join(poDir, name)
  })
}

// strings is what translations/stf.<language>.json stores under the language
async function compileCatalog(file: string) {
  var gettextParser = await import('gettext-parser')
  var po = gettextParser.po.parse(fs.readFileSync(file))
  var language = po.headers.Language ||
    path.basename(file, '.po').replace(/^stf\./, '')
  var strings: Record<string, string | string[]> = {}

  Object.keys(po.translations).forEach(function(context) {
    Object.keys(po.translations[context]!).forEach(function(msgid) {
      var entry = po.translations[context]![msgid]!
      var translated = entry.msgstr.filter(Boolean)
      var fuzzy = /\bfuzzy\b/.test(entry.comments && entry.comments.flag || '')
      if (msgid && translated.length && !fuzzy) {
        strings[msgid] = entry.msgid_plural ? entry.msgstr : entry.msgstr[0]!
      }
    })
  })

  return {language: language, strings: strings, po: po}
}

function catalogFile(language: string) {
  return path.join(translationsDir, 'stf.' + language + '.json')
}

interface ExtractedMessage {
  text: string | null
  textPlural?: string | null | undefined
  context?: string | null | undefined
  references: string[]
  comments: string[]
}

// Only the escapes gettext-parser decodes (newlines are split into lines);
// \a, \b, \v and \f would read back as plain letters.
var poEscapes: Record<string, string> = {
  '\t': '\\t'
, '\r': '\\r'
, '"': '\\"'
, '\\': '\\\\'
}

function compareCodeUnits(a: string, b: string) {
  if (a < b) {
    return -1
  }
  if (a > b) {
    return 1
  }
  return 0
}

function escapePoString(value: string) {
  var escaped = ''
  for (var i = 0; i < value.length; i++) {
    var ch = value[i]!
    escaped += poEscapes[ch] || ch
  }
  return escaped
}

function formatPoKeyword(keyword: string, text: string) {
  var parts = text.split('\n')
  if (parts.length === 1) {
    return [keyword + ' "' + escapePoString(text) + '"']
  }
  var lines = [keyword + ' ""']
  parts.forEach(function(part, index) {
    var suffix = index < parts.length - 1 ? '\\n' : ''
    lines.push('"' + escapePoString(part) + suffix + '"')
  })
  return lines
}

function normalizeReferenceFile(reference: string) {
  return reference.replace(/\\/g, '/').replace(/^\.\//, '').replace(/:\d+$/, '')
}

// Deterministic, locale-independent POT output with file-only #: references
// so routine line edits and developer locales do not churn stf.pot.
function formatPot(messages: ExtractedMessage[]) {
  var lines = [
    'msgid ""'
  , 'msgstr ""'
  , '"Content-Type: text/plain; charset=UTF-8\\n"'
  , ''
  ]
  // An empty msgid would duplicate the header entry.
  var sorted = messages.filter(function(message) {
    return message.text
  }).sort(function(a, b) {
    return compareCodeUnits(a.context || '', b.context || '') ||
      compareCodeUnits(a.text || '', b.text || '')
  })

  sorted.forEach(function(message) {
    Array.from(new Set(message.comments)).sort(compareCodeUnits).forEach(function(comment) {
      lines.push('#. ' + comment)
    })
    Array.from(new Set(message.references.map(normalizeReferenceFile)))
      .filter(Boolean)
      .sort(compareCodeUnits)
      .forEach(function(file) {
        lines.push('#: ' + file)
      })
    if (message.context) {
      lines.push(...formatPoKeyword('msgctxt', message.context))
    }
    lines.push(...formatPoKeyword('msgid', message.text || ''))
    if (message.textPlural) {
      lines.push(...formatPoKeyword('msgid_plural', message.textPlural))
      lines.push('msgstr[0] ""')
      lines.push('msgstr[1] ""')
    }
    else {
      lines.push('msgstr ""')
    }
    lines.push('')
  })

  return lines.join('\n')
}

async function translateExtract() {
  var messages = (await extractTranslations()).getMessages()
  fs.mkdirSync(path.dirname(potFile), {recursive: true})
  fs.writeFileSync(potFile, formatPot(messages))
}

// The catalogs are build output, so a pull from Transifex only changes po files.
// Clearing them first keeps a removed language out of the bundle.
async function translateCompile() {
  fs.rmSync(translationsDir, {recursive: true, force: true})
  fs.mkdirSync(translationsDir, {recursive: true})
  for (var file of poFiles()) {
    var catalog = await compileCatalog(file)
    var output: Record<string, typeof catalog.strings> = {}
    output[catalog.language] = catalog.strings
    fs.writeFileSync(catalogFile(catalog.language), JSON.stringify(output))
  }
}

var translatorsStart = '<!-- translators:start -->'
var translatorsEnd = '<!-- translators:end -->'

// Entries of the "# Translators:" comment Transifex writes at the top of each
// po file, as "Name (user(at)domain)" without the years. Anonymous accounts show up
// there as hashes and are left out.
function poTranslators(file: string) {
  var hash = /^[0-9a-f]{20,}(_[0-9a-f]+)?$/
  var names = new Set<string>()
  var inBlock = false
  for (var line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.startsWith('#')) {
      break
    }
    if (line.startsWith('# Translators:')) {
      inBlock = true
    }
    else if (inBlock) {
      var entry = /^#\s*(.*?)\s*(?:<([^>]*)>)?\s*(?:,\s*[\d-]+)?\s*$/.exec(line)
      var name = entry && entry[1]
      var email = entry && entry[2]
      if (name && !hash.test(name)) {
        names.add(email && !hash.test(email) ?
          name + ' (' + email.replace('@', '(at)') + ')' : name)
      }
    }
  }
  return Array.from(names).sort(function(a, b) {
    return a.toLowerCase().localeCompare(b.toLowerCase())
  })
}

async function renderTranslators() {
  var displayNames = new Intl.DisplayNames(['en'], {type: 'language'})
  var lines: string[] = []
  for (var file of poFiles()) {
    var language = (await compileCatalog(file)).language
    var names = poTranslators(file)
    if (names.length) {
      var label = displayNames.of(language.replace('_', '-'))
      lines.push('- **' + label + ' (`' + language + '`)**: ' + names.join(', '))
    }
  }
  return lines.length ? lines.join('\n') : '_No translators are recorded in the po files yet._'
}

function splitTranslatingDoc(doc: string) {
  var start = doc.indexOf(translatorsStart)
  var end = doc.indexOf(translatorsEnd)
  if (start < 0 || end < start) {
    throw new Error(translatingDoc + ' has no ' + translatorsStart + ' ... ' +
      translatorsEnd + ' section')
  }
  return {
    head: doc.slice(0, start + translatorsStart.length)
  , current: doc.slice(start + translatorsStart.length, end).trim()
  , tail: doc.slice(end)
  }
}

// Rewrites the list of current translators in doc/TRANSLATING.md
async function translateContributors() {
  var doc = splitTranslatingDoc(fs.readFileSync(translatingDoc, 'utf8'))
  fs.writeFileSync(translatingDoc, doc.head + '\n' + await renderTranslators() + '\n' + doc.tail)
}

// An unknown placeholder renders as an empty string
function unknownPlaceholders(file: string, po: {translations: Record<string, Record<string, {
  msgid_plural?: string, msgstr: string[]
}>>}) {
  function placeholders(text: string) {
    return (text.match(/\{\{\s*[\w.]+\s*\}\}/g) || []).map(function(placeholder) {
      return placeholder.replace(/[{}\s]/g, '')
    })
  }

  var problems: string[] = []
  Object.keys(po.translations).forEach(function(context) {
    Object.keys(po.translations[context]!).filter(Boolean).forEach(function(msgid) {
      var entry = po.translations[context]![msgid]!
      var known = new Set(placeholders(msgid).concat(placeholders(entry.msgid_plural || '')))
      entry.msgstr.forEach(function(msgstr) {
        placeholders(msgstr).filter(function(name) {
          return !known.has(name)
        }).forEach(function(name) {
          problems.push(file + ': unknown placeholder {{' + name + '}} in the translation of "' +
            msgid + '"')
        })
      })
    })
  })
  return problems
}

// Fails when stf.pot or langs.json is out of date, or
// when a translation uses a placeholder its source string does not have
async function translateCheck() {
  var gettextParser = await import('gettext-parser')
  var problems: string[] = []

  function messageKey(
    context: string | null | undefined
  , text: string | null
  , textPlural: string | null | undefined
  ) {
    return JSON.stringify([context || '', text, textPlural || ''])
  }
  var extractedMessages = (await extractTranslations()).getMessages()
  var expectedPot = formatPot(extractedMessages)
  if (!fs.existsSync(potFile)) {
    problems.push(potFile + ' is missing, run `node build.mts translate-extract`')
  }
  else {
    var committedPot = fs.readFileSync(potFile, 'utf8').replace(/\r\n/g, '\n')
    if (committedPot !== expectedPot) {
      var extracted = new Set(extractedMessages.filter(function(message) {
        return message.text
      }).map(function(message) {
        return messageKey(message.context, message.text, message.textPlural)
      }))
      var pot: ReturnType<typeof gettextParser.po.parse>['translations'] | null = null
      try {
        pot = gettextParser.po.parse(committedPot).translations
      }
      catch (err) {
        problems.push(
          potFile + ' cannot be parsed (' + (err as Error).message +
          '), run `node build.mts translate-extract`'
        )
      }
      if (pot) {
        var committedTranslations = pot
        var committed = new Set<string>()
        Object.keys(committedTranslations).forEach(function(context) {
          Object.keys(committedTranslations[context]!).filter(Boolean).forEach(function(msgid) {
            var plural = committedTranslations[context]![msgid]!.msgid_plural
            committed.add(messageKey(context, msgid, plural))
          })
        })
        var missing = Array.from(extracted).sort(compareCodeUnits).filter(function(key) {
          return !committed.has(key)
        })
        var stale = Array.from(committed).sort(compareCodeUnits).filter(function(key) {
          return !extracted.has(key)
        })
        var details = missing.map(function(key) {
          return '\n  missing: ' + JSON.parse(key)[1]
        }).join('') + stale.map(function(key) {
          return '\n  no longer in the sources: ' + JSON.parse(key)[1]
        }).join('')
        if (!details) {
          details = '\n  entries, order or source file references do not match extracted output'
        }
        problems.push(potFile + ' is out of date, run `node build.mts translate-extract`' + details)
      }
    }
  }

  var languages: Record<string, string> = JSON.parse(fs.readFileSync(langsFile, 'utf8'))
  var compiled = new Set<string>()
  for (var file of poFiles()) {
    var catalog = await compileCatalog(file)
    compiled.add(catalog.language)

    if (!languages[catalog.language]) {
      problems.push(file + ': ' + catalog.language + ' is missing from langs.json')
    }

    problems.push(...unknownPlaceholders(file, catalog.po))
  }

  Object.keys(languages).filter(function(language) {
    return language !== 'en' && !compiled.has(language)
  }).forEach(function(language) {
    problems.push('langs.json lists ' + language + ' but ' + poDir + ' has no catalog for it')
  })

  if (problems.length) {
    problems.forEach(function(problem) {
      console.error(problem)
    })
    throw new Error(problems.length + ' translation problem(s)')
  }
}

async function translatePush() {
  console.log('Pushing translation source to Transifex...')
  await runCommand('tx', ['push', '-s'])
}

async function translatePull() {
  console.log('Pulling translations from Transifex...')
  // A fresh checkout is newer than Transifex, which tx would otherwise skip
  await runCommand('tx', ['pull', '--translations', '--force'])
}

var tasks: Record<string, Array<string | (() => Promise<void>)>> = {
  jsonlint: [jsonlint]
, eslint: [eslint]
, typecheck: ['wire-types', typecheck]
, 'wire-types': [wireTypes]
, compile: ['wire-types', compile]
, clean: [clean]
, webpack: ['translate-compile', webpackBuild]
, 'webpack-others': [webpackOthers]
, checkversion: [checkversion]
, 'translate-extract': [translateExtract]
, 'translate-compile': [translateCompile]
, 'translate-push': [translatePush]
, 'translate-pull': [translatePull]
, 'translate-check': [translateCheck]
, 'translate-contributors': [translateContributors]
, translate: [
    'translate-extract'
  , 'translate-push'
  , 'translate-pull'
  , 'translate-compile'
  , 'translate-contributors'
  ]
, build: ['compile', 'clean', 'webpack']
, lint: ['jsonlint', 'eslint', 'typecheck', 'translate-check']
, test: ['compile', 'lint', 'checkversion']
}

async function runTask(name: string) {
  var started = Date.now()
  console.log('Starting \'' + name + '\'...')
  try {
    for (var step of tasks[name]!) {
      if (typeof step === 'string') {
        await runTask(step)
      }
      else {
        await step()
      }
    }
  }
  catch (error) {
    console.error('\'' + name + '\' failed after ' + (Date.now() - started) + ' ms')
    throw error
  }
  console.log('Finished \'' + name + '\' after ' + (Date.now() - started) + ' ms')
}

function printUsage() {
  console.error('Usage: node build.mts <task> [<task>...]')
  console.error('Tasks: ' + Object.keys(tasks).join(', '))
}

var requested = process.argv.slice(2)
var unknown = requested.filter(function(name) {
  return !Object.hasOwn(tasks, name)
})

if (requested.length === 0 || unknown.length > 0) {
  if (unknown.length > 0) {
    console.error('Unknown task: ' + unknown.join(', '))
  }
  printUsage()
  process.exitCode = 1
}
else {
  try {
    for (var name of requested) {
      await runTask(name)
    }
  }
  catch (error) {
    console.error('Build failed: ' + (error instanceof Error ? error.message : String(error)))
    process.exitCode = 1
  }
}
