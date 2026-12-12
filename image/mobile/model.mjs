import { currentLanguage, t } from '../language.mjs'
import { createHash } from 'node:crypto'
import { z } from 'zod'

export const id = z.string().regex(/^[a-f0-9]{24}$/)
const buildId = z.string().regex(/^[a-f0-9]{1,64}-[a-f0-9]{1,64}$/)
const point = z.object({
  page: z.number().int().positive(),
  h: z.number().finite().nonnegative(),
  v: z.number().finite().nonnegative(),
}).strict()

export const relay = z.object({
  protocol: z.literal(2),
  action: z.enum(['heartbeat', 'stop']),
  pairHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  connection: id,
  room: id,
  lease: z.string().regex(/^[a-f0-9]{32}$/),
  expiresAt: z.number().int().positive(),
  buildId: buildId.optional(),
  userScoped: z.boolean().default(true),
  automatic: z.boolean().default(false),
}).strict().refine(value => value.automatic === Boolean(value.pairHash))

export const command = z.discriminatedUnion('action', [
  z.object({ action: z.literal('pair'), room: id, code: z.string().regex(/^[0-9]{8}$/) }).strict(),
  z.object({
    action: z.literal('send'), id, room: id,
    buildId: z.union([buildId, z.literal('')]),
    instruction: z.string().trim().min(1).max(1200),
    intent: z.enum(['discuss', 'edit', 'replace']),
    selectedText: z.string().trim().max(4000),
    points: z.array(point).max(2),
  }).strict(),
  z.object({ action: z.literal('approve'), id, room: id, reply: z.string().min(1).max(4000) }).strict(),
  z.object({ action: z.literal('cancel'), id, room: id }).strict(),
  z.object({ action: z.literal('retry'), id, room: id }).strict(),
])

export class Conflict extends Error {}

export function codexConnections(connections) {
  return new Map(connections.filter(c => c.provider === 'codex').map(c => [c.id, c.label]))
}

export function deviceKey({ userId, projectId }, room) {
  return [userId, projectId, room].join('/')
}

// The deterministic _id serializes first registration and takeover across web workers.
// A stopped process cannot turn itself back on with a late heartbeat.
export async function updateDevice(devices, owner, value, now) {
  const { connection, room, expiresAt, buildId, userScoped, automatic } = value
  const leaseHash = createHash('sha256').update(value.lease).digest('hex')
  const key = { _id: deviceKey(owner, room), ...owner, room, connection }
  const busy = () => new Conflict(t('这台电脑的会话已变更，请重新开启手机协作。', 'The desktop session changed. Restart mobile access on your computer.'))
  if (value.action === 'stop') {
    const result = await devices.updateOne({ ...key, leaseHash }, {
      $set: { stopped: true, onlineUntil: new Date(now), pairedSession: null },
    })
    if (!result.matchedCount) throw busy()
    return
  }
  if (expiresAt <= now || expiresAt > now + 8 * 3600000 + 60000) {
    throw new Conflict(t('手机协作已过期或电脑时间有误，请核对后重新开启。', 'Mobile access expired or the desktop clock is incorrect. Check the time and reconnect.'))
  }
  const end = new Date(expiresAt)
  const fields = {
    userScoped, buildId: buildId ?? '', heartbeatAt: new Date(now),
    onlineUntil: new Date(Math.min(now + 30000, expiresAt)),
  }
  const match = { ...key, leaseHash, stopped: false, expiresAt: end, automatic, desktopSession: value.desktopSession }
  if (automatic) match.pairHash = value.pairHash
  const current = await devices.updateOne(match, { $set: fields })
  if (!current.matchedCount) {
    try {
      await devices.updateOne({
        ...key, leaseHash: { $ne: leaseHash }, onlineUntil: { $lte: new Date(now) },
      }, {
        $set: { ...fields, ...match, attempts: 0, pairedSession: null },
      }, { upsert: true })
    } catch (error) {
      if (error.code === 11000) throw busy()
      throw error
    }
  }
  const device = await devices.findOne(match)
  if (!device) throw busy()
  return device
}

