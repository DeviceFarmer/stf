import {ModalsProvider} from '@mantine/modals'
import {cleanup, render} from '@testing-library/react'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import type {Control} from '@/core/control'
import {mergeObject} from '@/core/collection'
import type {Device, DeviceNetwork} from '@/core/devices/types'
import {AuthProviders} from '@/ui/AuthProviders'
import InfoPane from './InfoPane'

vi.mock('@/core/i18n', () => ({
  useTranslation: () => ({t: (text: string) => text, language: 'en'})
, gettext: (text: string) => text
, translate: (text: string) => text
}))

const wifi = {connected: true, type: 'WIFI', subtype: '', failover: false, roaming: false}
const wifiRows = {
  Connected: 'Yes', 'Airplane Mode': '-', 'Using Fallback': 'No', Roaming: 'No', Type: 'Wi-Fi', 'Sub Type': '-'
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({
    matches: false
  , addEventListener: vi.fn()
  , removeEventListener: vi.fn()
  }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function networkRows(network?: Partial<DeviceNetwork>) {
  const control = {getSdStatus: () => new Promise(() => {})} as unknown as Control
  const view = render(
    <AuthProviders>
      <ModalsProvider>
        <InfoPane device={{serial: 'phone', network} as Device} control={control} />
      </ModalsProvider>
    </AuthProviders>
  )
  return Object.fromEntries([...view.container.querySelectorAll('.stf-info-network tr')]
    .map(row => [row.querySelector('th')!.textContent, row.querySelector('td')!.textContent]))
}

describe('InfoPane network card', () => {
  it.each([
    [{state: 'in_service', operator: 'T-Mobile', manual: false}
    , {'Service State': 'In Service', Operator: 'T-Mobile', 'Operator Selection': 'Automatic'}]
  , [{state: 'out_of_service', operator: null, manual: true}
    , {'Service State': 'Out of Service', 'Operator Selection': 'Manual'}]
  , [{state: 'emergency_only', operator: '', manual: null}, {'Service State': 'Emergency Calls Only'}]
  , [{state: 'power_off'}, {'Service State': 'Radio Off'}]
  , [{state: 'unknown_7'}, {}]
  , [{state: null}, {}]
  , [{}, {}]
  ])('shows what is known of the phone network: %j', (phoneNetwork, rows) => {
    expect(networkRows({...wifi, ...phoneNetwork})).toEqual({...wifiRows, ...rows})
  })

  it('leaves the phone network out if nothing is known of the network', () => {
    expect(Object.keys(networkRows())).toEqual(Object.keys(wifiRows))
  })

  it('keeps the phone network when a change of the connection comes later', () => {
    const device = {network: {state: 'in_service', operator: 'T-Mobile', manual: false}}
    expect(networkRows(mergeObject(device, {network: wifi}).network)).toMatchObject({
      Type: 'Wi-Fi', 'Service State': 'In Service', Operator: 'T-Mobile'
    })
  })
})
