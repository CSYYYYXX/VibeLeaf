import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { digest } from './tasks.mjs'
import { createRelay } from './mobile-relay.mjs'
import { relay as protocol } from './image/mobile/model.mjs'

async function setup({ automatic = true, paired = true, taskChanges } = {}) {
  const room = '1'.repeat(24)
  const projectId = '2'.repeat(24)
  const connection = '3'.repeat(24)
  const task = { _id: '4'.repeat(24), room, projectId, agentConnectionId: connection,
    automatic, mobile: true, status: 'pending', intent: 'discuss', wholePaper: true }
  const events = []
  const api = () => ({
    get: async () => structuredClone(task),
    progress: async body => { events.push(body.delivery ?? body.op) },
  })
  const runtime = {
    config: { baseUrl: 'https://example.test' },
    http: { async postJson(path, body) {
      const req = protocol.parse(body)
      assert.equal(path, '/project/' + projectId + '/mobile/relay')
      assert.ok(!('pairCode' in body))
      if (req.action === 'stop') return {}
      Object.assign(task, { leaseHash: digest(req.lease) }, taskChanges)
      return { paired, tasks: [task, task] }
    } },
  }
  const relay = createRelay({
    runtime, projectId, connection, room, api,
    currentBuild: () => null,
    syncBuild: async () => ({ tasks: [] }),
    deliver: async entry => events.push('queue:' + entry._id),
    removeQueued: async ids => events.push(...ids.map(id => 'remove:' + id)),
  })
  await relay.configure({ enabled: true, automatic })
  await setImmediate()
  return { events, task, relay }
}

test('manual inbox never triggers the native queue even on duplicate poll results', async () => {
  const { relay, events } = await setup({ automatic: false, paired: false })
  assert.equal(relay.status().pairCode, undefined)
  await relay.stop()
  assert.deepEqual(events, [])
})

test('automatic delivery queues once and revocation removes only owned pending submissions', async () => {
  const { relay, task, events } = await setup()
  assert.equal(relay.status().paired, true)
  assert.equal(relay.status().pairCode, undefined)
  assert.deepEqual(events, ['queue:' + task._id])
  await relay.stop()
  assert.deepEqual(events, ['queue:' + task._id, 'remove:' + task._id])
  assert.equal(relay.status().enabled, false)
})

test('another lease, device, project or mode cannot trigger delivery', async () => {
  for (const taskChanges of [{ leaseHash: 'old' }, { automatic: false },
    { room: '5'.repeat(24) }, { projectId: '6'.repeat(24) }, { mobile: false }]) {
    const { relay, events } = await setup({ taskChanges })
    await relay.stop()
    assert.deepEqual(events, [])
  }
})

test('the pair code stays local and disappears on stop', async () => {
  const { relay, events } = await setup({ paired: false })
  const { pairCode, url } = relay.status()
  assert.ok(/^\d{8}$/.test(pairCode))
  assert.equal(new URL(url).search, '?room=' + '1'.repeat(24))
  assert.ok(!events.some(e => e.startsWith('queue:')))
  await relay.stop()
  assert.equal(relay.status().pairCode, undefined)
})
