import { createElement, Fragment, useMemo } from 'react'
import { patchRows } from './patch-row-model.js'

export const inject = ['slots']

/** Reuse DSH's own edit row, including its typography, diff totals and file menu. */
export function registerPatchRows(slots) {
  const native = slots.entries('tool.call.toolview')
    .filter(entry => entry.options.key === 'apply_patch' && !entry.component?.codexPatchRow)
    .sort((a, b) => (a.options.priority ?? 0) - (b.options.priority ?? 0))[0]
  if (!native) return undefined
  function PatchRows(props) {
    const rows = useMemo(() => patchRows(props.block, props.cwd), [props.block, props.cwd])
    return createElement(Fragment, null, rows.map(row => createElement(native.component, {
      ...props, key: row.key, toolName: row.toolName, block: row.block,
    })))
  }
  PatchRows.codexPatchRow = true
  return slots.register({ name: 'tool.call.toolview', key: 'apply_patch',
    priority: (native.options.priority ?? 0) - 10, locale: native.locale ?? 'conversation',
    ...(native.inject ? { inject: native.inject } : {}),
  }, PatchRows)
}

export function apply(ctx) {
  ctx.effect(() => ctx.slots.inject('tool.call.toolview', () => {
    // The slot declaration can precede the native atomic row registration.
    let dispose
    const mount = () => { if (!dispose) dispose = registerPatchRows(ctx.slots) }
    const stop = ctx.slots.subscribe('tool.call.toolview', mount)
    mount()
    return () => { stop(); dispose?.() }
  }), 'codex: native patch file rows')
}
