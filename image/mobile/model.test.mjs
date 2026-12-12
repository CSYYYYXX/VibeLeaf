import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  claimTasks, codexConnections, command, Conflict, deviceKey, history, publicDevice,
  pair, paired, phoneSession, relay, submit, updateDevice,
} from './model.mjs'

const now = Date.UTC(2026, 11, 1)
const key = n => n.toString(16).padStart(24, '0')
const owner = { userId: key(1), projectId: key(2) }
const room = key(3)
const connection = key(4)
const labels = codexConnections([
  { id: connection, provider: 'codex', label: 'Mac' },
  { id: key(5), provider: 'other', label: 'Other' },
])
const beat = relay.parse({
  protocol: 2, action: 'heartbeat', room, connection, lease: '1'.repeat(32), expiresAt: now + 600000,
  buildId: 'abc-123',
})
const selection = command.parse({
  action: 'send', id: key(6), room, intent: 'discuss', instruction: '建议如何修改？',
  selectedText: 'this result', points: [{ page: 3, h: 12, v: 30 }], buildId: beat.buildId,
})
const whole = { ...selection, points: [], selectedText: '', buildId: '' }
const approve = { action: 'approve', room, id: selection.id, reply: 'Use a specific subject.' }
const retry = { action: 'retry', room, id: selection.id }
const cancel = { action: 'cancel', room, id: selection.id }

// Model just the atomic filters used here. Any unknown operator must fail the test.
function matches(row, where) {
  return Object.entries(where).every(([field, value]) => {
    if (field === '$or') return value.some(rule => matches(row, rule))
    if (field === '$nor') return !value.some(rule => matches(row, rule))
    const actual = field.split('.').reduce((obj, part) => obj?.[part], row)
    if (value?.constructor !== Object) return isDeepStrictEqual(actual, value)
    return Object.entries(value).every(([operator, target]) => {
      if (operator === '$lt') return actual < target
      if (operator === '$gt') return actual > target
      if (operator === '$lte') return actual <= target
      if (operator === '$ne') return actual !== target
      if (operator === '$exists') return (actual !== undefined) === target
      assert.fail(operator)
    })
  })
}

function collection() {
  const rows = new Map()
  const find = where => [...rows.values()].find(row => matches(row, where))
  const project = (row, projection) => Object.fromEntries(Object.keys(projection)
    .map(field => field.split('.')[0]).filter(field => field in row).map(field => [field, row[field]]))
  return {
    rows,
    async findOne(where) { return find(where) },
    find(where, { projection }) {
      const data = [...rows.values()].filter(row => matches(row, where)).map(row => project(row, projection))
      return { sort() { return this }, limit(n) { return { toArray: async () => data.slice(0, n) } } }
    },
    async updateOne(where, change, { upsert } = {}) {
      let row = find(where)
      if (!row) {
        if (!upsert) return { matchedCount: 0 }
        if (rows.has(where._id)) throw Object.assign(new Error('Duplicate'), { code: 11000 })
        row = { ...where, ...change.$setOnInsert }
        delete row.$or
        rows.set(row._id, row)
      }
      Object.assign(row, change.$set)
      for (const [key, count] of Object.entries(change.$inc ?? {})) row[key] += count
      for (const field of Object.keys(change.$unset ?? {})) delete row[field]
      return { matchedCount: 1 }
    },
    async findOneAndUpdate(where, change, { projection }) {
      const row = find(where)
      if (!row) return null
      Object.assign(row, change.$set)
      return project(row, projection)
    },
  }
}

// Interface of the existing Overleaf progressUpdate used for both reader and phone.
function approveUpdate(where, value) {
  assert.equal(value.op, 'approve')
  Object.assign(where, { room: value.room, intent: 'discuss', delivery: 'read', reply: value.reply })
  return {
    $set: { intent: 'edit', approvedReply: value.reply, approvedAt: new Date(now) },
    $unset: { delivery: '', mobileClaimUntil: '' },
  }
}

async function fixture(automatic = false) {
  const tasks = collection()
  const devices = collection()
  const pairHash = automatic ? createHash('sha256').update(room + '/01234567').digest('hex') : undefined
  await updateDevice(devices, owner, relay.parse({ ...beat, automatic, pairHash }), now)
  const device = devices.rows.get(deviceKey(owner, room))
  const send = (input, at = now) => submit(tasks, owner, device, input.id, input, approveUpdate, at)
  const claim = (at = now) => claimTasks(tasks, owner, device, at)
  const list = () => history(tasks, owner, device)
  return { devices, device, tasks, send, claim, list }
}

