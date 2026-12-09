import { createElement, useEffect, useState } from 'react'

export const MODE_NAMESPACE = 'codexPromptMode'
export const MODE_LABELS = { strict: '严谨模式', natural: '自然模式', docs: '文档模式' }
export const MODE_DESCRIPTIONS = {
  strict: '适合编程和开发任务，使用偏向 Codex 助手的提示词。',
  natural: '适合日常对话，使用自然、准确的表达。',
  docs: '适合编写和修改文档，支持参考模板、资料核查与交付检查。',
}

const CSS = `.codex-mode{position:relative;display:inline-flex;align-items:center}.codex-mode_trigger{border-radius:var(--dsw-radius-sm);min-width:0;max-width:180px;height:28px;color:var(--dsw-alias-label-secondary);cursor:pointer;background:0 0;border:none;outline:none;align-items:center;gap:4px;padding:0 6px 0 8px;font-size:13px;font-weight:500;line-height:20px;display:inline-flex}.codex-mode_trigger:disabled{color:var(--dsw-alias-label-dimmed);cursor:default}@media (hover:hover){.codex-mode_trigger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}.codex-mode_trigger:focus-visible{box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary))}.codex-mode_chevron{color:var(--dsw-alias-label-caption);flex:none;font-size:11px;line-height:1}.codex-mode_list{position:absolute;bottom:calc(100% + 8px);left:0;z-index:40;width:240px;max-width:calc(100vw - 24px);box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);box-shadow:0 8px 24px #0003;padding:4px}.codex-mode_option{width:100%;min-height:32px;border:none;border-radius:var(--dsw-radius-sm);background:0 0;color:inherit;cursor:pointer;text-align:left;font:inherit;font-size:13px;line-height:18px;padding:6px 8px;display:flex;flex-direction:column;gap:2px}.codex-mode_option:hover,.codex-mode_option[data-selected=true]{background:var(--dsw-alias-interactive-bg-hover)}.codex-mode_option:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}.codex-mode_optionDesc{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:15px}`

export function installModeStyles(doc = document) {
  const id = '@agent-studio/plugin-dsh-codex/prompt-mode.css'
  if (doc.querySelector(`style[data-plugin-css="${id}"]`)) return () => {}
  const style = doc.createElement('style')
  style.dataset.plugin = '@agent-studio/plugin-dsh-codex'
  style.dataset.pluginCss = id
  style.textContent = CSS
  doc.head.appendChild(style)
  return () => style.remove()
}

export function PromptModeSelect({ sessionId, locked, useProjection, t, select }) {
  const snapshot = useProjection('codexPromptMode')
  const [open, setOpen] = useState(false)
  const mode = snapshot?.mode ?? 'natural'
  const pending = snapshot?.pending ?? false
  useEffect(() => {
    if (locked || pending) setOpen(false)
  }, [locked, pending])
  useEffect(() => {
    if (!open) return undefined
    const close = event => {
      if (!event.target?.closest?.('.codex-mode')) setOpen(false)
    }
    const keydown = event => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('keydown', keydown, true)
    return () => {
      document.removeEventListener('pointerdown', close, true)
      document.removeEventListener('keydown', keydown, true)
    }
  }, [open])
  const choose = next => {
    setOpen(false)
    if (next !== mode && !pending) void select(sessionId, next)
  }
  return createElement('div', { className: 'codex-mode' },
    createElement('button', {
      type: 'button', className: 'codex-mode_trigger', disabled: locked || pending,
      'aria-label': t('label', { name: t(`modes.${mode}`) }), 'aria-haspopup': 'listbox', 'aria-expanded': open,
      title: t(`descriptions.${mode}`), onClick: () => setOpen(value => !value),
    },
      createElement('span', null, t(`modes.${mode}`)),
      createElement('span', { className: 'codex-mode_chevron', 'aria-hidden': 'true' }, open ? '▴' : '▾')),
    open ? createElement('div', { className: 'codex-mode_list', role: 'listbox', 'aria-label': t('label', { name: '' }) },
      ['strict', 'natural', 'docs'].map(value => createElement('button', {
        key: value, type: 'button', className: 'codex-mode_option', role: 'option',
        'aria-selected': value === mode, 'data-selected': value === mode ? 'true' : 'false',
        onClick: () => choose(value),
      },
        createElement('span', null, t(`modes.${value}`)),
        createElement('span', { className: 'codex-mode_optionDesc' }, t(`descriptions.${value}`))))) : null)
}

export function installPromptMode(ctx) {
  if (!ctx.locale || !ctx.remote?.commands || !ctx.slots) return
  const dictionaries = {
    zh: {
      label: '提示词模式：{name}',
      'modes.strict': '严谨',
      'modes.natural': '自然',
      'modes.docs': '文档',
      'descriptions.strict': MODE_DESCRIPTIONS.strict,
      'descriptions.natural': MODE_DESCRIPTIONS.natural,
      'descriptions.docs': MODE_DESCRIPTIONS.docs,
    },
    en: {
      label: 'Prompt mode: {name}',
      'modes.strict': 'Strict',
      'modes.natural': 'Natural',
      'modes.docs': 'Documents',
      'descriptions.strict': 'For coding and development, using Codex-style prompts.',
      'descriptions.natural': 'For conversation with natural, precise wording.',
      'descriptions.docs': 'For document writing, templates, source checks, and delivery review.',
    },
  }
  ctx.effect(() => ctx.locale.register(MODE_NAMESPACE, dictionaries), 'codex: prompt mode dictionaries')
  if (typeof document !== 'undefined') ctx.effect(() => installModeStyles(), 'codex: prompt mode styles')
  ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
    name: 'conversation.input.left', id: 'studio-codex-prompt-mode', order: -20, locale: MODE_NAMESPACE,
    inject: sessionId => ({
      select: (target, mode) => ctx.remote.commands.execute(target, `/prompt-mode ${mode}`, []),
    }),
  }, PromptModeSelect))
}
