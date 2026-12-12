import { currentLanguage } from './language.mjs'
import AuthenticationController from '../../app/src/Features/Authentication/AuthenticationController.mjs'
import AuthorizationManager from '../../app/src/Features/Authorization/AuthorizationManager.mjs'
import AuthorizationMiddleware from '../../app/src/Features/Authorization/AuthorizationMiddleware.mjs'
import { db, ObjectId } from '../../app/src/infrastructure/mongodb.mjs'
import { z } from 'zod'
import applyResearch from './research/index.mjs'
import applyMobile from './mobile/index.mjs'
import { desktopSession } from './mobile/model.mjs'
import { assignmentFor, cancellableTask, needsLiveDevice } from './task-policy.mjs'
import {
  applyAgentConnections,
  connectionId,
  connectionsFor,
  route,
  sessionUserId,
} from './agent-connections.mjs'

const id = z.string().regex(/^[a-f0-9]{24}$/)
const text = limit => z.string().trim().min(1).max(limit)
const queueInput = z.object({
  id,
  instruction: text(1200),
  selectedText: text(4000),
  buildId: text(128),
  intent: z.enum(['discuss', 'edit']).default('edit'),
  room: id.optional(),
  connectionId: connectionId.optional(),
  points: z.array(z.object({
    page: z.number().int().min(1),
    h: z.number().finite(),
    v: z.number().finite(),
  })).min(1).max(2),
  locations: z.array(z.object({
    file: text(512),
    line: z.number().int().min(1),
  })).max(8),
}).strict()

const change = z.object({
  filePath: text(512),
  oldText: z.string().max(16000),
  newText: z.string().max(16000),
  at: z.number().int().nonnegative(),
  revision: text(512),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
})
const logEntries = z.array(z.object({
  message: z.string().max(2000), file: z.string().max(512).optional(), line: z.number().optional(),
})).max(10)
const referenceKeys = z.array(z.string().max(512)).max(20)
const progressInput = z.discriminatedUnion('op', [
  z.object({ op: z.literal('delivery'), dispatch: z.number().int().nonnegative().optional(), delivery: z.enum(['queued', 'failed', 'read', 'waiting']) }),
  z.object({ op: z.literal('reply'), reply: text(4000), dispatch: z.number().int().nonnegative().optional() }),
  z.object({ op: z.literal('reject'), reply: text(4000) }),
  z.object({ op: z.literal('locate'), locations: queueInput.shape.locations }),
  z.object({ op: z.literal('approve'), room: id, reply: text(4000) }),
  z.object({ op: z.literal('reserve'), key: id, undo: z.boolean(), change, generation: z.number().int().nonnegative() }),
  z.object({ op: z.literal('release'), key: id }),
  z.object({ op: z.literal('commit'), key: id, revision: text(512), undo: z.boolean() }),
  z.object({
    op: z.literal('compile'), finish: z.boolean(), generation: z.number().int().nonnegative(),
    buildRef: text(16000).optional(), buildId: text(128).optional(),
    summary: z.object({
      builtCleanly: z.boolean(), errorCount: z.number().int(), warningCount: z.number().int(),
      errors: logEntries, warnings: logEntries.optional(),
      undefinedCitations: referenceKeys.optional(), undefinedReferences: referenceKeys.optional(),
    }),
  }),
])

