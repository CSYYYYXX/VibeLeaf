import { getDocument, GlobalWorkerOptions, TextLayer } from '/pdfjs/pdf.mjs'
import { en, locale, t, translatePage, bindLanguage } from '/vibeleaf-locale.mjs'

translatePage({
  '手机协作': 'Mobile',
  '源码': 'Source',
  '论文阅读 · VibeLeaf': 'Reader · VibeLeaf',
  '返回我的论文': 'Back to my papers',
  '论文阅读': 'Reader',
  '打开源码': 'Open source',
  '在 Overleaf 打开源码': 'Open source in Overleaf',
  '手机': 'Mobile',
  '关闭手机协作面板': 'Close mobile panel',
  '手机指令处理方式': 'How to handle mobile requests',
  '仅收集待办': 'Collect only',
  '原会话自动处理': 'Auto in this chat',
  '手机端网址': 'Mobile link',
  '复制': 'Copy',
  '手机打开网址，登录同一 Overleaf 账号。': 'Open the link on your phone and sign in to the same Overleaf account.',
  '在手机输入': 'Enter on phone',
  '协作范围与限制': 'Access and limits',
  '只连接这篇论文。沿用当前会话的上下文和工具权限。若 Codex 要求审批，请在电脑确认。': 'Access is limited to this paper. Codex uses this chat’s context and tool permissions. Approve any prompts on your computer.',
  '每次开启 8 小时，自动处理最多 20 次。手机上用「自己改」替换纯文本时不调用模型。': 'Each 8-hour session allows up to 20 automatic requests. Manual text replacements on your phone don’t use the model.',
  '当前使用 HTTP 明文传输，请仅在可信网络中使用。': 'HTTP is unencrypted. Use only on a trusted network.',
  '开启 8 小时': 'Start for 8 hours',
  '请保持电脑唤醒，勿关闭 Codex 和本机阅读器。': 'Keep this computer awake with Codex and the reader open.',
  '投稿与协作': 'Submissions',
  '投稿': 'Submit',
  '重新编译': 'Recompile',
  '阅读工具': 'Reading tools',
  '连接中': 'Connecting',
  '翻页与缩放': 'Pages and zoom',
  '上一页': 'Previous page',
  '跳到第几页': 'Go to page',
  '下一页': 'Next page',
  '缩小': 'Zoom out',
  '适应宽度': 'Fit to width',
  '适宽': 'Fit',
  '放大': 'Zoom in',
  '协作记录': 'History',
  '记录': 'History',
  '编译报告': 'Build report',
  '论文 PDF': 'Paper PDF',
  '正在打开论文…': 'Opening paper…',
  '关闭协作记录': 'Close history',
  '本机会话': 'Local chat',
  '选中文字，讨论或修改': 'Select text to discuss or edit',
  '继续草稿': 'Resume draft',
  '发送 PDF 选区给 Codex': 'Send PDF selection to Codex',
  '批注': 'Note',
  '丢弃草稿': 'Discard draft',
  '收起批注': 'Minimize note',
  '收起批注 (Esc)': 'Minimize note (Esc)',
  '给 Codex 留言': 'Message Codex',
  '想讨论什么？可以只发送选区': 'Ask a question or send just the selection',
  '处理方式': 'Request type',
  '讨论': 'Discuss',
  '直接修改': 'Edit',
  '发送给 Codex': 'Send to Codex',
})

document.querySelector('[data-vl-language]').addEventListener('click', event => {
  if (sending || mobileAction || compiling || taskAction) {
    event.preventDefault()
    toast(t('请等待当前操作完成。', 'Wait for the current action to finish.'))
  }
})
bindLanguage()

const pageLabel = page => t('第 ' + page + ' 页', 'Page ' + page)

GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.mjs'
const byId = id => document.getElementById(id)
const viewer = byId('viewer')
const paper = byId('paper')
const composer = byId('selection')
const instruction = byId('instruction')
const resume = byId('resume')
const deleteNote = byId('delete-note')
const noteInfo = byId('note-info')
const historyPanel = byId('history')
const diagnostics = byId('diagnostics')
const mobilePanel = byId('mobile')
const mobileToggle = byId('mobile-toggle')
const mobileSwitch = byId('mobile-switch')
const mobileAutomatic = byId('mobile-automatic')
const pageInput = byId('page')
let state
let activeBuild
let pdfJob
let sheets = []
let currentPage = 1
let zoom = 'fit'
let draft
let sending = false
let taskAction = false
let mobileAction
let compiling = false
let toastTimer
let messageKey
let taskKey
let positionKey
let refreshing
let renderObserver

function element(tag, content, className) {
  const node = document.createElement(tag)
  if (content !== undefined) node.textContent = content
  if (className) node.className = className
  return node
}

function toast(message) {
  const status = byId('toast')
  clearTimeout(toastTimer)
  status.textContent = message
  status.hidden = false
  toastTimer = setTimeout(() => { status.hidden = true }, 4000)
}

