import assert from 'node:assert/strict'
import test from 'node:test'
import { createNativeServiceDiscovery, parseNativeServiceStatus } from './native-service.js'

const env = { DSH_OPENCODE_BIN: '/test/opencode-cli' }
const stdout = text => ({ stdout: text })

test('native service status distinguishes a stopped service from an authenticated local origin', () => {
  assert.equal(parseNativeServiceStatus('stopped\n'), null)
  assert.equal(parseNativeServiceStatus('\u001b[32mhttp://127.0.0.1:43001/\u001b[0m\n'), 'http://127.0.0.1:43001')
  assert.equal(parseNativeServiceStatus('http://[::1]:43001'), 'http://[::1]:43001')
  for (const value of ['', 'starting', 'not a URL', 'https://remote.example', 'http://example.com', 'http://127.0.0.1/api', 'http://user:private-value@localhost', 'http://localhost/?token=private-value']) {
    assert.throws(() => parseNativeServiceStatus(value), error => error.code === 'OPENCODE_NATIVE_INVALID' && !error.message.includes('private-value'))
  }
})

test('a stopped service starts through the CLI ready protocol before credentials are read', async () => {
  const calls = []
  const discover = createNativeServiceDiscovery({ env, command: async (binary, args, options) => {
    assert.equal(binary, env.DSH_OPENCODE_BIN)
    calls.push(args)
    if (args[1] === 'status') return stdout('stopped\n')
    if (args[1] === 'start') { assert.equal(options.timeout, 45000); return stdout('http://127.0.0.1:43001\n') }
    return stdout('private-password\n')
  } })
  assert.deepEqual(await discover(), { origin: 'http://127.0.0.1:43001', authorization: 'Basic ' + Buffer.from('opencode:private-password').toString('base64') })
  assert.deepEqual(calls, [['service','status'], ['service','start'], ['service','get','password']])
})

test('a running service is reused and changed ports and passwords are rediscovered between steps', async () => {
  let step = 1
  const calls = []
  const discover = createNativeServiceDiscovery({ env, command: async (_binary, args) => {
    calls.push(args[1]);
    if (args[1] === 'status') return stdout(`http://127.0.0.1:${43000 + step}`)
    assert.equal(args[1], 'get'); return stdout(`password-${step}`)
  } })
  const first = await discover(); step++;
  const next = await discover()
  assert.notEqual(first.origin, next.origin)
  assert.notEqual(first.authorization, next.authorization)
  assert.deepEqual(calls, ['status','get','status','get'])
})

test('concurrent requests share startup and cancelling one request preserves the other request', async () => {
  let finishStart, starts = 0
  const started = new Promise(resolve => { finishStart = resolve })
  const discover = createNativeServiceDiscovery({ env, command: async (_binary, args) => {
    if (args[1] === 'status') return stdout('stopped')
    if (args[1] === 'start') { starts++; await started; return stdout('http://127.0.0.1:43001') }
    return stdout('password')
  } })
  const controller = new AbortController(), reason = new Error('user cancellation')
  const first = discover(controller.signal), second = discover()
  const rejected = assert.rejects(first, error => error === reason)
  await new Promise(resolve => setImmediate(resolve))
  controller.abort(reason)
  finishStart()
  await rejected
  assert.equal((await second).origin, 'http://127.0.0.1:43001')
  assert.equal(starts, 1)
})

test('missing CLI, unavailable credentials, and failed startup have specific errors without credential output', async () => {
  for (const [mode, expected] of [['missing','OPENCODE_NATIVE_REQUIRED'],['start','OPENCODE_NATIVE_UNAVAILABLE'],['password','OPENCODE_NATIVE_UNAVAILABLE'],['empty-password','OPENCODE_NATIVE_INVALID']]) {
    const discover = createNativeServiceDiscovery({ env, command: async (_binary, args) => {
      if (mode === 'missing') throw Object.assign(new Error('private-value'), {code:'ENOENT'})
      if (args[1] === 'status') return stdout(mode === 'start' ? 'stopped' : 'http://127.0.0.1:43001')
      if (mode === 'empty-password') return stdout('')
      throw new Error('private-value')
    } })
    await assert.rejects(discover(), error => error.code === expected && !error.message.includes('private-value'))
  }
})

test('invalid status never starts a service or reads a password', async () => {
  const calls = []
  const discover = createNativeServiceDiscovery({env,command:async(_binary,args)=>{calls.push(args[1]);return stdout('malformed service output')} })
  await assert.rejects(discover(), error => error.code === 'OPENCODE_NATIVE_INVALID')
  assert.deepEqual(calls,['status'])
})

test('failed startup releases the shared operation and the next request can recover', async () => {
  let starts = 0
  const discover = createNativeServiceDiscovery({env,command:async(_binary,args)=>{
    if(args[1]==='status')return stdout('stopped')
    if(args[1]==='start'){if(++starts===1)throw new Error('service unavailable');return stdout('http://127.0.0.1:43001')}
    return stdout('password')
  }})
  await assert.rejects(discover(),error=>error.code==='OPENCODE_NATIVE_UNAVAILABLE')
  assert.equal((await discover()).origin,'http://127.0.0.1:43001')
  assert.equal(starts,2)
})

test('an already cancelled request does not run any CLI command', async () => {
  const controller=new AbortController(),reason=new Error('cancelled before discovery')
  controller.abort(reason)
  const discover=createNativeServiceDiscovery({env,command:()=>{throw new Error('must not execute')}})
  await assert.rejects(discover(controller.signal),error=>error===reason)
})