export function progressUpdate(where, value) {
  const now = new Date()
  const fields = { updatedAt: now }
  where.status = 'pending'
  if (value.op === 'approve') {
    where.wholePaper = { $ne: true }
    // Approve exactly what the author saw, never a reply changed by another tab.
    Object.assign(where, {
      room: value.room, intent: 'discuss', reply: value.reply, delivery: 'read',
      reservation: { $exists: false }, 'changes.0': { $exists: false },
    })
    return {
      $inc: { dispatch: 1 },
      $set: { ...fields, intent: 'edit', approvedReply: value.reply, approvedAt: now },
      $unset: { delivery: '', mobileClaimUntil: '' },
    }
  }
  if (value.op === 'locate') {
    where.mobile = true
    fields.locations = value.locations
  } else if (value.op === 'delivery') {
    if (value.dispatch !== undefined) where.dispatch = value.dispatch || { $in: [null, 0] }
    if (value.delivery === 'waiting') {
      Object.assign(where, { mobile: true, automatic: false, delivery: { $exists: false } })
    } else if (value.delivery !== 'read') where.delivery = { $nin: ['read', 'queued'] }
    fields.delivery = value.delivery
  } else if (value.op === 'reject') {
    Object.assign(where, { mobile: true, ...cancellableTask() })
    Object.assign(fields, { status: 'cancelled', reply: value.reply })
  } else if (value.op === 'reply') {
    if (value.dispatch !== undefined) where.dispatch = value.dispatch || { $in: [null, 0] }
    where.$or = [{ mobile: { $ne: true } }, { delivery: 'read' }]
    fields.reply = value.reply
    fields.delivery = 'read'
  } else if (value.op === 'reserve' || value.op === 'compile') {
    where.reservation = { $exists: false }
    where.generation = value.generation || { $in: [null, 0] }
    if (value.op === 'reserve') {
      if (!value.undo) where.$or = [
        { mobile: { $ne: true } },
        { intent: 'edit', wholePaper: false, lastUndo: { $ne: true }, selectedText: value.change.oldText,
          'locations.file': value.change.filePath, 'changes.0': { $exists: false } },
      ]
      if (value.undo) {
        where.status = { $in: ['done', 'pending'] }
        where['changes.0'] = { $exists: true }
      }
      fields.reservation = { ...value, startedAt: now }
      fields.delivery = 'read'
    } else {
      fields.compile = { ...value.summary, buildId: value.buildId, buildRef: value.buildRef, at: now }
      if (value.finish && value.summary.builtCleanly) {
        where.$or = [{ mobile: { $ne: true } }, { 'changes.0': { $exists: true } }, { lastUndo: true }]
        fields.status = 'done'
        fields.finishedAt = now
      }
    }
  } else {
    where.status = { $in: ['done', 'pending'] }
    where['reservation.key'] = value.key
    if (value.op === 'release') return { $unset: { reservation: '' } }
    where['reservation.undo'] = value.undo
    const edits = { $ifNull: ['$changes', []] }
    const changes = value.undo
      ? { $slice: [edits, { $subtract: [{ $size: edits }, 1] }] }
      : { $concatArrays: [edits, [{ $mergeObjects: [
          '$reservation.change', { appliedRevision: { $literal: value.revision }, appliedAt: now },
        ] }]] }
    return [
      { $set: { changes, status: 'pending', updatedAt: now, lastUndo: value.undo,
        generation: { $add: [{ $ifNull: ['$generation', 0] }, 1] } } },
      { $unset: ['reservation', 'compile', 'finishedAt'] },
    ]
  }
  return { $set: fields }
}

function owner(req) {
  return {
    projectId: req.params.Project_id,
    userId: sessionUserId(req),
  }
}

function forDesktop(req) {
  // Never let a second web login bypass phone pairing through the generic task API.
  return { ...owner(req), desktopSession: { $in: [null, desktopSession(req.sessionID)] } }
}

async function assignment(req) {
  return assignmentFor(req.query.connection, await connectionsFor(sessionUserId(req)))
}

async function activeMobileTask(task, operation) {
  if (!needsLiveDevice(task, operation)) return true
  const now = new Date()
  return Boolean(await db.agentMobileDevices.findOne({
    userId: task.userId, projectId: task.projectId, connection: task.agentConnectionId, room: task.room,
    automatic: true, leaseHash: task.leaseHash, stopped: false, pairedSession: { $type: 'string' },
    expiresAt: { $gt: now }, onlineUntil: { $gt: now },
  }, { projection: { _id: 1 } }))
}

async function visibleTasks(req, target) {
  const userId = sessionUserId(req)
  const projectIds = req.query.projects?.split(',')
  if (projectIds && (projectIds.length > 100 || projectIds.some(value => !id.safeParse(value).success))) {
    return
  }
  // A thread-bound selection should never turn up in another chat's generic inbox.
  const query = { userId, status: 'pending', room: { $exists: false }, ...target }
  if (projectIds) query.projectId = { $in: projectIds }
  const tasks = db.agentTasks.find(query, { projection: { userId: 0 } }).sort({ createdAt: -1 })
  const allowed = new Map()
  const result = []
  try {
    for await (const task of tasks) {
      if (!allowed.has(task.projectId)) {
        const canWrite = await AuthorizationManager.promises.canUserWriteProjectContent(
          userId, task.projectId
        )
        allowed.set(task.projectId, canWrite)
      }
      if (allowed.get(task.projectId)) result.push(task)
      if (result.length === 20) break
    }
  } finally {
    await tasks.close()
  }
  return result
}