test('strict request schemas, private credentials and server-owned PDF paths', async () => {
  const { device } = await fixture()
  assert.equal(labels.size, 1)
  assert.equal(publicDevice(device, new Map(), now), undefined)
  assert.ok(!JSON.stringify(device).includes(beat.lease))
  assert.deepEqual(publicDevice(device, labels, now), {
    label: 'Mac · 0003', room, automatic: false, online: true, expiresAt: beat.expiresAt,
    buildId: beat.buildId,
    pdfUrl: '/project/' + owner.projectId + '/user/' + owner.userId + '/build/abc-123/output/output.pdf',
  })
  assert.equal(publicDevice({ ...device, userScoped: false }, labels, now).pdfUrl,
    '/project/' + owner.projectId + '/build/abc-123/output/output.pdf')
  assert.equal(publicDevice({ ...device, buildId: '../abc' }, labels, now).pdfUrl, undefined)
  for (const patch of [{ threadId: 'x' }, { buildId: '../abc' }, { pdfUrl: 'https://example.org' }, { lease: 'x' }]) {
    assert.equal(relay.safeParse({ ...beat, ...patch }).success, false)
  }
  for (const patch of [{ mobile: false }, { approvedAt: 10 }, { instruction: ' ' }, { instruction: 'a'.repeat(1201) },
    { selectedText: 'x'.repeat(4001) }, { points: Array(3).fill(selection.points[0]) }, { points: [{ page: 1, h: 0, v: -1 }] }]) {
    assert.equal(command.safeParse({ ...selection, ...patch }).success, false)
  }
})

test('heartbeat ownership, expiry, stopped processes and concurrent takeover', async () => {
  const { devices, device, send } = await fixture()
  const other = { ...beat, lease: '2'.repeat(32) }
  const update = (value, at = now) => updateDevice(devices, owner, value, at)
  await assert.rejects(update(other), Conflict)
  await assert.rejects(update({ ...other, action: 'stop' }), Conflict)
  await assert.rejects(update({ ...beat, expiresAt: beat.expiresAt + 1 }), Conflict)
  for (const expiresAt of [now, now + 9 * 3600000]) await assert.rejects(update({ ...beat, expiresAt }), Conflict)
  assert.ok(publicDevice(device, labels, now + 29999).online)
  assert.equal(publicDevice(device, labels, now + 30000).online, false)
  await assert.rejects(send(whole, now + 30000), Conflict)
  const race = await Promise.allSettled([other, { ...other, lease: '3'.repeat(32) }].map(item => update(item, now + 30000)))
  assert.equal(race.filter(r => r.status === 'fulfilled').length, 1)
  await assert.rejects(update(beat, now + 30001), Conflict)
  await update({ ...other, action: 'stop' }, now + 30001)
  await assert.rejects(update(other, now + 30002), Conflict)
  await assert.rejects(send(whole, now + 30002), Conflict)
  await update({ ...beat, expiresAt: now + 31000 }, now + 30003)
  await assert.rejects(send(whole, now + 31000), Conflict)
})

test('duplicate POSTs create one task while changed content and stale selections are rejected', async () => {
  const { send, tasks } = await fixture()
  await Promise.all(Array.from({ length: 12 }, () => send(whole)))
  assert.equal(tasks.rows.size, 1)
  const row = tasks.rows.get(whole.id)
  assert.equal(row.wholePaper, true)
  assert.deepEqual(row.points, [{ page: 1, h: 0, v: 0 }])
  assert.equal(row.selectedText, '（全文）')
  assert.equal(row.mobile, true)
  assert.equal(row.agentConnectionId, connection)
  assert.equal(row.delivery, 'waiting')
  await assert.rejects(send({ ...whole, instruction: 'other' }), Conflict)
  for (const buildId of ['', 'abc-321']) await assert.rejects(send({ ...selection, id: key(9), buildId }), Conflict)
  await send(cancel)
  await send(whole)
  assert.equal(row.status, 'cancelled')
})

test('history, delivery and updates stay within one account, project, room, Codex and mobile channel', async () => {
  const { tasks, send, list, claim } = await fixture(true)
  await send(selection)
  const row = tasks.rows.get(selection.id)
  for (const other of [{ userId: key(8) }, { projectId: key(8) }, { room: key(8) },
    { agentConnectionId: key(8) }, { mobile: false }]) {
    tasks.rows.set(key(7), { ...row, _id: key(7), ...other })
    await assert.rejects(send({ ...cancel, id: key(7) }), Conflict)
    assert.deepEqual((await list()).map(task => task._id), [selection.id])
    assert.deepEqual((await claim()).map(task => task._id), [selection.id])
    delete row.mobileClaimUntil
  }
})

test('parallel polls claim once, cap the batch and recover interrupted delivery', async () => {
  const { send, tasks, claim } = await fixture(true)
  for (let i = 0; i < 11; i++) await send({ ...selection, id: key(10 + i) })
  const first = await claim()
  assert.equal(first.length, 5)
  assert.ok(first.every(task => !('mobileClaimUntil' in task) && !('userId' in task)))
  const more = await Promise.all(Array.from({ length: 10 }, () => claim()))
  const all = [...first, ...more.flat()]
  assert.equal(all.length, 11)
  assert.equal(new Set(all.map(task => task._id)).size, 11)
  for (const row of tasks.rows.values()) if (row._id !== key(10)) row.delivery = 'queued'
  assert.deepEqual(await claim(now + 44999), [])
  assert.deepEqual((await claim(now + 45000)).map(task => task._id), [key(10)])
})

