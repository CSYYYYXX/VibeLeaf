import { t } from '../language.mjs'
import { readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import AuthenticationController from '../../../app/src/Features/Authentication/AuthenticationController.mjs'
import AuthorizationMiddleware from '../../../app/src/Features/Authorization/AuthorizationMiddleware.mjs'
import { db, ObjectId } from '../../../app/src/infrastructure/mongodb.mjs'
import { route, sessionUserId } from '../agent-connections.mjs'
import { plugins } from './registry.mjs'
import { applyCommand, command, InputError, jobsFor } from './model.mjs'
import { configuration, startReminders } from './delivery.mjs'

const delivery = configuration()
const load = file => readFileSync(new URL(file, import.meta.url), 'utf8')
const page = load('./index.html')

async function getContext(projectId, me) {
  if (!/^[a-f0-9]{24}$/.test(projectId)) return
  const project = await db.projects.findOne({ _id: new ObjectId(projectId) }, {
    projection: { owner_ref: 1, collaberator_refs: 1, name: 1, trashed: 1 },
  })
  if (!project?.owner_ref) return
  const ownerId = String(project.owner_ref)
  if (project.trashed?.some(user => String(user) === ownerId)) return
  const ids = [project.owner_ref, ...(project.collaberator_refs || [])]
  if (me && !ids.some(id => String(id) === me)) return
  const users = await db.users.find({ _id: { $in: ids } }, {
    projection: { first_name: 1, last_name: 1, email: 1 },
  }).toArray()
  const members = users.map(user => {
    const id = String(user._id)
    const name = [user.first_name, user.last_name].filter(Boolean).join(' ').trim()
    const label = name || (id === ownerId ? t('项目所有者', 'Project owner') : t('作者 ', 'Author ') + id.slice(-5))
    return { id, label, email: user.email }
  })
  return {
    me, owner: ownerId === me, ownerId,
    project: { id: projectId, title: project.name },
    members,
    channels: { email: !!delivery[projectId]?.email, feishu: !!delivery[projectId]?.feishu },
  }
}

async function publicState(workspace, context) {
  const { me, owner, project, members, channels } = context
  const { version, entries, disabled, jobs } = workspace
  const receipts = jobs.length ? await db.researchReminders.find({
    projectId: project.id, _id: { $in: jobs.map(job => job.id) },
  }, { projection: { status: 1, deliveredAt: 1 } }).toArray() : []
  return {
    version, project, me, owner, channels, plugins, disabled, entries,
    members: members.map(({ id, label }) => ({ id, label })),
    receipts: jobs.map(job => {
      const receipt = receipts.find(record => record._id === job.id)
      return {
        entryId: job.entryId,
        channel: job.channel,
        status: receipt?.status || (job.until <= Date.now() ? 'expired' : 'scheduled'),
        deliveredAt: receipt?.deliveredAt,
      }
    }),
  }
}

const conflict = res => res.status(409).json({ error: t('共同作者已更新项目。刷新后再提交你的修改。', 'A coauthor updated this project. Refresh before saving your changes.') })

export default function applyResearch(webRouter) {
  const path = '/project/:Project_id/research'
  const access = [
    AuthenticationController.requireLogin(),
    AuthorizationMiddleware.ensureUserCanWriteProjectContent,
  ]
  for (const [file, type] of [['app.mjs', 'text/javascript'], ['style.css', 'text/css']]) {
    const source = load('./' + file)
    webRouter.get('/research-assets/' + file, (_req, res) => res.type(type).send(source))
  }
  function authorized(handler) {
    return route(async (req, res) => {
      res.set('Cache-Control', 'no-store')
      const context = await getContext(req.params.Project_id, sessionUserId(req))
      if (!context) return res.sendStatus(403)
      await handler(req, res, context)
    })
  }
  webRouter.get(path, ...access, authorized(async (req, res) => {
    const token = res.locals.csrfToken || (typeof req.csrfToken === 'function' ? req.csrfToken() : '')
    const safe = String(token).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')
    // This HTML page bypasses Overleaf's res.render hook for Pug views.
    const nonce = randomBytes(16).toString('base64')
    res.set('Content-Security-Policy', [
      "default-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'none'",
      "script-src 'nonce-" + nonce + "' 'strict-dynamic'", "style-src 'self'", "connect-src 'self'", "img-src 'self'",
    ].join('; '))
    const html = page.replace('<!-- RESEARCH_CSRF -->', () => '<meta name="ol-csrfToken" content="' + safe + '">')
    res.type('html').send(html.replace('<script ', () => '<script nonce="' + nonce + '" '))
  }))

  async function state(req, res, context) {
    const _id = context.project.id
    const workspace = await db.researchWorkspace.findOne({ _id }) ||
      { _id, version: 0, disabled: [], entries: [], jobs: [] }
    if (req.method === 'GET') return res.json(await publicState(workspace, context))
    const parsed = command.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: t('请检查填写内容和时间格式。', 'Check the fields and date format.') })
    if (parsed.data.version !== workspace.version) return conflict(res)
    try {
      const change = applyCommand(workspace, parsed.data, context)
      if (change.preview) return res.json(change)
      const next = { _id, ...change, version: workspace.version + 1 }
      next.jobs = jobsFor(next)
      const result = await db.researchWorkspace.replaceOne(
        { _id, version: workspace.version }, next, { upsert: workspace.version === 0 }
      )
      if (!result.matchedCount && !result.upsertedCount) return conflict(res)
      res.json(await publicState(next, context))
    } catch (error) {
      if (error instanceof InputError) return res.status(400).json({ error: error.message })
      if (error.code === 11000) return conflict(res)
      throw error
    }
  }
  webRouter.get(path + '/state', ...access, authorized(state))
  webRouter.post(path + '/state', ...access, authorized(state))
  startReminders(db, delivery, getContext)
}
