import { test } from 'node:test'
import assert from 'node:assert/strict'
import { activityCopy, activityStage, statusCopy, statusCopyLibrary, taskCopy } from '../src/status-copy.js'

test('replaying a tool event keeps its activity text stable for that sequence', () => {
  const first = activityCopy('editing', 1)
  assert.ok(statusCopyLibrary.editing.includes(first))
  assert.equal(activityStage('editing'), '实现阶段')
  assert.equal(activityCopy('editing', 1), first)
  assert.notEqual(activityCopy('editing', 2), first)
  assert.equal(activityCopy('unknown', 1), statusCopy('working', 1))
})

test('task bubbles use natural phrasing and fall back to working copy for empty text', () => {
  assert.equal(taskCopy('项目文档'), '正在处理「项目文档」呢')
  assert.equal(taskCopy(' 修改登录逻辑。 '), '正在修改登录逻辑呢')
  assert.equal(taskCopy('继续完成剩余部分'), '继续完成剩余部分呢')
  assert.equal(taskCopy(' '), statusCopy('working'))
})