async function request(path, body) {
  const options = { cache: 'no-store' }
  if (body) {
    options.method = 'POST'
    options.headers = { 'Content-Type': 'application/json', 'X-Paper-Request': '1' }
    if (!state?.projectId) throw new Error(t('请等待论文加载完成。', 'Wait for the paper to load.'))
    options.headers['X-Paper-Project'] = state.projectId
    options.body = JSON.stringify(body)
  }
  const response = await fetch('/api/' + path, options)
  const data = await response.json()
  if (!response.ok || data.error) throw new Error(data.error || t('请求失败，请重试。', 'Request failed. Try again.'))
  return data
}

function togglePanel(id, open) {
  const panel = byId(id)
  const trigger = byId(id === 'diagnostics' ? 'build' : id + '-toggle')
  if (open && !composer.hidden && !sending) collapseNote()
  const returnFocus = !open && panel.contains(document.activeElement)
  panel.hidden = !open
  trigger.setAttribute('aria-expanded', String(open))
  if (id === 'history' && open) {
    byId('count').classList.remove('unread')
    byId('history-close').focus({ preventScroll: true })
  }
  if (id === 'mobile' && open) byId('mobile-close').focus({ preventScroll: true })
  if (returnFocus) trigger.focus({ preventScroll: true })
  if (id === 'diagnostics') panel.style.top = (trigger.getBoundingClientRect().bottom + 4) + 'px'
}

function explainMode() {
  byId('mobile-explain').textContent = mobileAutomatic.checked
    ? t('当前会话空闲后自动处理，消耗 Codex 额度。8 小时内最多 20 次。', 'Requests run when this chat is idle and count toward your Codex usage. Up to 20 requests in 8 hours.')
    : t('指令保存在「记录」。回到电脑后，点击「发到会话」再处理。', 'Requests stay in History until you click “Send to chat” on this computer.')
}

byId('mobile-mode').addEventListener('change', explainMode)

function renderMobile(connected = true) {
  const mobile = state?.mobile
  mobileToggle.hidden = !mobile
  if (!mobile) {
    togglePanel('mobile', false)
    return
  }
  const { enabled, online, expiresAt, url, error } = mobile
  const minutes = expiresAt ? Math.ceil((expiresAt - Date.now()) / 60000) : null
  const expired = minutes !== null && minutes <= 0
  const mode = !connected ? 'offline' : !enabled || expired ? 'off' : online ? 'online' : 'offline'
  let status = !connected ? t('状态待确认', 'Checking status')
    : expired ? t('已到期', 'Expired')
    : !enabled ? t('未开启', 'Off')
    : online ? t('电脑在线', 'Computer online') : t('电脑离线', 'Computer offline')
  if (mode === 'online' && mobile.automatic) status = mobile.paired ? t('手机已配对', 'Phone paired') : t('等待配对', 'Waiting for pairing')
  mobileToggle.dataset.state = mobilePanel.dataset.state = mode
  mobileToggle.title = t('手机协作 · ', 'Mobile · ') + status
  if (byId('mobile-status').textContent !== status) byId('mobile-status').textContent = status
  const hours = Math.floor(minutes / 60)
  byId('mobile-remaining').textContent = enabled && minutes > 0
    ? t('剩余 ', '') + (hours ? hours + t(' 小时 ', 'h ') : '')
      + (minutes % 60 ? minutes % 60 + t(' 分钟', 'm ') : '') + t('', 'left') : ''
  mobileSwitch.disabled = Boolean(mobileAction) || (!connected && !enabled)
  mobileSwitch.textContent = mobileAction || (enabled ? t('停止协作', 'Stop sharing') : t('开启 8 小时', 'Start for 8 hours'))
  mobileSwitch.classList.toggle('primary', !enabled)
  byId('mobile-mode').disabled = enabled || Boolean(mobileAction)
  if (enabled) byId(mobile.automatic ? 'mobile-automatic' : 'mobile-queue').checked = true
  explainMode()
  const code = enabled && !expired && connected && mobile.automatic && !mobile.paired && /^\d{8}$/.test(mobile.pairCode)
    ? mobile.pairCode : ''
  byId('pair-code').hidden = !code
  if (byId('code').textContent !== code) byId('code').textContent = code
  byId('mobile-error').hidden = !error
  byId('mobile-error').textContent = error || ''
  const address = /^https?:\/\//i.test(url) ? url : ''
  const link = byId('mobile-url')
  if (link.textContent !== address) {
    link.textContent = address
    link.href = address
  }
  byId('mobile-address').hidden = !enabled || !address
  byId('mobile-http').hidden = !/^http:\/\//i.test(address)
}

