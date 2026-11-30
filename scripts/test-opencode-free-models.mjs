#!/usr/bin/env node
/** Probe the installed adapter, not a separate client that merely lists models. */
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const config = process.env.DSH_DESKTOP_CONFIG || resolve(process.env.HOME, '.config/dsh-desktop')
const log = readFileSync(resolve(config, 'logs/harness.log'), 'utf8')
const latest = pattern => [...log.matchAll(pattern)].at(-1)?.[1]?.trim()
const executable = process.env.DSH_DESKTOP_EXECUTABLE || latest(/^.*execPath=(.+)$/gm)
const dshEntryPath = latest(/^.*loading=(.+\/bin\.js)$/gm)
const dshHome = process.env.DSH_HOME || latest(/^.*DSH_HOME=(.+)$/gm)
if (!executable || !dshEntryPath || !dshHome) throw new Error('Start DSH Desktop once to discover the runtime.')
const model = process.argv.find(value => value.startsWith('--model='))?.slice('--model='.length)
const savedSession = process.argv.find(value => value.startsWith('--session='))?.slice('--session='.length)
const pluginEntry = process.argv.includes('--source') ? resolve(root, 'plugins/opencode-provider/index.js')
  : resolve(dshHome, 'profiles/web/node_modules/@agent-studio/plugin-opencode-provider/index.js')
const child = spawnSync(executable, [resolve(root, 'plugins/opencode-provider/free-model-probe.mjs'),
  JSON.stringify({ dshEntryPath, dshHome, pluginEntry, model, savedSession, withDshTools: process.argv.includes('--with-dsh-tools'), exerciseTools: process.argv.includes('--exercise-tools') })], {
  encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: process.argv.includes('--exercise-tools') ? 240000 : 90000, maxBuffer: 2 * 1024 * 1024,
})
if (child.stdout) process.stdout.write(child.stdout)
if (child.stderr) process.stderr.write(child.stderr)
if (child.error) throw child.error
process.exitCode = child.status ?? 1
