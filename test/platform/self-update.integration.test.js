import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getUpdateProgress, run } from '../../src/self-update.js'
import paths from '../../src/pet-window-paths.cjs'

test('the real updater child reports both streams and its PID is released on exit', async () => {
  const script = "console.log('started '+process.pid); console.error('download complete')"
  const result = await run(process.execPath, ['-e', script], import.meta.dirname)
  assert.equal(result.ok, true, result.output)
  const pid = Number(result.output.match(/started (\d+)/)?.[1])
  assert.ok(pid > 0)
  assert.equal(paths.isProcessAlive(process.pid), true)
  assert.equal(paths.isProcessAlive(pid), false)
  const progress = getUpdateProgress()
  assert.equal(progress.running, false)
  for (const output of [result.output, progress.outputTail]) {
    assert.ok(output.includes(`started ${pid}`))
    assert.match(output, /download complete/)
  }
})