function renderSummary(summary) {
  const key = JSON.stringify(summary)
  if (messageKey === key && key) return
  messageKey = key
  const warnings = summary?.warnings || []
  const refs = summary?.undefinedReferences || []
  const citations = summary?.undefinedCitations || []
  const hasIssues = summary?.warningCount || warnings.length || refs.length || citations.length
  const mode = !summary ? 'waiting' : !summary.builtCleanly ? 'failed' : hasIssues ? 'warning' : 'clean'
  const label = { waiting: t('准备中', 'Preparing'), failed: t('编译异常', 'Build failed'), warning: t('有警告', 'Warnings'), clean: t('编译通过', 'Compiled') }[mode]
  byId('build').dataset.status = mode
  byId('build-label').textContent = label
  byId('build').setAttribute('aria-label', label + t('，查看编译报告', ', view build report'))
  diagnostics.replaceChildren(element('h2', t('编译报告 · ', 'Build report · ') + label))
  for (const [kind, items] of [
    [t('错误', 'Errors'), summary?.errors],
    [t('未定义的引用', 'Undefined references'), refs],
    [t('未找到的文献', 'Missing citations'), citations],
    [t('警告', 'Warnings'), warnings],
  ]) {
    for (const item of items || []) {
      const location = [item.file, item.line].filter(Boolean).join(':')
      diagnostics.append(element('p', [kind, location, item.message ?? item].filter(Boolean).join(' · ')))
    }
  }
  if (mode === 'clean') diagnostics.append(element('p', t('无错误或警告。', 'No errors or warnings.')))
  if (mode === 'failed' && state.buildId) diagnostics.append(element('p', t('当前显示上次可用的 PDF。', 'Showing the last available PDF.')))
  if (mode === 'failed' && mobilePanel.hidden) togglePanel('diagnostics', true)
}

function taskStatus(task) {
  if (task.status === 'cancelled') return t('已取消', 'Canceled')
  if (task.status === 'done') return task.lastUndo ? t('已撤回修改', 'Changes undone') : t('已完成', 'Complete')
  if (task.lastUndo) return t('已撤回，等待编译', 'Undone · awaiting build')
  if (task.delivery === 'failed') return t('投递失败', 'Delivery failed')
  if (task.delivery === 'waiting') {
    return task.mobile && task.automatic === false
      ? t('待电脑确认', 'Awaiting desktop approval')
      : t('等待当前会话空闲', 'Waiting for this chat to be idle')
  }
  if (task.delivery === 'queued') return t('会话队列已收件', 'Queued in chat')
  if (task.changes?.length) return t('已修改，等待编译', 'Edited · awaiting build')
  if (task.approved) {
    return task.delivery === 'read' ? t('修改请求已读取', 'Edit request read') : t('正在提交修改请求', 'Sending edit request')
  }
  if (task.reply) return t('已回复', 'Replied')
  if (task.delivery === 'read') return t('Codex 已读取', 'Read by Codex')
  return t('等待投递', 'Pending delivery')
}

function actionButton(label, name, id) {
  const button = element('button', label)
  button.dataset.action = name
  button.dataset.id = id
  return button
}

function renderTasks(tasks) {
  const key = JSON.stringify(tasks)
  if (taskKey === key) return
  taskKey = key
  const list = byId('tasks')
  byId('count').textContent = tasks.length ? String(tasks.length) : ''
  const opened = new Set(Array.from(list.querySelectorAll('details[open]'), node => node.dataset.change))
  const fragment = document.createDocumentFragment()
  if (!tasks.length) fragment.append(element('p', t('在论文中选中文字，发送后可在这里查看进度与修改。', 'Select text in the paper and send a note. Replies and edits will appear here.'), 'empty'))
  for (const task of tasks) {
    const article = element('article')
    const meta = element('div', undefined, 'meta')
    const label = element('span', taskStatus(task), 'label')
    if (task.delivery === 'failed') label.classList.add('error')
    if (task.mobile) meta.append(element('span', task.wholePaper ? t('手机 · 全文', 'Mobile · full paper') : t('手机', 'Mobile'), 'mobile-origin'))
    meta.append(label)
    if (task.createdAt) {
      const date = new Date(task.createdAt)
      meta.append(element('time', date.toLocaleString(locale, {
        month: en ? 'short' : 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
      })))
    }
    article.append(meta)
    const point = task.points?.[0]
    if (!task.wholePaper && point) {
      const source = task.locations?.[0]
      const location = element('button', pageLabel(point.page) + (source ? ' · ' + source.file + ':' + source.line : ''), 'location')
      location.title = t('定位到 PDF 选区', 'Go to selection in PDF')
      location.addEventListener('click', () => {
        if (matchMedia('(max-width: 850px)').matches) togglePanel('history', false)
        jumpTo(point.page, point)
      })
      article.append(location)
    }
    if (!task.wholePaper && task.selectedText) article.append(element('blockquote', task.selectedText))
    if (task.instruction) article.append(element('p', task.instruction))
    if (task.reply) article.append(element('p', task.reply, 'reply'))
    for (const [index, change] of (task.changes || []).entries()) {
      const details = element('details')
      details.dataset.change = task.id + '-' + index
      details.open = opened.has(details.dataset.change)
      details.append(element('summary', t('查看修改 · ', 'Changes · ') + change.filePath),
        element('pre', '− ' + change.oldText, 'old'), element('pre', '+ ' + change.newText, 'new'))
      article.append(details)
    }
    const actions = element('div', undefined, 'task-buttons')
    if (task.canUndo) actions.append(actionButton(t('撤回修改', 'Undo changes'), 'undo', task.id))
    if (task.status === 'pending' && !task.lastUndo) {
      if (task.delivery === 'failed' && !task.manual && !task.changes?.length) actions.append(actionButton(t('重新投递', 'Retry'), 'retry', task.id))
      if (task.delivery === 'waiting' && task.mobile && task.automatic === false && !task.manual && !task.changes?.length) {
        actions.append(actionButton(t('发到会话', 'Send to chat'), 'retry', task.id))
      }
      if (!task.changes?.length) {
        if (!task.wholePaper && !task.approved && !task.manual && task.intent === 'discuss' && task.reply && task.delivery === 'read' && task.canApply !== false) {
          const approve = actionButton(t('按建议修改', 'Apply suggestion'), 'approve', task.id)
          approve.dataset.reply = task.reply
          actions.append(approve)
        }
        const cancel = actionButton(t('取消待办', 'Cancel'), 'cancel', task.id)
        cancel.disabled = task.delivery === 'sending'
        actions.append(cancel)
      }
    }
    if (actions.childElementCount) article.append(actions)
    fragment.append(article)
  }
  list.replaceChildren(fragment)
}

