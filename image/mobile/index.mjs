import { currentLanguage, t } from '../language.mjs'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import AuthenticationController from '../../../app/src/Features/Authentication/AuthenticationController.mjs'
import AuthorizationManager from '../../../app/src/Features/Authorization/AuthorizationManager.mjs'
import AuthorizationMiddleware from '../../../app/src/Features/Authorization/AuthorizationMiddleware.mjs'
import { db, ObjectId } from '../../../app/src/infrastructure/mongodb.mjs'
import { connectionsFor, route, sessionUserId } from '../agent-connections.mjs'
import { cancellableTask } from '../task-policy.mjs'
import { progressUpdate } from '../index.mjs'
import {
  claimTasks, codexConnections, command, Conflict, desktopSession, deviceKey, history, id,
  pair, paired, phoneSession, publicDevice, relay, submit, updateDevice,
} from './model.mjs'

const load = file => readFileSync(new URL(file, import.meta.url), 'utf8')
const page = load('./index.html')
const assets = '/paper-mobile-static/'
const escape = input => String(input).replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  .replaceAll('<', '&lt;').replaceAll('>', '&gt;')

function serveAssets(router) {
  for (const [file, type] of [['app.mjs', 'text/javascript'], ['style.css', 'text/css']]) {
    const body = load('./' + file)
    router.get(assets + file, (_req, res) => res.type(type).send(body))
  }
  function pdfAsset(req, res) {
    const { folder, name } = req.params
    if (folder === undefined) {
      if (!['pdf.mjs', 'pdf.worker.mjs'].includes(name)) return res.sendStatus(404)
    } else if (!['cmaps', 'standard_fonts', 'wasm'].includes(folder) ||
        !/^[A-Za-z0-9_-]+\.[A-Za-z0-9]+$/.test(name)) return res.sendStatus(404)
    if (name.endsWith('.mjs')) res.type('text/javascript')
    if (name.endsWith('.wasm')) res.type('application/wasm')
    res.set('Cache-Control', 'public, max-age=3600')
    res.sendFile((folder ? folder + '/' : '') + name, { root: '/opt/paper-pdfjs' })
  }
  router.get(assets + 'pdfjs/:name', pdfAsset)
  router.get(assets + 'pdfjs/:folder/:name', pdfAsset)
}

function reader(req, res) {
  const token = res.locals.csrfToken || (typeof req.csrfToken === 'function' ? req.csrfToken() : '')
  const nonce = randomBytes(16).toString('base64')
  res.set('Content-Security-Policy', [
    "default-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'none'",
    "script-src 'self' 'nonce-" + nonce + "' 'wasm-unsafe-eval'", "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'", "font-src 'self' blob: data:", "img-src 'self' blob: data:",
    "connect-src 'self' blob:",
  ].join('; '))
  const html = page.replace('<!-- MOBILE_CSRF -->', () => '<meta name="ol-csrfToken" content="' + escape(token) + '">')
  res.type('html').send(html.replace('<script ', () => '<script nonce="' + nonce + '" '))
}

async function titleFor(projectId) {
  const project = await db.projects.findOne({ _id: new ObjectId(projectId) }, { projection: { name: 1 } })
  return project?.name
}

