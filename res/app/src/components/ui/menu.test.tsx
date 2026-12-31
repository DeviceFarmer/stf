import {MantineProvider} from '@mantine/core'
import {cleanup, fireEvent, render, screen} from '@testing-library/react'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {Button} from './button'
import {
  Menu
  , MenuContent
  , MenuItem
  , MenuRadioGroup
  , MenuRadioItem
  , MenuSub
  , MenuSubContent
  , MenuSubTrigger
  , MenuTrigger
} from './menu'

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()}))
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('opens from its trigger, and tells which item was chosen', async() => {
  const onSelect = vi.fn()
  render(
    <MantineProvider env='test'>
      <Menu>
        <MenuTrigger><Button>Open</Button></MenuTrigger>
        <MenuContent>
          <MenuItem onSelect={onSelect}>Help</MenuItem>
          <MenuItem disabled onSelect={onSelect}>Version</MenuItem>
        </MenuContent>
      </Menu>
    </MantineProvider>
  )
  expect(screen.queryByRole('menuitem')).toBeNull()
  fireEvent.click(screen.getByRole('button', {name: 'Open'}))
  fireEvent.click(await screen.findByRole('menuitem', {name: 'Version'}))
  expect(onSelect).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('menuitem', {name: 'Help'}))
  expect(onSelect).toHaveBeenCalledOnce()
})

it('chooses one of a submenu', async() => {
  const onValueChange = vi.fn()
  render(
    <MantineProvider env='test'>
      <Menu open>
        <MenuTrigger><Button>Open</Button></MenuTrigger>
        <MenuContent>
          <MenuSub>
            <MenuSubTrigger>Theme</MenuSubTrigger>
            <MenuSubContent>
              <MenuRadioGroup value='light' onValueChange={onValueChange}>
                <MenuRadioItem value='light'>Light</MenuRadioItem>
                <MenuRadioItem value='dark'>Dark</MenuRadioItem>
              </MenuRadioGroup>
            </MenuSubContent>
          </MenuSub>
        </MenuContent>
      </Menu>
    </MantineProvider>
  )
  fireEvent.keyDown(await screen.findByRole('menuitem', {name: 'Theme'}), {key: 'ArrowRight'})
  expect((await screen.findByRole('menuitemradio', {name: 'Light'})).getAttribute('aria-checked')).toBe('true')
  fireEvent.click(screen.getByRole('menuitemradio', {name: 'Dark'}))
  expect(onValueChange).toHaveBeenCalledWith('dark')
})
