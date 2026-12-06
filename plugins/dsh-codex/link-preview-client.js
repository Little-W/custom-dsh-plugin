const LINK_PREVIEW_CSS = `.codex-link-preview{position:fixed;z-index:2147482000;width:min(390px,calc(100vw - 24px));border:1px solid var(--dsw-alias-border-l2,#d7dce5);border-radius:12px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1c2530);box-shadow:0 12px 32px #0003;overflow:hidden;font:13px/1.45 system-ui,sans-serif}.codex-link-preview[hidden]{display:none}.codex-link-preview__head{display:flex;align-items:center;gap:8px;padding:12px 14px;color:var(--dsw-alias-label-secondary,#697686)}.codex-link-preview__host{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}.codex-link-preview__open{color:var(--dsw-alias-link,#3978e8);text-decoration:none}.codex-link-preview__image{width:100%;max-height:180px;object-fit:cover;display:block;background:#fff}.codex-link-preview__body{padding:13px 14px 15px}.codex-link-preview__title{font-weight:650;font-size:14px;overflow-wrap:anywhere}.codex-link-preview__description{margin-top:6px;color:var(--dsw-alias-label-secondary,#697686);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}.codex-link-preview__loading{color:var(--dsw-alias-label-tertiary,#84909c)}`

export function installLinkPreviews(doc = document) {
  const style = doc.createElement('style')
  style.textContent = LINK_PREVIEW_CSS
  doc.head.appendChild(style)
  const card = doc.createElement('div')
  card.className = 'codex-link-preview'
  card.hidden = true
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-label', '网页链接预览')
  doc.body.appendChild(card)
  let anchor, showTimer, hideTimer, activeController, imageObjectUrl, sequence = 0
  const cache = new Map()
  const clearImage = () => { if (imageObjectUrl) URL.revokeObjectURL(imageObjectUrl); imageObjectUrl = undefined }
  const close = () => { clearTimeout(showTimer); clearTimeout(hideTimer); activeController?.abort(); activeController = undefined; clearImage(); anchor = undefined; card.hidden = true; card.replaceChildren(); sequence++ }
  const hideSoon = () => { clearTimeout(hideTimer); hideTimer = setTimeout(close, 180) }
  const position = () => {
    if (!anchor?.isConnected || card.hidden) return
    const rect = anchor.getBoundingClientRect(), width = card.offsetWidth, height = card.offsetHeight
    const left = Math.max(12, Math.min(rect.left, doc.defaultView.innerWidth - width - 12))
    const below = rect.bottom + 8
    const top = below + height <= doc.defaultView.innerHeight - 12 ? below : Math.max(12, rect.top - height - 8)
    card.style.left = `${left}px`; card.style.top = `${top}px`
  }
  const node = (name, className, text) => { const element = doc.createElement(name); element.className = className; if (text) element.textContent = text; return element }
  const render = (url, data, loading = false) => {
    clearImage(); card.replaceChildren()
    const head = node('div', 'codex-link-preview__head')
    head.append(node('span', 'codex-link-preview__host', new URL(url).hostname))
    const open = node('a', 'codex-link-preview__open', '打开 ↗'); open.href = url; open.target = '_blank'; open.rel = 'noopener noreferrer'; head.append(open)
    card.append(head)
    const body = node('div', 'codex-link-preview__body')
    body.append(node('div', loading ? 'codex-link-preview__loading' : 'codex-link-preview__title', loading ? '正在加载预览…' : data?.title || anchor?.textContent?.trim() || new URL(url).hostname))
    if (data?.description) body.append(node('div', 'codex-link-preview__description', data.description))
    card.append(body); position()
    return head
  }
  const request = (url, image, signal) => fetch(new URL('/api/studio-codex-link-preview', doc.baseURI), { method:'POST', headers:{ 'content-type':'application/json' }, body:JSON.stringify({ url, ...(image ? { image:true } : {}) }), credentials:'same-origin', signal })
  const show = async link => {
    const serial = ++sequence
    activeController?.abort(); activeController = new AbortController()
    anchor = link; card.hidden = false
    const url = link.href
    let data = cache.get(url)
    render(url, data, !data)
    try {
      if (!data) {
        const response = await request(url, false, activeController.signal)
        if (!response.ok) throw new Error('Preview unavailable')
        data = await response.json()
        if (cache.size >= 100) cache.delete(cache.keys().next().value)
        cache.set(url, data)
      }
      if (serial !== sequence || !anchor?.isConnected) return
      const head = render(url, data)
      if (data.imageUrl) {
        try {
          const response = await request(data.imageUrl, true, activeController.signal)
          if (!response.ok) return
          const blob = await response.blob()
          if (serial !== sequence || !anchor?.isConnected) return
          imageObjectUrl = URL.createObjectURL(blob)
          const image = node('img', 'codex-link-preview__image'); image.alt = ''; image.src = imageObjectUrl
          image.addEventListener('load', position, { once:true }); head.after(image); position()
        } catch (error) { if (error?.name === 'AbortError') return }
      }
    } catch (error) { if (serial === sequence && error?.name !== 'AbortError') render(url, {}) }
  }
  const candidate = target => {
    const link = target instanceof doc.defaultView.Element ? target.closest('a[href]') : undefined
    if (!link || !link.closest('[data-text-interaction-source]')) return
    try { const url = new URL(link.href); if (['http:','https:'].includes(url.protocol) && !url.username && !url.password) return link } catch { return undefined }
  }
  const enter = event => {
    if (card.contains(event.target)) { clearTimeout(hideTimer); return }
    const link = candidate(event.target)
    if (!link) return
    clearTimeout(hideTimer)
    if (anchor === link && !card.hidden) return
    clearTimeout(showTimer); showTimer = setTimeout(() => { void show(link) }, 250)
  }
  const leave = event => {
    if (card.contains(event.target) || candidate(event.target)) {
      if (event.relatedTarget && (card.contains(event.relatedTarget) || anchor?.contains(event.relatedTarget))) return
      clearTimeout(showTimer); hideSoon()
    }
  }
  const keydown = event => { if (event.key === 'Escape') close() }
  doc.addEventListener('pointerover', enter, true); doc.addEventListener('pointerout', leave, true)
  doc.addEventListener('focusin', enter, true); doc.addEventListener('focusout', leave, true); doc.addEventListener('keydown', keydown, true)
  doc.defaultView.addEventListener('scroll', position, true); doc.defaultView.addEventListener('resize', position)
  return () => { close(); style.remove(); card.remove(); doc.removeEventListener('pointerover', enter, true); doc.removeEventListener('pointerout', leave, true); doc.removeEventListener('focusin', enter, true); doc.removeEventListener('focusout', leave, true); doc.removeEventListener('keydown', keydown, true); doc.defaultView.removeEventListener('scroll', position, true); doc.defaultView.removeEventListener('resize', position) }
}