async function landing(req, res) {
  const userId = sessionUserId(req)
  const labels = codexConnections((await connectionsFor(userId)).connections)
  const now = Date.now()
  const devices = await db.agentMobileDevices.find({
    userId, connection: { $in: [...labels.keys()] }, onlineUntil: { $gt: new Date(now) },
  }).sort({ heartbeatAt: -1 }).toArray()
  const titles = new Map()
  const links = []
  for (const device of devices) {
    const { projectId, room } = device
    const entry = publicDevice(device, labels, now)
    if (!entry?.online || !id.safeParse(projectId).success || !id.safeParse(room).success) continue
    if (!titles.has(projectId)) {
      const canWrite = await AuthorizationManager.promises.canUserWriteProjectContent(userId, projectId)
      titles.set(projectId, canWrite && await titleFor(projectId))
    }
    if (!titles.get(projectId)) continue
    links.push('<li><a class="device" href="/project/' + projectId + '/mobile?room=' + room + '">' +
      '<span><strong dir="auto">' + escape(titles.get(projectId)) + '</strong><small>' + escape(entry.label) +
      '</small></span><b>' + t('进入', 'Open') + ' <span aria-hidden="true">→</span></b></a></li>')
  }
  const nonce = randomBytes(16).toString('base64')
  res.set('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; img-src 'self'; style-src 'nonce-" + nonce + "'; script-src 'nonce-" + nonce + "' 'strict-dynamic'")
  res.set('Cache-Control', 'no-store').type('html').send(`<!doctype html>
<html lang="${currentLanguage()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer"><title>${t('手机协作', 'Mobile reader')} · VibeLeaf</title>
<link rel="icon" href="/vibeleaf.svg" type="image/svg+xml"><meta name="theme-color" content="#fafaf7">
<style nonce="${nonce}">
:root{color-scheme:light;--green:#164e3a;--line:#e3e6df;--muted:#5d695f}
body{margin:0;background:#fafaf7;color:#1d2823;font:16px/1.6 system-ui,"PingFang SC","Microsoft YaHei",sans-serif}
header{background:white;border-bottom:1px solid var(--line);padding-top:env(safe-area-inset-top)}
nav,main{max-width:40rem;margin:auto;padding-inline:max(20px,env(safe-area-inset-left)) max(20px,env(safe-area-inset-right))}
nav,.heading,.device{display:flex;align-items:center;justify-content:space-between;gap:14px}
nav{min-height:54px;font-size:14px;color:var(--muted)}
.brand{display:flex;align-items:center;gap:7px;color:var(--green);font:600 20px/1.2 Georgia,serif;letter-spacing:-.035em}
main{padding-block:clamp(28px,6vh,52px) max(36px,env(safe-area-inset-bottom))}
h1{margin:0;font:650 clamp(26px,5vw,32px)/1.35 "Songti SC","Noto Serif CJK SC",serif}
a{display:inline-flex;align-items:center;gap:7px;min-height:44px;color:var(--green);font-size:14px;text-decoration:none;font-weight:540}
a:focus-visible{outline:2px solid var(--green);outline-offset:4px}
a:hover,a:active{text-decoration:underline;text-underline-offset:4px}
svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.heading a,b{white-space:nowrap}
ul{list-style:none;padding:0;margin:0}
li,section{border-bottom:1px solid var(--line)}
.device{padding:19px 0}
.device:hover,.device:active{text-decoration:none;background:#edf3ee}
.device strong{display:block;color:#1d2823;font-size:17px;line-height:1.5;overflow-wrap:anywhere;font-weight:600}
.device>span{min-width:0}
small{display:block;overflow-wrap:anywhere;font-size:14px;color:var(--muted);font-weight:400;margin-top:5px}
small::before{content:"";display:inline-block;width:7px;height:7px;margin:0 7px 2px 0;border-radius:50%;background:var(--green)}
b{font-weight:540}
h2{font-size:14px;font-weight:500;color:var(--muted);margin:22px 0 0;padding-bottom:10px;border-bottom:1px solid var(--line)}
section{margin-top:22px;padding:22px 0;border-top:1px solid var(--line)}
section p{color:var(--muted);margin:8px 0 0;font-size:15px;line-height:1.8}
nav button{margin-inline-start:auto;background:none;border:none;cursor:pointer;font:inherit;color:var(--green);min-height:44px}
@media(max-width:390px){nav{gap:8px}.heading{flex-wrap:wrap}}
</style>
<script type="module" nonce="${nonce}">import { bindLanguage } from '/vibeleaf-locale.mjs'
bindLanguage()</script>
</head><body>
<header><nav aria-label="${t('项目导航', 'Project navigation')}"><span class="brand"><img src="/vibeleaf.svg" width="25" height="25" alt="">VibeLeaf</span>
<button type="button" data-vl-language>${t('EN', '中文')}</button>
<a href="/project">${t('我的项目', 'Projects')} <span aria-hidden="true">→</span></a></nav></header>
<main>
<div class="heading"><h1>${t('手机协作', 'Mobile reader')}</h1><a href="/mobile">
<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M16.5 8a6.7 6.7 0 1 0 0 4m0-8v4h-4"/></svg>${t('刷新设备', 'Refresh')}</a></div>
${links.length ? '<h2>' + t('在线会话', 'Online sessions') + ' · ' + links.length + '</h2><ul>' + links.join('') + '</ul>' :
  '<section><strong>' + t('暂无在线会话', 'No sessions online') + '</strong><p>' +
  t('在电脑上用 Codex 打开论文，在阅读器中开启「手机协作」。确认两端登录同一账号，再点「刷新设备」。',
    'Open a paper in Codex on your computer and enable mobile access in the reader. Sign in to the same account on both devices, then refresh this page.') +
  '</p></section>'}
</main></body></html>`)
}

export default function applyMobile(webRouter) {
  const path = '/project/:Project_id/mobile'
  const login = AuthenticationController.requireLogin()
  const access = [login, AuthorizationMiddleware.ensureUserCanWriteProjectContent]
  serveAssets(webRouter)
  webRouter.get('/mobile', login, route(landing))
  webRouter.get(path, ...access, (req, res) => {
    res.set('Cache-Control', 'no-store')
    reader(req, res)
  })

  function authorized(handler) {
    return route(async (req, res) => {
      res.set('Cache-Control', 'no-store')
      const owner = { userId: sessionUserId(req), projectId: req.params.Project_id }
      if (!id.safeParse(owner.projectId).success || !id.safeParse(owner.userId).success) return res.sendStatus(403)
      const labels = codexConnections((await connectionsFor(owner.userId)).connections)
      try {
        await handler(req, res, owner, labels)
      } catch (error) {
        if (error instanceof Conflict) return res.status(409).json({ error: error.message })
        throw error
      }
    })
  }

  webRouter.get(path + '/state', ...access, authorized(async (req, res, owner, labels) => {
    const selected = id.optional().safeParse(req.query.room)
    if (!selected.success) return res.status(400).json({ error: t('会话编号有误。', 'Invalid session ID.') })
    const [title, records] = await Promise.all([
      titleFor(owner.projectId),
      db.agentMobileDevices.find({ ...owner, connection: { $in: [...labels.keys()] } })
        .sort({ heartbeatAt: -1 }).toArray(),
    ])
    if (!title) return res.status(404).json({ error: t('找不到论文。', 'Paper not found.') })
    const now = Date.now()
    const devices = records.map(record => publicDevice(record, labels, now, phoneSession(record, req.sessionID)))
    const room = selected.data ?? devices.find(item => item.online)?.room ?? devices[0]?.room
    const device = records.find(record => record.room === room)
    const visible = device && (!device.automatic || paired(device, phoneSession(device, req.sessionID)))
    const tasks = visible ? await history(db.agentTasks, owner, device) : []
    res.json({ title, devices, room: device?.room ?? null, tasks })
  }))

  webRouter.post(path + '/state', ...access, authorized(async (req, res, owner, labels) => {
    const parsed = command.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: t('请检查指令、选区和会话编号。', 'Check the instruction, selection and session ID.') })
    const value = parsed.data
    const device = await db.agentMobileDevices.findOne({ ...owner, _id: deviceKey(owner, value.room) })
    if (!device || !labels.has(device.connection)) throw new Conflict(t('未找到配对的电脑，请重新连接。', 'Paired computer not found. Connect again.'))
    const session = phoneSession(device, req.sessionID)
    if (value.action === 'pair') {
      await pair(db.agentMobileDevices, device, session, value.code, Date.now())
    } else {
      if (device.automatic && !paired(device, session)) throw new Conflict(t('请先输入电脑阅读器上的配对码。', 'Enter the pairing code shown on your computer first.'))
      await submit(db.agentTasks, owner, device, new ObjectId(value.id), value, progressUpdate, Date.now())
    }
    res.json({ ok: true })
  }))

  webRouter.post(path + '/relay', ...access, authorized(async (req, res, owner, labels) => {
    const parsed = relay.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: t('设备信息有误。', 'Invalid device details.') })
    const value = parsed.data
    if (!labels.has(value.connection)) throw new Conflict(t('请重新连接本账号的 Codex。', 'Reconnect Codex for this account.'))
    const now = Date.now()
    value.desktopSession = desktopSession(req.sessionID)
    const device = await updateDevice(db.agentMobileDevices, owner, value, now)
    if (value.action === 'stop' && value.automatic) {
      await db.agentTasks.updateMany({
        ...owner, mobile: true, automatic: true, room: value.room, agentConnectionId: value.connection,
        leaseHash: createHash('sha256').update(value.lease).digest('hex'), ...cancellableTask(),
      }, { $set: { status: 'cancelled', updatedAt: new Date(now) } })
    }
    const active = device && (!device.automatic || device.pairedSession)
    const tasks = active ? await claimTasks(db.agentTasks, owner, device, now) : []
    res.json({ ok: true, tasks, paired: Boolean(device?.pairedSession) })
  }))
}
