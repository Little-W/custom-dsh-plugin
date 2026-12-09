import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeLegacyPluginRegistration } from './legacy-plugin-cleanup.js'

test('removes only the obsolete bundled plugin registration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-plugin-cleanup-'))
  try {
    const path = join(root, 'opencode.json')
    const input = { plugins: ['other-plugin', '/old/node_modules/@agent-studio/plugin-opencode-provider/google-auth/', '/other/google-auth'], provider: { example: {} } }
    await writeFile(path, JSON.stringify(input))
    assert.equal(await removeLegacyPluginRegistration(root), true)
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { ...input, plugins: ['other-plugin', '/other/google-auth'] })
    assert.equal(await removeLegacyPluginRegistration(root), false)
  } finally { await rm(root, { recursive: true, force: true }) }
})