function readingPosition() {
  const sheet = sheets[currentPage - 1]?.node
  if (!sheet) return { page: 1, fraction: 0, left: 0 }
  return {
    page: currentPage,
    fraction: Math.max(0, (viewer.scrollTop - sheet.offsetTop) / sheet.offsetHeight),
    left: viewer.scrollLeft / viewer.scrollWidth,
  }
}

function savePosition() {
  if (positionKey && sheets.length) {
    sessionStorage.setItem(positionKey, JSON.stringify({ ...readingPosition(), zoom }))
  }
}

function updatePage() {
  if (!sheets.length) return
  const anchor = viewer.scrollTop + Math.min(120, viewer.clientHeight * .28)
  currentPage = sheets.findLastIndex(sheet => sheet.node.offsetTop <= anchor) + 1 || 1
  if (document.activeElement !== pageInput) pageInput.value = currentPage
  byId('previous').disabled = currentPage <= 1
  byId('next').disabled = currentPage >= sheets.length
}

function jumpTo(number, point) {
  if (!sheets.length) return
  const page = Math.max(1, Math.min(sheets.length, Math.trunc(number) || currentPage))
  const sheet = sheets[page - 1]
  if (point) {
    const [left, , , top] = sheet.pdfPage.view
    const [x, y] = sheet.viewport.convertToViewportPoint(point.h + left, top - point.v)
    viewer.scrollTop = sheet.node.offsetTop + y - viewer.clientHeight / 3
    viewer.scrollLeft = sheet.node.offsetLeft + x - viewer.clientWidth / 2
  } else {
    viewer.scrollTop = sheet.node.offsetTop - 10
  }
  pageInput.blur()
  updatePage()
  pageInput.value = currentPage
}

function release(sheet) {
  sheet.draw?.cancel()
  sheet.layer?.cancel()
  sheet.draw = null
  sheet.layer = null
  sheet.node.replaceChildren()
}

async function paint(sheet) {
  if (sheet.node.childElementCount) return
  const viewport = sheet.viewport
  const canvas = document.createElement('canvas')
  const layer = element('div', undefined, 'textLayer')
  const ratio = Math.min(devicePixelRatio || 1, 3, Math.sqrt(12_000_000 / (viewport.width * viewport.height)))
  canvas.width = Math.floor(viewport.width * ratio)
  canvas.height = Math.floor(viewport.height * ratio)
  canvas.setAttribute('aria-hidden', 'true')
  sheet.node.append(canvas, layer)
  try {
    sheet.draw = sheet.pdfPage.render({ canvas, viewport, transform: [ratio, 0, 0, ratio, 0, 0] })
    sheet.layer = new TextLayer({
      textContentSource: sheet.pdfPage.streamTextContent({ includeMarkedContent: true }),
      container: layer, viewport,
    })
    await Promise.all([sheet.draw.promise, sheet.layer.render()])
  } catch (error) {
    if (!canvas.isConnected) return
    release(sheet)
    sheet.node.append(element('p', t('此页渲染失败，重新打开或调整缩放可重试。', 'Could not render this page. Reopen the paper or change the zoom to retry.'), 'render-error'))
    console.error(error)
  }
}

function layout(position = readingPosition()) {
  if (!sheets.length) return
  renderObserver?.disconnect()
  const gutter = parseFloat(getComputedStyle(paper).paddingLeft)
  const available = Math.min(980, Math.max(100, viewer.clientWidth - 2 * gutter))
  const scale = zoom === 'fit' ? available / sheets[0].width : zoom
  for (const sheet of sheets) {
    release(sheet)
    sheet.scale = scale
    sheet.viewport = sheet.pdfPage.getViewport({ scale })
    sheet.node.style.width = sheet.viewport.width + 'px'
    sheet.node.style.height = sheet.viewport.height + 'px'
    sheet.node.style.setProperty('--total-scale-factor', sheet.viewport.scale * sheet.viewport.userUnit)
  }
  byId('fit').textContent = zoom === 'fit' ? t('适宽', 'Fit') : Math.round(scale * 75) + '%'
  byId('out').disabled = scale <= .25
  byId('in').disabled = scale >= 4
  const target = sheets[Math.min(sheets.length, position.page) - 1].node
  viewer.scrollTop = target.offsetTop + target.offsetHeight * position.fraction - (position.fraction ? 0 : gutter)
  viewer.scrollLeft = position.left * viewer.scrollWidth
  renderObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const sheet = sheets[Number(entry.target.dataset.page) - 1]
      if (sheet?.node !== entry.target) continue
      if (entry.isIntersecting) paint(sheet)
      else if (!document.getSelection()?.containsNode(sheet.node, true)) release(sheet)
    }
  }, { root: viewer, rootMargin: '120% 0px' })
  for (const sheet of sheets) renderObserver.observe(sheet.node)
  updatePage()
  savePosition()
}

