import {describe, expect, it} from 'vitest'
import {isIpad, nameIpad} from './ipad'
import type {Device} from './types'

const device = (platform: string, model?: string) => ({platform, model}) as Device

describe('iPads', () => {
  it('are told from iPhones by the model', () => {
    expect(isIpad(device('iOS', 'iPad13,18'))).toBe(true)
    expect(isIpad(device('iOS', 'iPad (10th generation)'))).toBe(true)
    expect(isIpad(device('iOS', 'iPhone17,4'))).toBe(false)
    expect(isIpad(device('iOS'))).toBe(false)
    expect(isIpad(device('Android', 'iPad'))).toBe(false)
  })

  it('are named in texts written for iPhones, also where the language inflects the name', () => {
    expect(nameIpad('Restart iPhone', 'en')).toBe('Restart iPad')
    expect(nameIpad("Wyłącz iPhone'a", 'pl')).toBe('Wyłącz iPada')
    expect(nameIpad("Sterowanie iPhone'em", 'pl')).toBe('Sterowanie iPadem')
    expect(nameIpad('Nie znaleziono na iPhonie.', 'pl')).toBe('Nie znaleziono na iPadzie.')
  })
})
