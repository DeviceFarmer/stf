import assert from 'node:assert/strict'
import {describe, it} from 'node:test'

import {Keychain} from '../keychain.mts'

const item = ['-a', 'active-profile', '-s', 'com.devicefarmer.stc.authorization']

describe('stc Keychain storage', () => {
  it('writes the profile through stdin without placing it in the argument list', async() => {
    const profile = JSON.stringify({token: 'fake stf token "\n 🔑'})
    const keychain = new Keychain(async(args, input) => {
      assert.deepEqual(args, ['-i'])
      assert.equal(input, `add-generic-password -U ${item.join(' ')} -w stc-v1:${Buffer.from(profile).toString('base64')}\n`)
      return {status: 0, stdout: '', hasErrorOutput: false}
    })

    await keychain.write(profile)
  })

  it('reads the exact profile after removing the newline printed by security', async() => {
    const profile = '{"token":"fake-stf-token"}'
    const keychain = new Keychain(async(args, input) => {
      assert.deepEqual(args, ['find-generic-password', ...item, '-w'])
      assert.equal(input, undefined)
      return {status: 0, stdout: 'stc-v1:' + Buffer.from(profile).toString('base64') + '\n', hasErrorOutput: false}
    })

    assert.equal(await keychain.read(), profile)
  })

  it('reports an invalid Keychain value without displaying it', async() => {
    const keychain = new Keychain(async() => ({status: 0, stdout: 'invalid secret\n', hasErrorOutput: false}))
    await assert.rejects(keychain.read(), {message: 'The stc login in Keychain is invalid. Run stc auth login again.'})
  })

  it('treats a missing item as signed out and allows repeated removal', async() => {
    const calls: string[][] = []
    const keychain = new Keychain(async(args) => {
      calls.push(args)
      return {status: 44, stdout: '', hasErrorOutput: true}
    })

    assert.equal(await keychain.read(), null)
    await keychain.remove()
    await keychain.remove()
    assert.deepEqual(calls, [
      ['find-generic-password', ...item, '-w'],
      ['delete-generic-password', ...item],
      ['delete-generic-password', ...item]
    ])
  })

  it('reports command errors without including subprocess output', async() => {
    const keychain = new Keychain(async() => ({status: 1, stdout: 'secret output', hasErrorOutput: true}))
    await assert.rejects(keychain.read(), {message: 'Could not read the stc login from Keychain. Check that Keychain is unlocked.'})
    await assert.rejects(keychain.write('fake token'), {message: 'Could not save the stc login in Keychain. Check that Keychain is unlocked.'})
    await assert.rejects(keychain.remove(), {message: 'Could not remove the stc login from Keychain. Check that Keychain is unlocked.'})
  })

  it('surfaces errors from the interactive command even if the process succeeds', async() => {
    const keychain = new Keychain(async() => ({status: 0, stdout: '', hasErrorOutput: true}))
    await assert.rejects(keychain.write('fake token'), /Could not save the stc login in Keychain/)
  })

  it('rejects writes too large for the interactive command reader before invoking it', async() => {
    const keychain = new Keychain(async() => assert.fail('the command was invoked'))
    await assert.rejects(keychain.write('a'.repeat(4000)), /The stc login is too large to save in Keychain/)
  })
})