test('collected phone requests wait for the desktop even without another heartbeat', async () => {
  const { send, tasks, claim } = await fixture()
  await send(selection)
  const row = tasks.rows.get(selection.id)
  assert.equal(row.delivery, 'waiting')
  assert.deepEqual(await claim(), [])
  Object.assign(row, { reply: approve.reply, delivery: 'read' })
  await send(approve)
  assert.equal(row.delivery, 'waiting')
  assert.deepEqual(await claim(), [])
})

test('approval checks the exact reply and can be claimed immediately only once', async () => {
  const { send, tasks, claim, list } = await fixture(true)
  await send(selection)
  await claim()
  const row = tasks.rows.get(selection.id)
  Object.assign(row, { reply: approve.reply, delivery: 'read' })
  assert.equal((await list())[0].canApply, true)
  await assert.rejects(send({ ...approve, reply: 'out of date' }), Conflict)
  const race = await Promise.allSettled([send(approve), send(approve)])
  assert.equal(race.filter(result => result.status === 'fulfilled').length, 1)
  const [task] = await claim()
  assert.equal(task.approvedReply, approve.reply)
  assert.deepEqual(await claim(), [])
  await assert.rejects(send(retry), Conflict)
  row.delivery = 'failed'
  await send(retry)
  assert.equal((await claim()).length, 1)
  for (const blocked of [{ reservation: { key: key(8) } }, { changes: [{}] }, { status: 'done' }]) {
    tasks.rows.set(selection.id, { ...row, ...blocked, delivery: 'failed' })
    await assert.rejects(send(cancel), Conflict)
    await assert.rejects(send(retry), Conflict)
  }
})

test('automatic approvals require the exact discussion and selection within this lease', async () => {
  const { send, tasks, list, device, claim } = await fixture(true)
  await assert.rejects(send({ ...whole, intent: 'edit' }), Conflict)
  await send(whole)
  const row = tasks.rows.get(whole.id)
  Object.assign(row, { delivery: 'read', reply: approve.reply })
  assert.equal((await list())[0].canApply, false)
  await assert.rejects(send(approve), Conflict)
  await send({ ...selection, id: key(9) })
  const task = tasks.rows.get(key(9))
  Object.assign(task, { delivery: 'read', reply: approve.reply })
  const confirm = { ...approve, id: key(9) }
  await assert.rejects(send({ ...confirm, reply: 'changed' }), Conflict)
  const visible = (await list()).find(item => item._id === task._id)
  assert.equal(visible.canApply, true)
  assert.ok(!('leaseHash' in visible))
  await send(confirm)
  assert.deepEqual((await claim()).map(item => item._id), [key(9)])
  device.leaseHash = 'other'
  assert.deepEqual(await list(), [])
  assert.deepEqual(await claim(now + 46000), [])
})

test('only the paired browser can use an automatic lease, and stop revokes it', async () => {
  const { devices, device } = await fixture(true)
  const session = phoneSession(device, 'browser1')
  const other = phoneSession(device, 'browser2')
  assert.ok(!paired(device, session))
  assert.ok(!command.safeParse({ action: 'pair', room, code: '1234567' }).success)
  await pair(devices, device, session, '01234567', now)
  await updateDevice(devices, owner, { ...beat, automatic: true, pairHash: device.pairHash }, now + 1000)
  assert.ok(paired(device, session))
  assert.ok(!paired(device, other))
  await assert.rejects(pair(devices, device, other, '01234567', now), Conflict)
  assert.equal(publicDevice(device, labels, now, session).paired, true)
  assert.equal(publicDevice(device, labels, now, other).paired, false)
  assert.ok(!JSON.stringify(publicDevice(device, labels, now, session)).includes(session))
  await updateDevice(devices, owner, { ...beat, action: 'stop' }, now)
  assert.ok(!paired(device, session))
  await assert.rejects(pair(devices, device, session, '01234567', now), Conflict)
})

test('five concurrent wrong attempts invalidate a code even after the next heartbeat', async () => {
  const { devices, device } = await fixture(true)
  const session = phoneSession(device, 'browser')
  await Promise.all(Array.from({ length: 7 }, () =>
    assert.rejects(pair(devices, device, session, '00000000', now), Conflict)))
  assert.equal(device.attempts, 5)
  await updateDevice(devices, owner, { ...beat, automatic: true, pairHash: device.pairHash }, now + 1000)
  await assert.rejects(pair(devices, device, session, '01234567', now + 1000), Conflict)
  assert.ok(!paired(device, session))
})

test('manual replacement requires an explicit selection and an enabled automatic device', async () => {
  const data = command.parse({ ...selection, intent: 'replace', instruction: 'revised phrase' })
  const queue = await fixture()
  await assert.rejects(queue.send(data), Conflict)
  const { device, send, tasks, claim } = await fixture(true)
  await assert.rejects(send({ ...data, points: [] }), Conflict)
  await assert.rejects(send({ ...data, instruction: data.selectedText }), Conflict)
  await send(data)
  assert.equal(tasks.rows.get(data.id).manual, true)
  assert.equal(tasks.rows.get(data.id).intent, 'edit')
  device.automatic = false
  assert.deepEqual(await claim(), [])
})
