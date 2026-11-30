import {styleText} from 'node:util'

export interface TerminalOutput {
  isTTY?: boolean
  hasColors?(): boolean
}

type Color = 'bold' | 'cyan' | 'green' | 'yellow' | 'red'
type Style = (color: Color, value: string) => string

export function terminalStyle(output?: TerminalOutput): Style {
  const enabled = output?.isTTY && !process.env.NO_COLOR && output.hasColors?.()
  return (color, value) => enabled && value ? styleText(color, value, {validateStream: false}) : value
}

export function formatHelp(text: string, style: Style): string {
  return text.split('\n').map(line => {
    const usage = /^(Usage:)(.*)$/.exec(line)
    if (usage) return style('bold', usage[1]!) + style('cyan', usage[2]!)
    if (/^[^\s:][^:]*:$/.test(line)) return style('bold', line)

    const command = /^(  )(\S.*?)(?:( {2,})(\S.*))?$/.exec(line)
    if (command) return command[1]! + style('cyan', command[2]!) + (command[3] ?? '') + (command[4] ?? '')
    return line
  }).join('\n')
}

const graphemes = new Intl.Segmenter()
const emoji = new RegExp('^\\p{RGI_Emoji}$', 'v')
// Wide and fullwidth CJK, Hangul, kana and compatibility forms.
const wide = /^[\u1100-\u115f\u2329-\u232a\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{1b000}-\u{1b2ff}\u{1f200}-\u{1f251}\u{20000}-\u{3fffd}]/u

export function cellWidth(value: string): number {
  let width = 0
  for (const {segment} of graphemes.segment(value)) {
    if (/^\p{Mark}+$/u.test(segment)) continue
    width += wide.test(segment) || emoji.test(segment) ? 2 : 1
  }
  return width
}
