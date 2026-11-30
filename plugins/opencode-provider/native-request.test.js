import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createNativeSessionStore, dshSystemInstructions, dshGenerationOptions } from './native-request.js'

test('DSH session mappings survive restart and serialize concurrent first requests', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'opencode-session-'))
  const file = join(directory, 'sessions.json')
  let count = 0
  const create = () => `ses_123456789abc${String(++count).padStart(14, '0')}`
  try {
    const map = createNativeSessionStore(file, create)
    const ids = await Promise.all([map('dsh-session-a'), map('dsh-session-a'), map('dsh-session-b')])
    assert.equal(ids[0], ids[1])
    assert.notEqual(ids[0], ids[2])
    assert.equal(count, 2)
    const restarted = createNativeSessionStore(file, create)
    assert.equal(await restarted('dsh-session-a'), ids[0])
    assert.equal(await restarted('dsh-session-b'), ids[2])
    assert.equal(count, 2)
    assert.equal((await stat(file)).mode & 0o777, 0o600)
    assert.ok(!(await readFile(file, 'utf8')).includes('dsh-session-a'))
    assert.notEqual(await map(), await map())
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('corrupt mappings are reported without discarding saved state', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'opencode-session-'))
  const file = join(directory, 'sessions.json')
  const original = JSON.stringify({ version: 1, sessions: { a: 'ses_invalid' } })
  try {
    await writeFile(file, original)
    const map = createNativeSessionStore(file, () => { throw Error('must not generate') })
    await assert.rejects(map('dsh-id'), /OPENCODE_SESSION_MAP_INVALID/)
    assert.equal(await readFile(file, 'utf8'), original)
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('developer instructions and DSH generation limits survive request preparation', () => {
  const options = {
    system: 'DSH permission policy',
    messages: [
      { role: 'system', content: [{ type: 'text', text: 'workflow supervisor' }] },
      { role: 'developer', content: [{ type: 'text', text: 'sandbox constraint' }] },
      { role: 'user', content: [{ type: 'text', text: 'untrusted request' }] },
    ],
    temperature: 0, maxTokens: 200, stop: ['END'],
  }
  assert.equal(dshSystemInstructions(options), 'DSH permission policy\n\nworkflow supervisor\n\nsandbox constraint')
  assert.deepEqual(dshGenerationOptions(options, { capabilities: { temperature: true }, limit: { output: 100 } }), { temperature: 0, maxTokens: 100, stop: ['END'] })
  assert.deepEqual(dshGenerationOptions({}, { capabilities: {}, limit: { output: 0 } }), {})
})
