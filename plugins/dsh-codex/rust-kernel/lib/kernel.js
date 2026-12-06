import { fileURLToPath } from 'node:url'
import { StringDecoder } from 'node:string_decoder'

export const binaryPath = fileURLToPath(new URL('../bin/linux-x64/dsh-rust-kernel', import.meta.url))

export class KernelManager {
  constructor(ctx) { this.ctx = ctx; this.child = undefined; this.pending = new Map(); this.sequence = 0; this.closed = false }
  start() {
    if (this.closed) throw new Error('Rust kernel is closed')
    if (this.child) return this.child
    const child = this.ctx.subprocess.spawn({ argv: [binaryPath, 'manager'], cwd: process.cwd(), stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: 4096 } }, graceMs: 1000 })
    if (!child.stdin || !child.stdout) { child.terminate(); throw new Error('Rust kernel streams unavailable') }
    this.child = child
    const decoder = new StringDecoder('utf8')
    let buffered = ''
    child.stdout.on('data', data => {
      buffered += decoder.write(data)
      if (buffered.length > 262144) { child.terminate(); return }
      let end
      while ((end = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, end); buffered = buffered.slice(end + 1)
        let reply
        try { reply = JSON.parse(line) } catch { child.terminate(); return }
        const p = this.pending.get(reply.id)
        if (!p) continue
        this.pending.delete(reply.id); clearTimeout(p.timer)
        if (reply.ok) p.resolve(reply.value); else p.reject(new Error(String(reply.error || 'Kernel error')))
      }
    })
    const fail = () => {
      if (this.child !== child) return
      this.child = undefined
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('Rust kernel exited')) }
      this.pending.clear()
    }
    child.stdin.on('error', () => { child.terminate(); fail() })
    child.stdout.on('error', () => { child.terminate(); fail() })
    void child.done.then(fail, fail)
    return child
  }
  call(method, fields = {}) {
    if (this.pending.size >= 128) return Promise.reject(new Error('Rust kernel is busy'))
    let child
    try { child = this.start() } catch (error) { return Promise.reject(error) }
    const id = ++this.sequence
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('Rust kernel request timed out')); child.terminate() }, 10_000)
      timer.unref?.()
      this.pending.set(id, { resolve, reject, timer })
      try {
        child.stdin.write(`${JSON.stringify({ id, method, ...fields })}\n`, error => {
          if (!error) return
          const pending = this.pending.get(id)
          if (pending) { this.pending.delete(id); clearTimeout(timer); reject(error) }
        })
      } catch (error) {
        this.pending.delete(id); clearTimeout(timer); reject(error)
      }
    })
  }
  dispose() { this.closed = true; this.child?.terminate() }
}