export function paired(device, session) {
  return Boolean(device.automatic && session && session === device.pairedSession)
}

export function desktopSession(sessionId) {
  if (!sessionId) throw new Conflict(t('请在电脑上重新登录。', 'Sign in again on your computer.'))
  return createHash('sha256').update('desktop/' + sessionId).digest('hex')
}

export function phoneSession(device, sessionId) {
  if (!sessionId) throw new Conflict(t('登录已失效，请重新登录。', 'Your session expired. Please sign in again.'))
  return createHash('sha256').update([device._id, device.leaseHash, sessionId].join('/')).digest('hex')
}

export async function pair(devices, device, session, code, now) {
  if (!session || !device.automatic || !isOnline(device, now)) throw new Conflict(t('请在电脑上重新开启手机协作。', 'Restart mobile access on your computer.'))
  if (paired(device, session)) return
  const match = {
    _id: device._id, leaseHash: device.leaseHash, automatic: true, stopped: false,
    pairedSession: null, attempts: { $lt: 5 }, onlineUntil: { $gt: new Date(now) },
  }
  const correct = createHash('sha256').update(device.room + '/' + code).digest('hex') === device.pairHash
  const result = await devices.updateOne(match, correct
    ? { $set: { pairedSession: session } }
    : { $inc: { attempts: 1 } })
  if (!result.matchedCount) throw new Conflict(t('配对码已失效，请在电脑上关闭后重新开启。', 'Pairing code expired. Restart mobile access on your computer.'))
  if (!correct) throw new Conflict(t('配对码不正确。连续输错 5 次需重新开启。', 'Incorrect pairing code. After five attempts you will need to restart mobile access.'))
}

function isOnline(device, now) {
  return !device.stopped && device.onlineUntil > now && device.expiresAt > now
}

export function publicDevice(device, labels, now, session) {
  const { userId, projectId, room, connection, automatic, expiresAt } = device
  if (!labels.has(connection)) return
  const label = labels.get(connection) + ' · ' + room.slice(-4)
  const online = isOnline(device, now)
  const result = { label, room, automatic, online, expiresAt: expiresAt.getTime() }
  if (automatic) result.paired = paired(device, session)
  if (buildId.safeParse(device.buildId).success) {
    const user = device.userScoped === false ? '' : '/user/' + userId
    result.buildId = device.buildId
    result.pdfUrl = '/project/' + projectId + user + '/build/' + device.buildId + '/output/output.pdf'
  }
  return result
}

function scope(owner, { room, connection, automatic, leaseHash, desktopSession }) {
  return { ...owner, room, mobile: true, agentConnectionId: connection, automatic, leaseHash, desktopSession }
}

export async function history(tasks, owner, device) {
  const records = await tasks.find(scope(owner, device), { projection: {
    _id: 1, instruction: 1, selectedText: 1, points: 1, status: 1, intent: 1,
    delivery: 1, reply: 1, approvedAt: 1, createdAt: 1, wholePaper: 1, manual: 1,
    automatic: 1,
    'changes.filePath': 1, 'changes.oldText': 1, 'changes.newText': 1,
    'compile.builtCleanly': 1, 'compile.errors': 1,
  } }).sort({ createdAt: -1 }).limit(40).toArray()
  return records.map(task => ({
    ...task, canApply: !task.wholePaper && !task.manual,
  }))
}

const excludeFullEdits = { $nor: [{ wholePaper: true, intent: 'edit' }] }

