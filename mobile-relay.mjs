import { inLanguage, t } from './image/language.mjs'
import { randomBytes, randomInt } from 'node:crypto'
import { z } from 'zod'
import { digest, id } from './tasks.mjs'
import { replaceFromPhone } from './mobile-author.mjs'

const options = z.object({ enabled: z.boolean(), automatic: z.boolean().default(false) }).strict()

export function createRelay({ runtime, projectId, connection, room, api, currentBuild, syncBuild, locate, deliver, removeQueued }) {
  const root = '/project/' + projectId + '/mobile'
  const url = new URL(root + '?room=' + room, runtime.config.baseUrl).href
  let session
  let error = ''
  const running = new Set()

  function status() {
    const enabled = Boolean(session && session.expiresAt > Date.now())
    return { url, enabled, online: enabled && Date.now() - session.lastSeen < 30000,
      paired: enabled && session.paired,
      pairCode: enabled && !session.paired ? session.pairCode : undefined,
      automatic: enabled && session.automatic, expiresAt: session?.expiresAt ?? null, error }
  }
  function post(s, action) {
    const build = currentBuild()
    const ref = build?.buildRef && JSON.parse(Buffer.from(build.buildRef, 'base64url').toString('utf8'))
    return runtime.http.postJson(root + '/relay', {
      protocol: 2, pairHash: s.pairCode && digest(room + '/' + s.pairCode),
      action, room, connection, lease: s.lease, expiresAt: s.expiresAt, automatic: s.automatic,
      buildId: build?.buildId, userScoped: Boolean(ref?.userId),
    })
  }
  async function receive(s, taskId) {
    const agent = api(taskId)
    const signal = s.controller.signal
    signal.throwIfAborted()
    const task = await agent.get()
    return inLanguage(task.language, () => processTask(s, task, agent, signal))
  }
  async function processTask(s, task, agent, signal) {
    const taskId = task._id
    if (task.automatic !== s.automatic || task.leaseHash !== digest(s.lease)) return
    if (!task.mobile || task.room !== room || task.agentConnectionId !== connection || task.delivery ||
        task.projectId !== projectId || task.changes?.length || task.reservation) return
    const build = currentBuild()
    if (!task.wholePaper && !task.approvedAt) {
      if (task.buildId !== build?.buildId) {
        await agent.progress({ op: 'reject', reply: t('PDF 已更新，请重新选择要改的文字。', 'The PDF changed. Select the text again.') })
        return
      }
      const locations = await locate(task, build)
      await agent.progress({ op: 'locate', locations })
      task = await agent.get()
    }
    signal.throwIfAborted()
    if (!s.paired || Date.now() >= s.expiresAt) throw new Error(t('手机配对已失效。', 'Phone pairing expired.'))
    if (s.remaining <= 0) {
      await agent.progress({ op: 'reject', reply: t('本次自动处理已达 20 条上限，请回到电脑继续。', 'You reached the 20-action limit. Continue on your computer.') })
      return
    }
    s.remaining--
    if (!task.manual) {
      s.submissions.add(taskId)
      await deliver(task, signal)
      return
    }
    await agent.progress({ op: 'delivery', delivery: 'read' })
    try {
      await replaceFromPhone({
        api: agent, task, signal,
        read: filePath => runtime.documents.readFile(projectId, filePath),
      })
      if (task.intent === 'edit') await syncBuild()
    } catch (cause) {
      const current = await agent.get({ allowDone: true })
      if (current.status === 'done') return
      const message = current.changes?.length ? t('源码已更新，但编译未完成。请在电脑核对或撤回。', 'Source updated, but compilation did not finish. Review or undo the change on your computer.')
        : signal.aborted ? t('手机协作已停止，本次自动处理已中断。', 'Mobile access stopped. The automatic action was interrupted.')
        : cause.code === 'REVISION_CONFLICT' ? t('文件已有后续修改，请重新核对原文。', 'The file has changed. Check the original text again.')
        : t('本次替换未完成，请检查原文或在电脑继续。', 'The replacement did not finish. Check the original or continue on your computer.')
      await agent.progress({ op: 'reply', reply: message })
    }
  }

  function schedule(s, taskId, dispatch) {
    if (running.has(taskId)) return
    running.add(taskId)
    s.next = s.next.then(() => receive(s, taskId)).catch(async cause => {
      if (cause.code === 'TASK_CLOSED' || s.controller.signal.aborted) return
      error = t('有手机指令处理失败，请检查协作记录。', 'A mobile request failed. Check the activity history.')
      try { await api(taskId).progress({ op: 'delivery', dispatch, delivery: 'failed' }) }
      catch { error = t('任务状态已变化或连接中断，正在重新同步。', 'The task changed or the connection was lost. Syncing again.') }
    }).finally(() => running.delete(taskId))
  }

  async function poll(s) {
    if (session !== s || s.polling) return
    if (Date.now() >= s.expiresAt) return stop()
    s.polling = true
    try {
      const { tasks, paired } = await post(s, 'heartbeat')
      if (session !== s) return
      s.paired = paired
      s.lastSeen = Date.now()
      error = ''
      for (const task of s.automatic && paired ? tasks : []) {
        if (task.projectId === projectId && task.room === room && task.agentConnectionId === connection) {
          schedule(s, id.parse(task._id), task.dispatch ?? 0)
        }
      }
      if (s.submissions.size) {
        const state = await syncBuild()
        const cancelled = []
        for (const task of state.tasks) {
          if (!s.submissions.has(task.id)) continue
          if (task.status === 'cancelled') cancelled.push(task.id)
          if (task.status === 'done' || (task.intent === 'discuss' && task.reply)) s.submissions.delete(task.id)
        }
        if (cancelled.length) {
          await removeQueued(cancelled)
          for (const id of cancelled) s.submissions.delete(id)
        }
      }
    } catch (cause) {
      if (session !== s) return
      error = t('手机协作连接中断，正在重试。', 'Mobile connection interrupted. Retrying.')
      if (!s.lastSeen || [403, 404, 409].includes(cause.details?.status)) {
        await stop()
        error = cause.details?.status === 409 ? t('此会话已由其他阅读器开启，或配对已过期。', 'This chat is connected to another reader or your pairing expired.') : t('手机协作不可用，请核对账号和网络。', 'Mobile access unavailable. Check your account and network.')
      }
    } finally { s.polling = false }
  }

  async function stop() {
    const s = session
    if (!s) return
    session = undefined
    clearInterval(s.timer)
    s.controller.abort()
    error = ''
    try { await post(s, 'stop') }
    catch { error = t('电脑已停止收件。服务器未确认，设备将在 30 秒内显示离线。', 'The desktop stopped listening. The server did not confirm, so this device will appear offline in 30 seconds.') }
    if (s.submissions.size) {
      try { await removeQueued([...s.submissions]) }
      catch { error = t('已停止收件，请在 Codex 中核对未处理的队列。', 'Mobile access stopped. Check pending requests in Codex.') }
    }
  }

  async function configure(input) {
    const { enabled, automatic } = options.parse(input)
    if (!enabled) return stop()
    if (session) throw new Error(t('请先关闭现有手机协作。', 'Stop the current mobile session first.'))
    const s = session = { lease: randomBytes(16).toString('hex'), expiresAt: Date.now() + 8 * 3600000,
      pairCode: automatic ? String(randomInt(1e8)).padStart(8, '0') : undefined,
      submissions: new Set(), paired: false, lastSeen: 0, controller: new AbortController(), remaining: 20, automatic, next: Promise.resolve() }
    await poll(s)
    if (s !== session) throw new Error(error || t('手机协作已停止。', 'Mobile access stopped.'))
    s.timer = setInterval(() => poll(s), 6000)
    s.timer.unref()
  }
  return { status, configure, stop }
}
