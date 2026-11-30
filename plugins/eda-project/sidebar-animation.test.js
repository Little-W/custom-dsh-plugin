import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import assert from 'node:assert/strict'

test('the EDA workbench leaves the host sidebar animation and other panes unchanged', async () => {
  const source = await readFile(new URL('./client.js', import.meta.url), 'utf8')
  const start = source.indexOf('var edaWorkbenchStyles = `')
  const end = source.indexOf('.eda-workbench-placeholder{', start)
  assert.ok(start >= 0 && end > start)
  const styles = source.slice(start, end)
  assert.match(styles, /\.eda-workbench-mount,\.eda-workbench-host\{height:100%/u)
  assert.doesNotMatch(styles, /\[data-sidebar-right-panel\]/u)
  assert.doesNotMatch(styles, /\[data-dockkit-pane\]/u)
  assert.doesNotMatch(styles, /eda-sidebar-pane-enter/u)
})
