/** Read branch changes through the optional DSH Forge Remote for a Session. */
export async function readBranchPreview(remote, sessionId, signal) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) {
    throw new TypeError('sessionId must be a non-empty string')
  }
  signal?.throwIfAborted()
  const panel = remote?.forgePanel
  if (typeof panel?.localDiff !== 'function') {
    return { ok: false, error: { code: 'forge-unavailable', message: 'DSH Forge is unavailable' } }
  }
  const result = await panel.localDiff(sessionId, { kind: 'branch' }, signal)
  signal?.throwIfAborted()
  return result
}