async function openPdf(buildId) {
  const saved = JSON.parse(sessionStorage.getItem(positionKey) || 'null')
  if (!sheets.length && saved) zoom = saved.zoom
  const job = getDocument({
    url: '/api/pdf?buildId=' + encodeURIComponent(buildId),
    cMapUrl: '/pdfjs/cmaps/', cMapPacked: true,
    standardFontDataUrl: '/pdfjs/standard_fonts/', wasmUrl: '/pdfjs/wasm/',
    disableWorkerRendering: true,
  })
  try {
    const pdf = await job.promise
    const next = await Promise.all(Array.from({ length: pdf.numPages }, async (_, index) => {
      const pdfPage = await pdf.getPage(index + 1)
      const node = element('div', undefined, 'sheet')
      node.dataset.page = index + 1
      node.setAttribute('aria-label', pageLabel(index + 1))
      return { node, pdfPage, width: pdfPage.getViewport({ scale: 1 }).width }
    }))
    const position = sheets.length ? readingPosition() : saved
    renderObserver?.disconnect()
    sheets.forEach(release)
    await pdfJob?.destroy()
    pdfJob = job
    sheets = next
    activeBuild = buildId
    paper.replaceChildren(...sheets.map(sheet => sheet.node))
    byId('pages').textContent = '/ ' + pdf.numPages
    byId('loading').hidden = true
    layout(position || { page: 1, fraction: 0, left: 0 })
    if (draft) checkDraft()
  } catch (error) {
    if (job !== pdfJob) await job.destroy()
    throw error
  }
}

async function refresh() {
  if (refreshing) return refreshing
  refreshing = (async () => {
    try {
      const previous = state
      const next = await request('state')
      if (previous && previous.projectId !== next.projectId) {
        // Another tab selected a different paper on this local reader.
        location.reload()
        return
      }
      state = next
      if (!previous) {
        restoreNote()
        byId('compile').disabled = false
      }
      positionKey = 'paper-position:' + state.projectUrl
      const title = state.title || t('论文阅读', 'Reader')
      byId('title').textContent = title
      byId('title').title = title
      document.title = title + ' · VibeLeaf'
      const editor = byId('editor')
      if (/^https?:\/\//.test(state.projectUrl)) {
        editor.href = state.projectUrl
        editor.hidden = false
      }
      byId('thread-name').textContent = state.threadLabel || t('当前 Codex 会话', 'Current Codex chat')
      byId('thread-name').title = byId('thread-name').textContent
      if (previous?.mobile?.enabled && !state.mobile?.enabled) mobileAutomatic.checked = true
      renderMobile()
      renderSummary(state.summary)
      renderTasks(state.tasks || [])
      if (draft && state.buildId !== draft.buildId) checkDraft()
      if (state.buildId && state.buildId !== activeBuild) await openPdf(state.buildId)
      if (previous && historyPanel.hidden && !taskAction) {
        const before = new Map(previous.tasks.map(task => [task.id, task]))
        const updated = state.tasks.find(task => {
          const last = before.get(task.id)
          if (!last) return task.mobile
          return (task.status === 'done' && last.status !== 'done') || (task.reply && task.reply !== last.reply)
        })
        if (updated) {
          byId('count').classList.add('unread')
          if (!before.has(updated.id)) toast(t('收到手机指令，点「记录」查看。', 'New mobile request. Open History to review it.'))
          else toast(updated.changes?.length ? t('论文已修改，可在「记录」核对差异。', 'Paper updated. Review the changes in History.') : t('收到回复，可在「记录」查看。', 'New reply in History.'))
        }
      }
      if (!state.buildId && !sheets.length) byId('loading').textContent = t('暂无可用 PDF。请查看编译报告，修复后重新编译。', 'No PDF available. Check the build report, fix the errors and recompile.')
      byId('thread').dataset.online = 'true'
      byId('network').hidden = true
    } catch (error) {
      renderMobile(false)
      byId('thread').dataset.online = 'false'
      byId('network').hidden = false
      byId('network').textContent = t('无法更新论文，正在重连。', 'Could not refresh the paper. Reconnecting. ') + error.message
    } finally {
      refreshing = null
    }
  })()
  return refreshing
}

async function refreshAfterRequest() {
  if (refreshing) await refreshing
  await refresh()
}

async function update(path, payload, message) {
  await request(path, payload)
  await refreshAfterRequest()
  if (message) toast(message)
}

function pointFor(rect) {
  const x = rect.left + rect.width / 2
  const y = rect.top + rect.height / 2
  const sheet = sheets.find(({ node }) => {
    const box = node.getBoundingClientRect()
    return y >= box.top && y <= box.bottom && x >= box.left && x <= box.right
  })
  if (!sheet) return
  const box = sheet.node.getBoundingClientRect()
  const [px, py] = sheet.viewport.convertToPdfPoint(x - box.left, y - box.top)
  const [left, , , top] = sheet.pdfPage.view
  return { page: Number(sheet.node.dataset.page), h: px - left, v: top - py }
}