export default {
  router: {
    apply(webRouter) {
      applyAgentConnections(webRouter)
      applyResearch(webRouter)
      applyMobile(webRouter)
      const path = '/project/:Project_id/agent-tasks'
      const access = [
        AuthenticationController.requireLogin(),
        AuthorizationMiddleware.ensureUserCanWriteProjectContent,
      ]

      webRouter.get('/agent-tasks', AuthenticationController.requireLogin(), route(async (req, res) => {
        if (req.query.projects !== undefined && typeof req.query.projects !== 'string') {
          return res.sendStatus(400)
        }
        const target = await assignment(req)
        if (!target) return res.sendStatus(404)
        const tasks = await visibleTasks(req, target)
        if (!tasks) return res.sendStatus(400)
        res.set('Cache-Control', 'no-store').json({ tasks })
      }))

      webRouter.post(path, ...access, route(async (req, res) => {
        const parsed = queueInput.safeParse(req.body)
        if (!parsed.success) return res.status(400).json({ error: 'Invalid PDF task' })
        const { id, connectionId, ...task } = parsed.data
        const state = await connectionsFor(sessionUserId(req))
        if (connectionId && !state.connections.some(item => item.id === connectionId)) {
          return res.status(409).json({ error: 'This agent connection is no longer available' })
        }
        const agentConnectionId = connectionId ?? state.defaultConnectionId
        if (task.room && !state.connections.some(item => item.id === connectionId && item.provider === 'codex')) {
          return res.sendStatus(409)
        }
        const createdAt = new Date()
        const saved = await db.agentTasks.updateOne(
          { _id: new ObjectId(id), ...owner(req) },
          { $setOnInsert: { ...task, language: currentLanguage(), agentConnectionId, createdAt, updatedAt: createdAt, status: 'pending' } },
          { upsert: true }
        )
        if (!saved.upsertedCount) {
          const same = await db.agentTasks.findOne({
            _id: new ObjectId(id), ...owner(req), agentConnectionId, room: task.room ?? null,
            instruction: task.instruction, selectedText: task.selectedText, intent: task.intent,
            buildId: task.buildId, points: task.points,
          }, { projection: { _id: 1 } })
          if (!same) return res.status(409).json({ error: 'Selection changed. Select it again.' })
        }
        res.status(201).json({ id })
      }))

      webRouter.get(`${path}/history`, ...access, route(async (req, res) => {
        const target = await assignment(req)
        if (!target || !id.safeParse(req.query.room).success) return res.sendStatus(404)
        const tasks = await db.agentTasks.find(
          { ...target, ...forDesktop(req), room: req.query.room, agentConnectionId: req.query.connection },
          { projection: { userId: 0, reservation: 0, desktopSession: 0, leaseHash: 0 } }
        ).sort({ updatedAt: -1 }).limit(40).toArray()
        res.set('Cache-Control', 'no-store').json({ tasks })
      }))

      webRouter.post(`${path}/:Task_id/cancel`, ...access, route(async (req, res) => {
        if (!id.safeParse(req.params.Task_id).success) return res.sendStatus(404)
        const target = req.query.connection === undefined ? {} : await assignment(req)
        if (!target) return res.sendStatus(404)
        const result = await db.agentTasks.updateOne(
          { ...forDesktop(req), ...target, _id: new ObjectId(req.params.Task_id), ...cancellableTask() },
          { $set: { status: 'cancelled', updatedAt: new Date() } }
        )
        if (!result.matchedCount) return res.status(409).json({ error: 'Task changed or has edits' })
        res.json({ status: 'cancelled' })
      }))

      webRouter.post(`${path}/:Task_id/progress`, ...access, route(async (req, res) => {
        const target = await assignment(req)
        if (!target || !id.safeParse(req.params.Task_id).success) return res.sendStatus(404)
        const parsed = progressInput.safeParse(req.body)
        if (!parsed.success) return res.status(400).json({ error: 'Invalid task update' })
        const where = { ...forDesktop(req), ...target, _id: new ObjectId(req.params.Task_id) }
        const value = parsed.data
        if (value.op === 'approve' || (value.op === 'reserve' && !value.undo)) {
          const task = await db.agentTasks.findOne(where)
          if (!await activeMobileTask(task, value.op)) return res.status(409).json({ error: 'Phone session expired' })
        }
        const update = progressUpdate(where, value)
        const result = await db.agentTasks.updateOne(where, update)
        if (!result.matchedCount) return res.status(409).json({ error: 'Task state changed' })
        res.json({ ok: true })
      }))

      webRouter.get(`${path}/:Task_id`, ...access, route(async (req, res) => {
        if (!id.safeParse(req.params.Task_id).success) return res.sendStatus(404)
        const target = req.query.connection === undefined ? {} : await assignment(req)
        if (!target) return res.sendStatus(404)
        const task = await db.agentTasks.findOne(
          { _id: new ObjectId(req.params.Task_id), ...forDesktop(req), ...target }
        )
        if (!task || !await activeMobileTask(task)) return res.sendStatus(404)
        delete task.userId
        delete task.desktopSession
        res.set('Cache-Control', 'no-store').json(task)
      }))

      webRouter.post(`${path}/:Task_id/finish`, ...access, route(async (req, res) => {
        if (!id.safeParse(req.params.Task_id).success) return res.sendStatus(404)
        const target = req.query.connection === undefined ? {} : await assignment(req)
        if (!target) return res.sendStatus(404)
        const result = await db.agentTasks.updateOne(
          { _id: new ObjectId(req.params.Task_id), ...owner(req), ...target,
            status: 'pending', reservation: { $exists: false }, room: { $exists: false } },
          { $set: { status: 'done', finishedAt: new Date(), updatedAt: new Date() } }
        )
        if (!result.matchedCount) return res.sendStatus(404)
        res.sendStatus(204)
      }))
    },
  },
}
