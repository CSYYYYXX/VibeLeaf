import { currentLanguage, inLanguage, requestLanguage, t } from './language.mjs'
import AuthenticationController from '../../app/src/Features/Authentication/AuthenticationController.mjs'
import SessionManager from '../../app/src/Features/Authentication/SessionManager.mjs'
import { db, ObjectId } from '../../app/src/infrastructure/mongodb.mjs'
import { z } from 'zod'

export const connectionId = z.string().regex(/^[a-f0-9]{24}$/)

const providers = {
  codex: 'Codex',
  'claude-code': 'Claude Code',
  antigravity: 'Antigravity',
  opencode: 'OpenCode',
  other: '其他 MCP 客户端',
}

const newConnection = z.object({
  provider: z.enum(Object.keys(providers)),
  label: z.string().trim().min(1).max(80),
}).strict()

export function route(handler) {
  return (req, res, next) => {
    inLanguage(requestLanguage(req), () => handler(req, res)).catch(next)
  }
}

export function sessionUserId(req) {
  return String(SessionManager.getLoggedInUserId(req.session))
}

export async function connectionsFor(userId) {
  const account = await db.agentConnections.findOne({ _id: userId })
  return {
    defaultConnectionId: account?.defaultConnectionId ?? null,
    connections: account?.connections ?? [],
  }
}

export function applyAgentConnections(webRouter) {
  const login = AuthenticationController.requireLogin()
  const page = '/user/agent-connections'

  webRouter.get(page, login, route(async (req, res) => {
    const state = await connectionsFor(sessionUserId(req))
    res.set('Cache-Control', 'no-store').render('user/agent-connections', {
      title: 'VibeLeaf',
      en: currentLanguage() === 'en',
      t,
      providers: { ...providers, other: t(providers.other, 'Other MCP client') },
      ...state,
    })
  }))

  webRouter.get(`${page}/state`, login, route(async (req, res) => {
    const state = await connectionsFor(sessionUserId(req))
    res.set('Cache-Control', 'no-store').json(state)
  }))

  webRouter.get(`${page}/download`, login, (_req, res) => {
    res.download('/opt/vibeleaf/vibeleaf-connector.tar.gz')
  })

  webRouter.get(`${page}/source`, login, (_req, res) => {
    res.download('/opt/vibeleaf/vibeleaf-source.tar.gz')
  })

  webRouter.post(`${page}/connect`, login, route(async (req, res) => {
    const input = newConnection.safeParse(req.body)
    if (!input.success) return res.status(400).json({ error: 'Invalid agent connection' })
    const userId = sessionUserId(req)
    const connection = {
      id: new ObjectId().toString(),
      ...input.data,
      createdAt: new Date(),
    }
    const account = await db.agentConnections.findOneAndUpdate(
      { _id: userId },
      [{
        $set: {
          connections: {
            $concatArrays: [{ $ifNull: ['$connections', []] }, [{ $literal: connection }]],
          },
          defaultConnectionId: { $ifNull: ['$defaultConnectionId', connection.id] },
        },
      }],
      { upsert: true, returnDocument: 'after' }
    )
    res.status(201).json({
      connection,
      defaultConnectionId: account.defaultConnectionId,
      account: SessionManager.getSessionUser(req.session).email,
    })
  }))

  webRouter.post(`${page}/update`, login, route(async (req, res) => {
    const parsed = connectionId.safeParse(req.body.connection)
    if (!parsed.success) return res.sendStatus(400)
    const id = parsed.data
    const membership = { _id: sessionUserId(req), 'connections.id': id }
    let result
    if (req.body.action === 'default') {
      result = await db.agentConnections.updateOne(membership, {
        $set: { defaultConnectionId: id },
      })
    } else if (req.body.action === 'disconnect') {
      result = await db.agentConnections.updateOne(membership, [
        {
          $set: {
            connections: {
              $filter: { input: '$connections', as: 'connection', cond: { $ne: ['$$connection.id', id] } },
            },
          },
        },
        {
          $set: {
            defaultConnectionId: {
              $cond: [
                { $eq: ['$defaultConnectionId', id] },
                { $ifNull: [{ $arrayElemAt: ['$connections.id', 0] }, null] },
                '$defaultConnectionId',
              ],
            },
          },
        },
      ])
    } else {
      return res.sendStatus(400)
    }
    if (!result.matchedCount) return res.sendStatus(404)
    res.redirect(303, page)
  }))
}