// Only the author's unsent message belongs in tab storage. PDF text and
// coordinates stay in memory and must be reselected after navigation.
function noteKey() {
  return 'vibeleaf-draft:' + state.projectId
}

function updateNoteControls() {
  const hasText = Boolean(instruction.value.trim())
  resume.hidden = !hasText || !composer.hidden
  byId('hint').hidden = !resume.hidden
  deleteNote.hidden = !hasText
  if (!hasText) noteInfo.hidden = true
}

function saveNote() {
  if (!state) return
  const text = instruction.value
  if (text.trim()) {
    sessionStorage.setItem(noteKey(), JSON.stringify({ text, intent: composer.elements.intent.value }))
  } else {
    sessionStorage.removeItem(noteKey())
  }
  updateNoteControls()
}

function restoreNote() {
  const saved = JSON.parse(sessionStorage.getItem(noteKey()) || 'null')
  if (!saved) return
  instruction.value = saved.text
  composer.elements.intent.value = saved.intent
  setIntent()
  updateNoteControls()
}

function checkDraft() {
  const error = byId('selection-error')
  let reason = ''
  if (!draft) reason = t('请先在 PDF 中重新选择原文。', 'Select the original text in the PDF again.')
  else if (draft.buildId !== state.buildId) reason = t('论文已重新编译，请在新 PDF 上重新划词。', 'The paper was recompiled. Select the text again in the new PDF.')
  else if (draft.selectedText.length > 4000) reason = t('选区超过 4000 字符，请分段发送。', 'Select up to 4,000 characters at a time.')
  error.textContent = reason
  error.hidden = !reason
  byId('send').disabled = sending || Boolean(reason)
}

function placeComposer(rect) {
  const width = composer.offsetWidth
  const height = composer.offsetHeight
  const left = Math.min(innerWidth - width - 10, Math.max(10, rect.left + rect.width / 2 - width / 2))
  const below = rect.bottom + 10
  const above = rect.top - height - 10
  const top = below + height <= innerHeight - 12 ? below
    : above >= 10 ? above
    : rect.top > innerHeight - rect.bottom ? 10 : innerHeight - height - 10
  composer.style.left = left + 'px'
  composer.style.top = top + 'px'
}

function collapseNote() {
  const focused = composer.contains(document.activeElement)
  composer.hidden = true
  if (!instruction.value.trim()) {
    draft = undefined
    composer.reset()
    setIntent()
  }
  CSS.highlights?.delete('paper-selection')
  document.getSelection()?.removeAllRanges()
  updateNoteControls()
  if (focused) viewer.focus({ preventScroll: true })
}

function clearSelection() {
  instruction.value = ''
  saveNote()
  collapseNote()
}

resume.addEventListener('click', () => {
  if (!diagnostics.hidden) togglePanel('diagnostics', false)
  if (matchMedia('(max-width: 850px)').matches) togglePanel('history', false)
  if (draft) jumpTo(draft.points[0].page, draft.points[0])
  byId('quote').hidden = !draft
  if (!draft) byId('selection-page').textContent = t('草稿', 'Draft')
  composer.hidden = false
  checkDraft()
  updateNoteControls()
  const box = viewer.getBoundingClientRect()
  placeComposer({ left: box.right, top: box.bottom, bottom: box.bottom, width: 0 })
  instruction.focus({ preventScroll: true })
})
deleteNote.addEventListener('click', () => {
  if (!sending && confirm(t('丢弃这条未发送的批注？', 'Discard this unsent note?'))) clearSelection()
})

function capture() {
  if (sending || !mobilePanel.hidden || composer.contains(document.activeElement)) return
  const selection = document.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return
  const range = selection.getRangeAt(0)
  if (!paper.contains(range.commonAncestorContainer)) return
  const text = selection.toString().trim()
  const rects = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0)
  if (!text || !rects.length) return
  const points = [pointFor(rects[0])]
  if (rects.length > 1) points.push(pointFor(rects.at(-1)))
  if (points.some(point => !point)) {
    toast(t('选区位置无法识别，请在 PDF 正文中重新划词。', 'Could not locate the selection. Select text in the PDF again.'))
    return
  }
  const changed = !draft || draft.selectedText !== text || draft.buildId !== activeBuild ||
    draft.points[0].page !== points[0].page
  if (changed && instruction.value.trim()) {
    noteInfo.hidden = false
    noteInfo.textContent = t('已保留草稿，请核对新选区。', 'Draft restored. Check the new selection.')
  }
  draft = {
    id: changed ? crypto.randomUUID().replaceAll('-', '').slice(0, 24) : draft.id,
    selectedText: text, buildId: activeBuild, points,
  }
  if (CSS.highlights) CSS.highlights.set('paper-selection', new Highlight(range.cloneRange()))
  byId('quote').hidden = false
  byId('quote').textContent = text
  byId('selection-page').textContent = pageLabel(points[0].page) + ' · ' + text.length + t(' 字', text.length === 1 ? ' character' : ' characters')
  composer.hidden = false
  updateNoteControls()
  togglePanel('diagnostics', false)
  checkDraft()
  placeComposer(range.getBoundingClientRect())
}

