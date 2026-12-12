import { inLanguage, t } from '../language.mjs'
import { createHmac, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { jobsFor, reminderText } from './model.mjs'

export function configuration(file = process.env.RESEARCH_DELIVERY_FILE) {
  if (!file) return {}
  const parsed = JSON.parse(readFileSync(file, 'utf8'))
  if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw new Error('Invalid research delivery configuration')
  for (const [id, config] of Object.entries(parsed)) {
    if (!/^[a-f0-9]{24}$/.test(id)) throw new Error('Invalid delivery project id')
    if (config.email && (!config.email.from || !config.email.smtp?.host)) throw new Error('Missing SMTP configuration')
    if (config.feishu && !/^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[a-zA-Z0-9_-]+$/.test(config.feishu.url)) {
      throw new Error('Invalid Feishu bot URL')
    }
  }
  return parsed
}

export async function sendReminder({ config, job, entry, context }) {
  const text = reminderText(entry, context)
  if (job.channel === 'email') {
    const recipient = context.members.find(member => member.id === entry.assignee)?.email
    if (!recipient || !/^[^\s@,;<>]+@[^\s@,;<>]+$/.test(recipient)) throw new Error('Invalid project member')
    const { default: nodemailer } = await import('nodemailer')
    const transport = nodemailer.createTransport({
      ...config.email.smtp,
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 20000,
      requireTLS: true,
      disableFileAccess: true,
      disableUrlAccess: true,
    })
    await transport.sendMail({
      from: config.email.from, to: { address: recipient, name: '' },
      subject: t('论文待办提醒 · ', 'Paper reminder · ') + entry.title,
      messageId: '<' + job.id + '@overleaf.local>',
      text,
    })
    return
  }
  const { url, secret } = config.feishu
  const body = { msg_type: 'text', content: { text } }
  if (secret) {
    body.timestamp = String(Math.floor(Date.now() / 1000))
    body.sign = createHmac('sha256', body.timestamp + '\n' + secret).digest('base64')
  }
  const response = await fetch(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error('Feishu request failed')
  const result = await response.json()
  if ((result.code ?? result.StatusCode) !== 0) throw new Error('Feishu did not accept the reminder')
}

// A unique document per scheduled delivery prevents duplicate sends by web
// workers. The lease recovers abandoned work after a process stops.
export async function dispatch({ db, projectId, job, config, getContext, send = sendReminder, now = Date.now() }) {
  if (job.at > now || job.until <= now || !config?.[job.channel]) return
  const ledger = db.researchReminders
  const claim = randomUUID()
  let record
  try {
    record = await ledger.findOneAndUpdate({
      _id: job.id,
      $or: [{ nextAttempt: { $lte: now } }, { nextAttempt: { $exists: false } }],
      status: { $nin: ['sent', 'failed'] },
    }, {
      $set: { status: 'sending', claim, nextAttempt: now + 300000 },
      $setOnInsert: { projectId, expires: new Date(job.until + 30 * 86400000) },
      $inc: { attempts: 1 },
    }, { upsert: true, returnDocument: 'after' })
  } catch (error) {
    if (error.code === 11000) return
    throw error
  }
  const filter = { _id: job.id, claim }
  try {
    const current = await db.researchWorkspace.findOne({ _id: projectId })
    const entry = current?.entries.find(item => item.id === job.entryId)
    const locale = entry?.language ?? 'zh-CN'
    const context = await inLanguage(locale, () => getContext(projectId))
    if (!context || !entry || !jobsFor(current).some(active => active.id === job.id) ||
        entry.approvedBy !== context.ownerId ||
        (entry.assignee && !context.members.some(member => member.id === entry.assignee))) {
      await ledger.deleteOne(filter)
      return
    }
    await inLanguage(locale, () => send({ config, job, entry, context }))
  } catch {
    const nextAttempt = now + 60000 * (2 ** (record.attempts - 1))
    const exhausted = record.attempts >= 4 || nextAttempt >= job.until
    await ledger.updateOne(filter, { $set: { status: exhausted ? 'failed' : 'retry', nextAttempt } })
    return
  }
  await ledger.updateOne(filter, { $set: { status: 'sent', deliveredAt: now } })
}

export function startReminders(db, settings, getContext) {
  const projectIds = Object.keys(settings)
  if (!projectIds.length) return
  async function tick() {
    try {
      const now = Date.now()
      const cursor = db.researchWorkspace.find({
        _id: { $in: projectIds },
        jobs: { $elemMatch: { at: { $lte: now }, until: { $gt: now } } },
      }, { projection: { jobs: 1 } })
      for await (const workspace of cursor) {
        const projectId = workspace._id
        for (const job of workspace.jobs) {
          await dispatch({ db, projectId, job, config: settings[projectId], getContext })
        }
      }
    } catch {
      console.error('Research reminder scheduler could not read or record pending reminders')
    } finally {
      setTimeout(tick, 30000).unref()
    }
  }
  db.researchReminders.createIndex({ expires: 1 }, { expireAfterSeconds: 0 })
    .then(tick)
    .catch(() => console.error('Research reminder index unavailable, scheduler did not start'))
}
