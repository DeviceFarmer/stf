import type {GroupPlugin} from '../../../../types/device-plugins.js'

type Session = () => AbortSignal

const followed = new WeakMap<GroupPlugin, Session>()

// Tells an action that belongs to one session when to stop. The returned function gives the
// signal of the current session: take it when the request arrives, before anything is awaited.
// It aborts as soon as a release begins, so also while the device is being cleaned up, and
// requests that arrive from then until the next owner get one that is aborted already.
export function followSession(group: GroupPlugin): Session {
  // All plugins share one pair of listeners
  const known = followed.get(group)
  if (known) {
    return known
  }

  let controller = new AbortController()
  const session = () => controller.signal

  group.on('leaving', function() {
    controller.abort(new Error('The device was released'))
  })
  group.on('join', function() {
    // Nothing of an earlier session may go on, even if its release was not announced
    controller.abort(new Error('The device was released'))
    controller = new AbortController()
  })
  followed.set(group, session)
  return session
}
