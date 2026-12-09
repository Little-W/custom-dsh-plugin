import { readFile, writeFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

export async function removeLegacyPluginRegistration(root) {
  const file = join(root, 'opencode.json')
  let config
  try { config = JSON.parse(await readFile(file, 'utf8')) } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
  if (!Array.isArray(config.plugins)) return false
  const plugins = config.plugins.filter(item => typeof item !== 'string' || !/(?:^|\/)(?:plugin-)?opencode-provider\/google-auth\/?$/.test(item))
  if (plugins.length === config.plugins.length) return false
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, JSON.stringify({ ...config, plugins }, null, 2), { mode: 0o600 })
    await rename(temporary, file)
  } finally { await rm(temporary, { force: true }) }
  return true
}
