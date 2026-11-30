import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { patchRows } from './patch-row-model.js'

const patch = '*** Begin Patch\n*** Update File: src/a.js\n@@\n-old\n+new\n*** Add File: src/b.js\n+one\n+two\n*** Delete File: src/c.js\n*** End Patch'
function block(input = patch, extra = {}) {
  const fields = { input }
  const args = Object.freeze({ text: key => fields[key], has: key => key in fields,
    complete: key => key in fields, stringLength: key => fields[key]?.length })
  return { kind: 'tool-result', callId: 'p1', args, call: { name: 'apply_patch', argsRaw: JSON.stringify(fields) },
    content: [{ type: 'text', text: 'Success.' }], isError: false,
    meta: { diffs: [{ path: '/work/src/a.js', oldText: 'old\n', newText: 'new\n' },
      { path: '/work/src/c.js', oldText: 'deleted\n', newText: '' }] }, ...extra }
}

test('multi-file patch projects native paths and applied diffs without changing the source', () => {
  const original = block()
  const rows = patchRows(original, '/work')
  assert.deepEqual(rows.map(row => row.block.args.text('file_path')), ['src/a.js', 'src/b.js', 'src/c.js'])
  assert.ok(rows.every(row => row.toolName === 'edit'))
  assert.deepEqual(rows.map(row => row.block.meta.diffs.length), [1, 1, 1])
  assert.deepEqual(rows[1].block.meta.diffs[0], { path: 'src/b.js', oldText: null, newText: 'one\ntwo\n' })
  assert.equal(rows[0].block.meta.path, '/work/src/a.js')
  assert.equal(rows[0].block.call, original.call)
  assert.equal(rows[0].block.args.text('input'), patch)
  assert.equal(original.args.text('file_path'), undefined)
  assert.equal(original.meta.diffs.length, 2)
  const windows = patchRows(block(patch.replaceAll('\n', '\r\n')), '/work')
  assert.deepEqual(windows[1].block.meta.diffs, rows[1].block.meta.diffs)
})

test('rejected and stopped calls retain a single full native diagnostic', () => {
  for (const extra of [{ isError: true }, { meta: { stopped: true, diffs: [] } }]) {
    const original = block(patch, extra)
    const rows = patchRows(original, '/work')
    assert.equal(rows.length, 1)
    assert.equal(rows[0].block.isError, original.isError)
    assert.equal(rows[0].block.meta.stopped, original.meta.stopped)
    assert.equal(rows[0].block.content, original.content)
    assert.equal(rows[0].block.meta.diffs.length, extra.isError ? 1 : 0)
  }
  const failedAdd = block('*** Begin Patch\n*** Add File: no.js\n+not saved\n*** End Patch', { isError: true, meta: {} })
  assert.deepEqual(patchRows(failedAdd, '/work')[0].block.meta.diffs, [])
})

test('streamed headers expose paths only when complete, without fabricated applied counts', () => {
  const original = block('*** Begin Patch\n*** Update File: src/a.js\n@@\n-old\n+new\n*** Add File: par', { phase: 'preparing' })
  delete original.kind
  delete original.meta
  const rows = patchRows(original, '/work')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].block.args.complete('file_path'), true)
  assert.equal(rows[0].block.args.has('file_path'), true)
  assert.equal(rows[0].block.args.text('file_path'), 'src/a.js')
  assert.equal(rows[0].block.meta, undefined)
})

test('renamed, repeated and Windows paths resolve to the recorded file', () => {
  const input = '*** Begin Patch\n*** Update File: src/a.js\n*** Move to: src/b.js\n@@\n-x\n+y\n*** Update File: src/b.js\n@@\n-y\n+z\n*** End Patch'
  const rows = patchRows(block(input, { meta: { diffs: [{ path: 'C:\\work\\src\\b.js', oldText: 'x', newText: 'z' }] } }), 'C:\\work')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].block.args.text('file_path'), 'src/b.js')
  assert.equal(rows[0].block.meta.path, 'C:\\work\\src\\b.js')
  assert.equal(rows[0].block.meta.diffs.length, 1)
})

test('windowless historical results use recorded diffs; malformed input safely falls back', () => {
  const rows = patchRows(block('', { call: null }), '/work')
  assert.equal(rows.length, 2)
  assert.equal(rows[0].block.args.text('file_path'), '/work/src/a.js')
  const empty = block('', { call: null, meta: {} })
  assert.equal(patchRows(empty)[0].block, empty)
  assert.equal(patchRows(empty)[0].toolName, 'apply_patch')
})

test('PTC child patches render their own diff while the original call tree stays intact', () => {
  const original = block(patch, { parentCallId: 'run-code' })
  const row = patchRows(original, '/work')[0]
  assert.equal(row.block.parentCallId, undefined)
  assert.equal(row.block.callId, original.callId)
  assert.equal(original.parentCallId, 'run-code')
  assert.equal(row.block.meta.diffs.length, 1)
})

test('shipped client mounts after native registration, preserves inject/locale and disposes', () => {
  let client
  const React = { createElement: (component, props, ...children) => ({ component, props, children }),
    Fragment: 'fragment', useMemo: fn => fn() }
  runInNewContext(readFileSync(new URL('./client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load: registration => { client = registration.factory(() => React) } } },
  })
  const entries = []
  let listener, unmounted = false, cleanup
  const inject = () => ({ resolveFilePath: path => path })
  const slots = { entries: () => entries, subscribe: (_name, fn) => { listener = fn; return () => { listener = undefined } },
    inject: (_name, fn) => fn(), register: (options, component) => {
      entries.push({ options, component }); return () => { unmounted = true }
    } }
  client.apply({ slots, effect: fn => { cleanup = fn() } })
  assert.equal(entries.length, 0)
  entries.push({ options: { key: 'apply_patch', priority: 0 }, component: () => {}, locale: 'conversation', inject })
  listener()
  assert.equal(entries.length, 2)
  assert.equal(entries[1].options.inject, inject)
  assert.equal(entries[1].options.locale, 'conversation')
  const tree = entries[1].component({ block: block(), cwd: '/work', openFile() {} })
  assert.equal(tree.children[0].length, 3)
  assert.equal(tree.children[0][0].component, entries[0].component)
  cleanup()
  assert.equal(listener, undefined)
  assert.equal(unmounted, true)
})
