import { createElement, Fragment, useMemo } from 'react'
import { patchRows } from './patch-row-model.js'
import { installLinkPreviews } from './link-preview-client.js'
import { commandRowBlock } from './command-row-model.js'
import { installAutoHistory } from './auto-history.js'
import { installPromptMode } from './prompt-mode-client.js'

export const inject = ['slots', 'locale', 'remote', 'remote.commands']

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

export function registerCommandRows(slots) {
  const native = slots.entries('tool.call.toolview')
    .filter(entry => entry.options.key === 'bash' && !entry.component?.codexCommandRow)
    .sort((a, b) => (a.options.priority ?? 0) - (b.options.priority ?? 0))[0]
  if (!native) return undefined
  function CommandRow(props) {
    const block = useMemo(() => commandRowBlock(props.block), [props.block])
    return createElement(native.component, { ...props, block })
  }
  CommandRow.codexCommandRow = true
  return slots.register({ name:'tool.call.toolview', key:'bash', priority:(native.options.priority ?? 0) - 10,
    locale:native.locale ?? 'conversation', ...(native.inject ? { inject:native.inject } : {}) }, CommandRow)
}

export function apply(ctx) {
  installPromptMode(ctx)
  if (typeof document !== 'undefined') ctx.effect(() => installLinkPreviews(), 'codex: web link previews')
  if (typeof document !== 'undefined') ctx.effect(() => installAutoHistory(), 'codex: automatic history loading')
  ctx.effect(() => ctx.slots.inject('tool.call.toolview', () => {
    // The slot declaration can precede the native atomic row registration.
    let dispose, disposeCommand, mounting = false
    const mount = () => {
      if (mounting) return
      mounting = true
      try {
        if (!dispose) dispose = registerPatchRows(ctx.slots)
        if (!disposeCommand) disposeCommand = registerCommandRows(ctx.slots)
      } finally { mounting = false }
    }
    const stop = ctx.slots.subscribe('tool.call.toolview', mount)
    mount()
    return () => { stop(); dispose?.(); disposeCommand?.() }
  }), 'codex: native patch file rows')
}
