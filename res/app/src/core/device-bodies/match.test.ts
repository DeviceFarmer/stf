import {describe, expect, it} from 'vitest'
import type {Device} from '../devices/types'
import {libraryBodies} from './bodies'
import {matchBody, parseName} from './match'

function android(manufacturer: string, marketName: string | null, model: string, width: number, height: number,
  inches: number) {
  return {platform: 'Android', manufacturer, marketName, model, display: {width, height, size: inches}} as unknown as Device
}

const apple = (model: string, width: number, height: number) => (
  {platform: 'iOS', manufacturer: 'Apple', marketName: 'My Galaxy S25', model, display: {width, height}} as Device)

const idOf = (device: Device) => matchBody(device)?.id

describe('parseName', () => {
  it.each([
    ['Galaxy S25 Ultra', 'Samsung', {series: ['galaxy', 's'], generation: 25, variant: ['ultra']}]
    , ['Samsung Galaxy Tab S9+ 5G', 'Samsung', {series: ['galaxy', 'tab', 's'], generation: 9, variant: ['plus']}]
    , ['iPhone SE (2nd generation)', 'Apple', {series: ['iphone', 'se'], generation: 2, variant: []}]
    , ['iPad Pro (12.9-inch) (4th generation)', 'Apple', {series: ['ipad', 'pro'], generation: 4, variant: []}]
    , ['Nothing Phone (3a) Pro', 'Nothing', {series: ['phone'], generation: 3, variant: ['a', 'pro']}]
    , ['iPhone XS Max', 'Apple', {series: ['iphone', 'xs', 'max'], variant: []}]
  ])('takes %s apart', (name, brand, parsed) => {
    expect(parseName(name, brand)).toEqual(parsed)
  })
})

describe('matchBody', () => {
  it('finds every body by its own name', () => {
    for (const {id, label, brand, type} of libraryBodies) {
      if (brand !== 'Apple' && type !== 'laptop') {
        expect(idOf(android(brand, label, 'X', 1, 1, 1))).toBe(id)
      }
    }
  })

  it.each([
    ['iPhone12,1', 828, 1792, 'iPhone11']
    , ['iPhone18,3', 1206, 2622, 'iPhone17']
    , ['iPhone11,2', 1125, 2436, 'iPhoneXS']
    , ['iPad8,11', 2048, 2732, 'iPadPro129Gen4']
    , ['iPad16,3', 1668, 2420, 'iPadPro11M4']
  ])('knows the Apple model %s', (model, width, height, id) => {
    expect(idOf(apple(model, width, height))).toBe(id)
  })

  it.each([
    ['iPhone10,5', 1080, 1920, 'iPhone6Plus']
    , ['iPhone8,1', 750, 1334, 'iPhone6']
    , ['iPhone6,2', 640, 1136, 'iPhone5']
    , ['iPad7,11', 1620, 2160, 'iPadGen8']
  ])('gives the Apple model %s the one most like it', (model, width, height, id) => {
    expect(idOf(apple(model, width, height))).toBe(id)
  })

  it('goes by the screen for an Apple model that it does not know', () => {
    expect(matchBody(apple('iPhone99,1', 1206, 2622))).toMatchObject({brand: 'Apple', type: 'phone'})
    expect(matchBody(apple('iPad99,1', 1668, 2420))).toMatchObject({brand: 'Apple', type: 'tablet'})
  })

  it.each([
    ['Galaxy Tab A11', 'SM-X133', 800, 1340, 8.68, 'galaxyTabA11']
    , ['Galaxy S6', 'SM-G920F', 1440, 2560, 5.06, 'galaxyS5']
    , ['Galaxy S7', 'SAMSUNG-SM-G930A', 1440, 2560, 5.09, 'galaxyS5']
    , ['Galaxy Note4', 'SAMSUNG-SM-N910A', 1440, 2560, 5.71, 'galaxyS5']
    , ['Galaxy Note Edge', 'SM-N915T', 1600, 2560, 5.2, 'galaxyS5']
    , ['Galaxy S24 Ultra', 'SM-S928B', 1440, 3120, 6.8, 'galaxyS25Ultra']
    , ['Galaxy S22+', 'SM-S906B', 1080, 2340, 6.6, 'galaxyS25Plus']
    , ['Galaxy S21 5G', 'SM-G991B', 1080, 2400, 6.2, 'galaxyS25']
  ])('gives a Samsung %s the body of the same or a similar device', (name, model, width, height, inches, id) => {
    expect(idOf(android('SAMSUNG', name, model, width, height, inches))).toBe(id)
  })

  it('gives a device without a name one of its brand', () => {
    expect(matchBody(android('GOOGLE', null, 'sdk_gphone64_arm64', 1080, 2400, 6.27))).toMatchObject({brand: 'Google'})
  })

  it.each([
    ['XIAOMI', 'Redmi Note 11', '2201117TG', 1080, 2400, 6.43]
    , ['ONEPLUS', 'OnePlus 8T', 'KB2003', 1080, 2400, 6.55]
    , ['HUAWEI', 'HONOR 9A', 'DUB-LX1', 720, 1520, 6.27]
    , ['HMD GLOBAL', null, ' 1 Plus', 480, 960, 5.56]
    , ['QMOBILE', null, 'GLi Lite', 480, 800, 5.46]
    , ['ANDROID', null, 'Numy3G_AX10', 1280, 800, 9.43]
    , ['SAMSUNG', 'Galaxy Watch', 'SM-R890', 450, 450, 1.4]
  ])('has nothing like the %s %s', (manufacturer, name, model, width, height, inches) => {
    expect(matchBody(android(manufacturer, name, model, width, height, inches))).toBeUndefined()
  })

  it('has nothing for a device that says little about itself', () => {
    expect(matchBody({platform: 'Android'} as Device)).toBeUndefined()
    expect(matchBody({} as Device)).toBeUndefined()
  })
})
