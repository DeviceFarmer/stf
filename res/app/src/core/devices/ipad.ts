import type {Device} from './types'
import {translate, useLanguage, useTranslation, type TranslateParams} from '../i18n'

export function isIpad(device: Pick<Device, 'platform' | 'model'>): boolean {
  return device.platform === 'iOS' && /^iPad/i.test(device.model ?? '')
}

// The texts are written for iPhones. Naming the iPad in the translated text needs no second
// translation of each of them.
export function nameIpad(text: string, language = useLanguage.getState().language): string {
  const inflected = language === 'pl' ? text.replace(/iPhonie/g, 'iPadzie').replace(/iPhone['’](?=\p{L})/gu, 'iPad') : text
  return inflected.replace(/iPhone/g, 'iPad')
}

export function translateFor(device: Pick<Device, 'platform' | 'model'>, msgid: string): string {
  return isIpad(device) ? nameIpad(translate(msgid)) : translate(msgid)
}

// Use its `t` for texts about the device itself
export function useDeviceTranslation(device: Pick<Device, 'platform' | 'model'>) {
  const {t, ...rest} = useTranslation()
  return {...rest, t: isIpad(device) ? (msgid: string, params?: TranslateParams) => nameIpad(t(msgid, params)) : t}
}
