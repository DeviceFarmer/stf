import {getSocket} from './socket'

export function logout(): void {
  for (const part of document.cookie.split(';')) {
    const name = part.split('=')[0]!.trim()
    if (name) {
      document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`
    }
  }
  window.location.href = '/'
  setTimeout(() => getSocket().disconnect(), 100)
}