function setIntent() {
  const edit = composer.elements.intent.value === 'edit'
  instruction.placeholder = edit
    ? t('默认润色，保留事实、引用和公式', 'Polish the wording. Keep facts, citations and formulas.')
    : t('想讨论什么？可以只发送选区', 'Ask a question or send just the selection')
  byId('send').querySelector('span').textContent = edit ? t('提交修改', 'Request edit') : t('发到当前会话', 'Send to chat')
}

instruction.addEventListener('input', saveNote)
composer.querySelector('fieldset').addEventListener('change', () => {
  setIntent()
  saveNote()
})
composer.addEventListener('submit', async event => {
  event.preventDefault()
  if (composer.hidden || sending || !draft || byId('send').disabled) return
  if (draft.buildId !== state.buildId) return checkDraft()
  sending = true
  checkDraft()
  byId('discard').disabled = deleteNote.disabled = true
  instruction.readOnly = true
  composer.querySelector('fieldset').disabled = true
  try {
    await update('selection', { ...draft, intent: composer.elements.intent.value, instruction: instruction.value.trim() })
    const task = state.tasks.find(item => item.id === draft.id)
    toast(task ? taskStatus(task) : t('选区已提交，可在记录中查看投递状态。', 'Selection sent. Check delivery in History.'))
    clearSelection()
  } catch (error) {
    // The task may have been saved before the Codex queue failed. Retry the saved
    // task instead of reusing its ID with a different instruction or intent.
    await refreshAfterRequest()
    const task = state.tasks.find(item => item.id === draft.id)
    if (task) {
      clearSelection()
      togglePanel('history', true)
      historyPanel.scrollTop = 0
      toast(task.delivery === 'failed' ? t('选区已保存，投递失败。请在记录中重新投递。', 'Selection saved but delivery failed. Retry in History.') : taskStatus(task))
      return
    }
    byId('selection-error').textContent = error.message
    byId('selection-error').hidden = false
    byId('send').disabled = draft.buildId !== state.buildId
  } finally {
    byId('discard').disabled = deleteNote.disabled = false
    instruction.readOnly = false
    composer.querySelector('fieldset').disabled = false
    sending = false
  }
})

byId('compile').addEventListener('click', async event => {
  if (compiling) return
  compiling = true
  const button = event.currentTarget
  button.disabled = true
  button.setAttribute('aria-busy', 'true')
  button.querySelector('span').textContent = t('编译中', 'Compiling')
  try {
    await update('compile', {})
    if (!byId('network').hidden) toast(t('已提交编译，正在等待最新 PDF。', 'Build requested. Waiting for the new PDF.'))
    else if (state?.summary?.builtCleanly) toast(t('编译完成，PDF 已更新。', 'Compiled. PDF updated.'))
    else togglePanel('diagnostics', true)
  } catch (error) {
    toast(error.message)
  } finally {
    button.disabled = false
    button.setAttribute('aria-busy', 'false')
    button.querySelector('span').textContent = t('重新编译', 'Recompile')
    compiling = false
  }
})

byId('tasks').addEventListener('click', async event => {
  const button = event.target.closest('button[data-action]')
  if (!button || taskAction) return
  const { action, id } = button.dataset
  if (action === 'approve' && !confirm(t('确认按这条建议修改论文源码？', 'Apply this suggestion to the paper’s source?'))) return
  taskAction = true
  const controls = button.parentElement.querySelectorAll('button:enabled')
  for (const control of controls) control.disabled = true
  try {
    const message = {
      undo: t('已撤回修改。', 'Changes undone.'),
      retry: t('已提交到当前会话。', 'Sent to this chat.'),
      cancel: t('已取消待办。', 'Request canceled.'),
      approve: t('修改请求已发到当前会话。', 'Edit request sent to this chat.'),
    }[action]
    await update(action, { id, reply: button.dataset.reply }, message)
  } catch (error) {
    await refreshAfterRequest()
    toast(error.message)
  } finally {
    for (const control of controls) control.disabled = false
    taskAction = false
  }
})

mobileToggle.addEventListener('click', () => {
  togglePanel('diagnostics', false)
  togglePanel('mobile', mobilePanel.hidden)
})

function closeMobile() {
  togglePanel('mobile', false)
  mobileToggle.focus()
}

byId('mobile-close').addEventListener('click', closeMobile)
byId('mobile-copy').addEventListener('click', async () => {
  const link = byId('mobile-url')
  try {
    await navigator.clipboard.writeText(link.textContent)
    toast(t('已复制手机端网址。', 'Mobile link copied.'))
  } catch {
    document.getSelection().selectAllChildren(link)
    toast(t('浏览器未允许自动复制。网址已选中，请按 ⌘ / Ctrl + C。', 'Clipboard access denied. Press ⌘C or Ctrl+C to copy the selected link.'))
  }
})

