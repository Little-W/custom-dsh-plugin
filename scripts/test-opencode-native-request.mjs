#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const config = process.env.DSH_DESKTOP_CONFIG || resolve(process.env.HOME, '.config/dsh-desktop')
const log = readFileSync(resolve(config, 'logs/harness.log'), 'utf8')
const last = pattern => [...log.matchAll(pattern)].at(-1)?.[1]?.trim()
const executable = process.env.DSH_DESKTOP_EXECUTABLE || last(/^.*execPath=(.+)$/gm)
const dshEntryPath = last(/^.*loading=(.+\/bin\.js)$/gm)
if (!executable || !dshEntryPath) throw new Error('Start DSH Desktop once to discover its runtime.')
const plugin = resolve(root, 'plugins/opencode-provider')
const child = spawnSync(executable, [resolve(plugin, 'native-request.integration.mjs'), JSON.stringify({
  dshEntryPath, pluginEntry: resolve(plugin, 'index.js'),
})], {
  encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 90000, maxBuffer: 1024 * 1024,
})
if (child.stdout) process.stdout.write(child.stdout)
if (child.stderr) process.stderr.write(child.stderr)
if (child.error) throw child.error
process.exitCode = child.status ?? 1
