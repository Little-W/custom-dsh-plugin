const HISTORY_EDGE = 80
const HISTORY_COOLDOWN_MS = 1000
const HISTORY_INTENT_MS = 1800
const HISTORY_KEYS = new Set(['ArrowUp', 'PageUp', 'Home'])

function historyButton(scroller) {
  const flow = scroller.querySelector('[data-chat-flow]')
  if (!flow) return undefined
  const list = flow.parentElement
  if (!list || (list.closest('[data-conversation-scroll]') ?? list) !== scroller) return undefined
  for (const child of flow.children) {
    const beforeFlow = child.nextElementSibling?.matches('[data-slot="conversation.chat.flow"]')
    const olderClass = [...child.classList].some(name => name.endsWith('_older'))
    if (!beforeFlow && !olderClass) continue
    const button = child.querySelector(':scope > button')
    if (button) return button
  }
}

function nearestChatScroller(target) {
  if (!target || typeof target.closest !== 'function') return undefined
  const conversation = target.closest('[data-conversation-scroll]')
  if (conversation) return conversation
  const flow = target.closest('[data-chat-flow]')
  if (flow) return flow.parentElement ?? undefined
  const nested = target.querySelector?.('[data-chat-flow]')
  return nested?.parentElement === target ? target : undefined
}

export function installAutoHistory(doc = document) {
  const view = doc.defaultView
  const states = new WeakMap()
  const frames = new Set()
  let disposed = false
  const stateFor = scroller => {
    let state = states.get(scroller)
    if (!state) { state = { intentUntil:0, lastTop:scroller.scrollTop, lastAttempt:-Infinity, frame:0, touchY:undefined, wheelTarget:undefined }; states.set(scroller,state) }
    return state
  }
  const check = scroller => {
    const state = stateFor(scroller)
    if (state.frame) return
    const frame = view.requestAnimationFrame(() => {
      frames.delete(frame); state.frame = 0
      if (disposed || !scroller.isConnected || view.performance.now() > state.intentUntil) return
      const button = historyButton(scroller)
      if (!button || button.disabled || !button.isConnected || !button.getClientRects().length) return
      const bounds = scroller.getBoundingClientRect(), target = button.getBoundingClientRect()
      if (target.top > bounds.top + HISTORY_EDGE || target.bottom < bounds.top - 8) return
      let current = state.wheelTarget
      while (current && current !== scroller) {
        if (current.scrollHeight > current.clientHeight + 1 && /^(auto|scroll)$/.test(view.getComputedStyle(current).overflowY) && current.scrollTop > 0) return
        current = current.parentElement
      }
      const now = view.performance.now()
      if (now - state.lastAttempt < HISTORY_COOLDOWN_MS) return
      state.lastAttempt = now
      state.intentUntil = 0
      button.click()
    })
    state.frame = frame; frames.add(frame)
  }
  const mark = scroller => { const state=stateFor(scroller); state.intentUntil=view.performance.now()+HISTORY_INTENT_MS; return state }
  const scroll = event => {
    const scroller = event.target
    if (!(scroller instanceof view.Element)) return
    const state = states.get(scroller)
    if (!state) return
    const previous = state.lastTop
    state.lastTop = scroller.scrollTop
    if (state.lastTop <= previous && view.performance.now() <= state.intentUntil) check(scroller)
  }
  const wheel = event => {
    if (event.deltaY >= 0) return
    const scroller = nearestChatScroller(event.target)
    if (!scroller) return
    const state = mark(scroller)
    state.wheelTarget = event.target
    check(scroller)
  }
  const keydown = event => {
    if (!HISTORY_KEYS.has(event.key) || event.altKey || event.ctrlKey || event.metaKey || event.target?.closest?.('input,textarea,[contenteditable="true"]')) return
    const scroller=nearestChatScroller(event.target)
    if (scroller) { mark(scroller).wheelTarget = undefined; check(scroller) }
  }
  const pointerdown = event => { const scroller=nearestChatScroller(event.target); if (scroller) mark(scroller).wheelTarget=undefined }
  const touchstart = event => { const scroller=nearestChatScroller(event.target); if (scroller) stateFor(scroller).touchY=event.touches[0]?.clientY }
  const touchmove = event => {
    const scroller=nearestChatScroller(event.target)
    if (!scroller) return
    const state=stateFor(scroller), y=event.touches[0]?.clientY
    if (y !== undefined && state.touchY !== undefined && y > state.touchY) { mark(scroller).wheelTarget=event.target; check(scroller) }
    state.touchY=y
  }
  doc.addEventListener('scroll', scroll, true)
  doc.addEventListener('wheel', wheel, { capture:true, passive:true })
  doc.addEventListener('keydown', keydown, true)
  doc.addEventListener('pointerdown', pointerdown, { capture:true, passive:true })
  doc.addEventListener('touchstart', touchstart, { capture:true, passive:true })
  doc.addEventListener('touchmove', touchmove, { capture:true, passive:true })
  return () => {
    disposed=true
    for (const frame of frames) view.cancelAnimationFrame(frame)
    frames.clear()
    doc.removeEventListener('scroll', scroll, true); doc.removeEventListener('wheel', wheel, true)
    doc.removeEventListener('keydown', keydown, true); doc.removeEventListener('pointerdown', pointerdown, true)
    doc.removeEventListener('touchstart', touchstart, true); doc.removeEventListener('touchmove', touchmove, true)
  }
}
