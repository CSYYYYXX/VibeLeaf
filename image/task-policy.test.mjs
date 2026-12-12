import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assignmentFor, cancellableTask, needsLiveDevice } from './task-policy.mjs'
import { checkTaskContext, threadHistory } from '../tasks.mjs'

test('disconnecting a client never silently reroutes its existing tasks', () => {
  const account = { connections: [{ id: 'first' }], defaultConnectionId: 'first' }
  assert.equal(assignmentFor('removed', account), null)
  assert.deepEqual(assignmentFor('first', account), { agentConnectionId: { $in: ['first', null] } })
  assert.deepEqual(assignmentFor('legacy', account), { agentConnectionId: { $in: [] } })
  assert.deepEqual(assignmentFor('legacy', { connections: [] }), { agentConnectionId: null })
})

test('after the last mobile undo, a desktop can read and recompile without a live phone', () => {
  const task = { automatic: true, mobile: true, status: 'pending', changes: [] }
  assert.ok(needsLiveDevice(task))
  task.lastUndo = true
  assert.deepEqual(cancellableTask().lastUndo, { $ne: true })
  assert.equal(needsLiveDevice(task), false)
  assert.equal(needsLiveDevice(task, 'compile'), false)
  assert.ok(needsLiveDevice(task, 'reserve'))
  assert.ok(needsLiveDevice(task, 'approve'))
})

test('a named selection is scoped to its thread, even with the exact task ID', () => {
  const { room } = threadHistory('desktop', 'paper', 'first')
  const task = { projectId: 'paper', room, mobile: true, automatic: false, delivery: 'waiting' }
  for (const op of ['task_read_context', 'task_read_source', 'task_replace_text', 'task_reply', 'task_compile']) {
    assert.throws(() => checkTaskContext(task, 'desktop', 'first', op), /手机待办/)
    const unqueued = { ...task, automatic: true, intent: 'edit', dispatch: 1, delivery: undefined }
    assert.throws(() => checkTaskContext(unqueued, 'desktop', 'first', op), /手机待办/)
    assert.throws(() => checkTaskContext(task, 'desktop', 'other', op), /Codex/)
    assert.doesNotThrow(() => checkTaskContext({ ...task, delivery: 'queued' }, 'desktop', 'first', op))
  }
  assert.throws(() => checkTaskContext(task, 'desktop', 'other', 'task_undo'), /Codex/)
})
