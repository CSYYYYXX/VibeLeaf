import test from 'node:test'
import assert from 'node:assert/strict'
import { applyCommand, command, InputError, jobsFor, utcTime } from './model.mjs'
import { dispatch, sendReminder } from './delivery.mjs'

const owner = '1'.repeat(24)
const author = '2'.repeat(24)
const projectId = '3'.repeat(24)
const context = {
  owner: true, ownerId: owner, me: owner,
  members: [{ id: owner, label: 'Lin' }, { id: author, label: 'Mei' }],
  channels: { email: true, feishu: true }, project: { title: 'Test' },
}
const empty = { _id: projectId, version: 0, entries: [], disabled: [] }
const entry = {
  id: '4'.repeat(24), title: 'Full paper', type: 'submission',
  date: '2027-01-01T23:59', zone: 'AoE', lead: 1440, assignee: author,
  channels: ['email'], fields: { stage: '全文' },
}

function save(changes = {}, actor = context) {
  const input = command.parse({ action: 'save', version: 0, entry: { ...entry, ...changes } })
  return { ...empty, ...applyCommand(empty, input, actor) }
}

test('AoE, partial-hour zones and DST transitions map to unambiguous instants', () => {
  assert.equal(utcTime(entry.date, 'AoE'), Date.UTC(2027, 0, 2, 11, 59))
  assert.equal(utcTime(entry.date, 'Asia/Shanghai'), Date.UTC(2027, 0, 1, 15, 59))
  assert.equal(utcTime(entry.date, 'Asia/Kathmandu'), Date.UTC(2027, 0, 1, 18, 14))
  assert.throws(() => utcTime('2026-03-08T02:01', 'America/New_York'), InputError)
  assert.throws(() => utcTime('2026-11-01T01:30', 'America/New_York'), InputError)
  assert.throws(() => utcTime('2026-02-29T12:00', 'UTC'), InputError)
})

test('editing, acknowledging, removing and disabling jobs preserve shared records', () => {
  const saved = save()
  assert.equal(jobsFor(saved)[0].at, Date.UTC(2027, 0, 1, 11, 59))
  const changed = applyCommand(saved, { action: 'save', entry: { ...entry, title: 'Revised' } }, context)
  assert.equal(changed.entries.length, 1)
  assert.equal(changed.entries[0].title, 'Revised')
  const disabled = applyCommand(saved, { action: 'toggle', type: entry.type, enabled: false }, context)
  assert.deepEqual(jobsFor(disabled), [])
  assert.throws(() => applyCommand(disabled, { action: 'save', entry }, context), InputError)
  const done = applyCommand(saved, { action: 'complete', id: entry.id, done: true }, { ...context, owner: false, me: author })
  assert.deepEqual(jobsFor(done), [])
  const removed = applyCommand(saved, { action: 'delete', id: entry.id }, context)
  assert.equal(removed.entries.length, 0)
})

test('plugins validate inputs, recipients and owner authorization on the server', () => {
  assert.throws(() => save({ assignee: 'a'.repeat(24) }), InputError)
  assert.throws(() => save({ assignee: null }), InputError)
  assert.throws(() => save({}, { ...context, owner: false }), InputError)
  assert.throws(() => save({}, { ...context, channels: {} }), InputError)
  assert.throws(() => save({ fields: { stage: '全文', link: 'javascript:alert(0)' } }), InputError)
  assert.throws(() => save({ fields: { stage: '全文', recipients: 'a@b.com' } }), InputError)
  const draft = command.parse({ action: 'preview', version: 0, entry })
  assert.match(applyCommand(empty, draft, context).preview, /Mei/)
  assert.equal(empty.entries.length, 0)
  assert.equal(jobsFor(save({ channels: [], lead: 0 })).length, 0)
})

function workerFixture() {
  const current = save()
  const job = jobsFor(current)[0]
  const rows = new Map()
  const ledger = {
    async findOneAndUpdate(filter, update) {
      const saved = rows.get(filter._id)
      if (saved && (filter.status.$nin.includes(saved.status) || saved.nextAttempt > filter.$or[0].nextAttempt.$lte)) {
        throw Object.assign(new Error('Duplicate'), { code: 11000 })
      }
      const next = { ...saved, ...update.$set, attempts: (saved?.attempts || 0) + 1 }
      rows.set(filter._id, next)
      return next
    },
    async updateOne(filter, update) {
      const saved = rows.get(filter._id)
      if (saved?.claim === filter.claim) Object.assign(saved, update.$set)
    },
    async deleteOne(filter) {
      if (rows.get(filter._id)?.claim === filter.claim) rows.delete(filter._id)
    },
  }
  return {
    current, rows,
    options: {
      db: { researchReminders: ledger, researchWorkspace: { findOne: async () => current } },
      projectId, job, now: job.at, config: { email: {} }, getContext: async () => context,
    },
  }
}

test('a 12-worker race sends once and re-checks cancellation and project membership', async () => {
  const { options, rows } = workerFixture()
  let sent = 0
  const send = async () => { sent++ }
  await Promise.all(Array.from({ length: 12 }, () => dispatch({ ...options, send })))
  await dispatch({ ...options, send, now: options.now + 600000 })
  assert.equal(sent, 1)
  assert.equal(rows.get(options.job.id).status, 'sent')
  const cancelled = workerFixture()
  cancelled.current.entries[0].done = true
  await dispatch({ ...cancelled.options, send })
  await dispatch({ ...workerFixture().options, send, getContext: async () => ({ ...context, members: [] }) })
  assert.equal(sent, 1)
})

test('backoff, retry ceiling and cutoff prevent continuous sends', async () => {
  const { options, rows } = workerFixture()
  let attempts = 0
  const send = async () => { attempts++; throw new Error('Unavailable') }
  for (const minute of [0, 0, 1, 2, 3, 7, 15, 60, 1440]) {
    await dispatch({ ...options, send, now: options.now + minute * 60000 })
  }
  assert.equal(attempts, 4)
  assert.equal(rows.get(options.job.id).status, 'failed')
  const retry = workerFixture()
  await dispatch({ ...retry.options, send })
  await dispatch({ ...retry.options, send: async () => {}, now: retry.options.now + 60000 })
  assert.equal(retry.rows.get(retry.options.job.id).status, 'sent')
})

test('Feishu request signing and API errors are tested without a network connection', async t => {
  const fixture = { config: { feishu: { url: 'https://example.invalid', secret: 'fixture' } }, job: { channel: 'feishu' }, entry, context }
  const fetch = t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body)
    assert.equal(body.msg_type, 'text')
    assert.match(body.content.text, /Full paper/)
    assert.equal(Buffer.from(body.sign, 'base64').length, 32)
    return Response.json({ code: 0 })
  })
  await sendReminder(fixture)
  fetch.mock.mockImplementation(async () => Response.json({ code: 19024 }))
  await assert.rejects(sendReminder(fixture), /did not accept/)
})