// Claim before returning. If a response is lost, the same task ID is eligible
// again after the short lease. Delivery receipts keep acknowledged tasks out.
export async function claimTasks(tasks, owner, device, now) {
  if (!device.automatic) return []
  const result = []
  while (result.length < 5) {
    const task = await tasks.findOneAndUpdate({
      ...scope(owner, device), status: 'pending', delivery: { $exists: false },
      ...excludeFullEdits,
      reservation: { $exists: false }, 'changes.0': { $exists: false },
      $or: [{ mobileClaimUntil: { $exists: false } }, { mobileClaimUntil: { $lte: new Date(now) } }],
    }, { $set: { mobileClaimUntil: new Date(now + 45000) } }, {
      sort: { createdAt: 1, _id: 1 }, returnDocument: 'after',
      projection: {
        _id: 1, projectId: 1, selectedText: 1, instruction: 1, points: 1, wholePaper: 1,
        buildId: 1, intent: 1, agentConnectionId: 1, room: 1, status: 1,
        approvedAt: 1, approvedReply: 1, createdAt: 1, dispatch: 1,
      },
    })
    if (!task) break
    result.push(task)
  }
  return result
}

export async function submit(tasks, owner, device, _id, value, progressUpdate, now) {
  const where = { ...scope(owner, device), _id }
  const updatedAt = new Date(now)
  if (device.room !== value.room || !isOnline(device, now)) {
    throw new Conflict(t('电脑已离线。请在电脑上重新开启手机协作。', 'Your computer is offline. Restart mobile access on your computer.'))
  }
  if (value.action === 'send') {
    const { instruction, intent, selectedText, points, buildId } = value
    const wholePaper = !points.length
    const manual = intent === 'replace'
    if (manual && (!device.automatic || wholePaper || selectedText === instruction || selectedText.length > 1200)) {
      throw new Conflict(t('请在自动处理模式下选择不超过 1200 字符的原文，并填写不同的替换文字。', 'In automatic mode, select up to 1,200 characters and enter different replacement text.'))
    }
    if (wholePaper && intent === 'edit') {
      throw new Conflict(t('改稿需要先在 PDF 中选中文字。', 'Select text in the PDF before requesting an edit.'))
    }
    if ((buildId && buildId !== device.buildId) || (!wholePaper && (!buildId || !selectedText))) {
      throw new Conflict(t('选区与当前 PDF 不一致。请刷新后重新划选。', 'The PDF changed. Refresh and select the passage again.'))
    }
    const content = {
      instruction, intent: manual ? 'edit' : intent, manual, buildId, wholePaper, selectedText: selectedText || '（全文）',
      points: wholePaper ? [{ page: 1, h: 0, v: 0 }] : points,
    }
    try {
      await tasks.updateOne({ ...where, ...content }, {
        $setOnInsert: { createdAt: updatedAt, updatedAt, language: currentLanguage(), locations: [], status: 'pending',
          ...(!device.automatic && { delivery: 'waiting' }) },
      }, { upsert: true })
    } catch (error) {
      if (error.code !== 11000) throw error
      if (!await tasks.findOne({ ...where, ...content }, { projection: { _id: 1 } })) {
        throw new Conflict(t('指令编号已使用。请刷新并核对回执。', 'This request ID is already in use. Refresh and check your activity.'))
      }
    }
    return
  }
  Object.assign(where, {
    status: 'pending', reservation: { $exists: false }, 'changes.0': { $exists: false },
  })
  let update
  if (value.action === 'approve') {
    where.wholePaper = false
    update = progressUpdate(where, { op: 'approve', room: value.room, reply: value.reply })
  } else if (value.action === 'retry') {
    where.delivery = 'failed'
    if (device.automatic) Object.assign(where, excludeFullEdits)
    update = { $inc: { dispatch: 1 }, $set: { updatedAt }, $unset: { delivery: '', mobileClaimUntil: '' } }
  } else {
    update = { $set: { status: 'cancelled', updatedAt } }
  }
  if (!device.automatic && value.action !== 'cancel') {
    delete update.$unset.delivery
    update.$set.delivery = 'waiting'
  }
  const result = await tasks.updateOne(where, update)
  if (!result.matchedCount) throw new Conflict(t('任务或建议已更新，请刷新并核对回执。', 'The task or suggestion changed. Refresh and check your activity.'))
}
