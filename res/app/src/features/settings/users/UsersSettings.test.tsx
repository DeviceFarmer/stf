import {MantineProvider} from '@mantine/core'
import {cleanup, render, screen} from '@testing-library/react'
import {afterEach, expect, it, vi} from 'vitest'
import UsersSettings from './UsersSettings'

vi.mock('@/core/users-api', () => ({
  usersApi: {
    getUsers: vi.fn(() => Promise.resolve({
      users: [{email: 'alice@example.com', name: 'Alice', privilege: 'user'}]
    }))
  }
  , userSettingsEvents: ['user.settings.users.created', 'user.settings.users.deleted', 'user.settings.users.updated']
  , userViewEvents: ['user.view.users.updated']
}))
vi.mock('@/core/socket', () => ({onSocket: vi.fn(() => () => {})}))

afterEach(cleanup)

it('links the email to mailto and leaves the name as plain text', async() => {
  vi.stubGlobal('ResizeObserver', class {
    observe = vi.fn()
    unobserve = vi.fn()
    disconnect = vi.fn()
  })
  render(<MantineProvider env='test'><UsersSettings /></MantineProvider>)

  const email = await screen.findByRole('link', {name: 'alice@example.com'})
  expect(email.getAttribute('href')).toBe('mailto:alice@example.com')
  expect(screen.getByText('Alice').closest('a')).toBeNull()
})