mobileSwitch.addEventListener('click', async () => {
  if (mobileAction || !state?.mobile || mobileSwitch.disabled) return
  const enabled = !state.mobile.enabled
  const body = enabled ? { enabled, automatic: mobileAutomatic.checked } : { enabled }
  mobileAction = enabled ? t('正在开启', 'Starting…') : t('正在停止', 'Stopping…')
  renderMobile()
  try {
    await update('mobile', body)
    if (!byId('network').hidden) toast(t('等待确认手机协作状态。', 'Checking mobile access.'))
    else if (state.mobile?.enabled === enabled) toast(enabled ? t('手机协作已开启。', 'Mobile access enabled.') : t('手机协作已停止。', 'Mobile access stopped.'))
  } catch (error) {
    await refreshAfterRequest()
    toast(error.message)
  } finally {
    mobileAction = undefined
    renderMobile(byId('network').hidden)
    if (!mobilePanel.hidden) mobileSwitch.focus({ preventScroll: true })
  }
})

byId('discard').addEventListener('click', collapseNote)
byId('history-toggle').addEventListener('click', () => togglePanel('history', historyPanel.hidden))
byId('history-close').addEventListener('click', () => togglePanel('history', false))
byId('build').addEventListener('click', () => togglePanel('diagnostics', diagnostics.hidden))
document.addEventListener('pointerdown', event => {
  if (mobilePanel.contains(event.target) || mobileToggle.contains(event.target)) return
  if (!mobilePanel.hidden) togglePanel('mobile', false)
  if (!diagnostics.contains(event.target) && !byId('build').contains(event.target)) togglePanel('diagnostics', false)
  if (!composer.hidden && !sending && !composer.contains(event.target)) collapseNote()
})
document.addEventListener('keydown', event => {
  if (!mobilePanel.hidden) {
    if (event.key === 'Escape') closeMobile()
    if (event.key === 'Tab') {
      const focusable = [...mobilePanel.querySelectorAll('button:enabled, a[href], input:enabled:checked, summary')]
        .filter(node => node.getClientRects().length)
      const first = focusable[0]
      const last = focusable.at(-1)
      if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
        event.preventDefault()
        const target = event.shiftKey ? last : first
        target.focus()
      }
    }
    return
  }
  if (event.isComposing) return
  if (event.key === 'Escape') {
    if (!composer.hidden && !sending) collapseNote()
    else if (!diagnostics.hidden) togglePanel('diagnostics', false)
    else togglePanel('history', false)
  }
  if (event.key === 'Tab' && !composer.hidden && document.activeElement === viewer && !event.shiftKey) {
    event.preventDefault()
    instruction.focus()
  }
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !composer.hidden &&
      (composer.contains(event.target) || event.target === viewer)) {
    event.preventDefault()
    composer.requestSubmit()
  }
})
paper.addEventListener('pointerup', () => requestAnimationFrame(capture))
viewer.addEventListener('keydown', event => {
  if (!event.shiftKey || !event.key.startsWith('Arrow') || !sheets.length) return
  const selection = document.getSelection()
  if (!selection?.modify) return
  if (!paper.contains(selection.anchorNode)) {
    const sheet = sheets[currentPage - 1].node
    const top = viewer.getBoundingClientRect().top
    const spans = sheet.querySelectorAll('.textLayer span[role="presentation"]')
    const first = Array.from(spans).find(span => span.textContent.trim() && span.getBoundingClientRect().bottom > top)
    if (!first) return
    selection.collapse(first.firstChild, 0)
  }
  event.preventDefault()
  const forward = ['ArrowRight', 'ArrowDown'].includes(event.key)
  const vertical = ['ArrowUp', 'ArrowDown'].includes(event.key)
  const unit = vertical ? 'line' : event.ctrlKey || event.altKey ? 'word' : 'character'
  selection.modify('extend', forward ? 'forward' : 'backward', unit)
})
document.addEventListener('keyup', event => {
  if (event.shiftKey || event.key === 'Shift') capture()
})
byId('jump').addEventListener('submit', event => {
  event.preventDefault()
  jumpTo(Number(pageInput.value))
})
byId('previous').addEventListener('click', () => jumpTo(currentPage - 1))
byId('next').addEventListener('click', () => jumpTo(currentPage + 1))
for (const [id, factor] of [['in', 1.2], ['out', 1 / 1.2], ['fit', 0]]) {
  byId(id).addEventListener('click', () => {
    if (!sheets.length) return
    zoom = factor ? Math.min(4, Math.max(.25, sheets[0].scale * factor)) : 'fit'
    layout()
  })
}
let saveTimer
viewer.addEventListener('scroll', () => {
  updatePage()
  clearTimeout(saveTimer)
  saveTimer = setTimeout(savePosition, 150)
}, { passive: true })
window.addEventListener('pagehide', savePosition)
window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload()
})
let lastWidth = viewer.clientWidth
let resizeTimer
new ResizeObserver(() => {
  if (viewer.clientWidth === lastWidth) return
  lastWidth = viewer.clientWidth
  clearTimeout(resizeTimer)
  resizeTimer = setTimeout(() => {
    if (zoom === 'fit') layout()
    if (!composer.hidden) {
      const rect = composer.getBoundingClientRect()
      composer.style.top = Math.min(rect.top, innerHeight - rect.height - 10) + 'px'
      composer.style.left = Math.min(rect.left, innerWidth - rect.width - 10) + 'px'
    }
  }, 120)
}).observe(viewer)

setIntent()
refresh()
setInterval(refresh, 2500)
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh() })
