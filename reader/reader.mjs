import { getDocument, GlobalWorkerOptions, TextLayer } from '/pdfjs/pdf.mjs'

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
    if (!state?.projectId) throw new Error('请等待论文加载完成。')
    options.headers['X-Paper-Project'] = state.projectId
    options.body = JSON.stringify(body)
  }
  const response = await fetch('/api/' + path, options)
  const data = await response.json()
  if (!response.ok || data.error) throw new Error(data.error || '请求失败，请重试。')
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
    ? '当前会话空闲后自动处理，消耗 Codex 额度。8 小时内最多 20 次。'
    : '指令保存在「记录」。回到电脑后，点击「发到会话」再处理。'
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
  let status = !connected ? '状态待确认' : expired ? '已到期' : !enabled ? '未开启' : online ? '电脑在线' : '电脑离线'
  if (mode === 'online' && mobile.automatic) status = mobile.paired ? '手机已配对' : '等待配对'
  mobileToggle.dataset.state = mobilePanel.dataset.state = mode
  mobileToggle.title = '手机协作 · ' + status
  if (byId('mobile-status').textContent !== status) byId('mobile-status').textContent = status
  const hours = Math.floor(minutes / 60)
  byId('mobile-remaining').textContent = enabled && minutes > 0
    ? '剩余 ' + (hours ? hours + ' 小时 ' : '') + (minutes % 60 ? minutes % 60 + ' 分钟' : '') : ''
  mobileSwitch.disabled = Boolean(mobileAction) || (!connected && !enabled)
  mobileSwitch.textContent = mobileAction || (enabled ? '停止协作' : '开启 8 小时')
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
  const label = { waiting: '准备中', failed: '编译异常', warning: '有警告', clean: '编译通过' }[mode]
  byId('build').dataset.status = mode
  byId('build-label').textContent = label
  byId('build').setAttribute('aria-label', label + '，查看编译报告')
  diagnostics.replaceChildren(element('h2', '编译报告 · ' + label))
  for (const [kind, items] of [['错误', summary?.errors], ['未定义的引用', refs], ['未找到的文献', citations], ['警告', warnings]]) {
    for (const item of items || []) {
      const location = [item.file, item.line].filter(Boolean).join(':')
      diagnostics.append(element('p', [kind, location, item.message ?? item].filter(Boolean).join(' · ')))
    }
  }
  if (mode === 'clean') diagnostics.append(element('p', '无错误或警告。'))
  if (mode === 'failed' && state.buildId) diagnostics.append(element('p', '当前显示上次可用的 PDF。'))
  if (mode === 'failed' && mobilePanel.hidden) togglePanel('diagnostics', true)
}

function taskStatus(task) {
  if (task.status === 'cancelled') return '已取消'
  if (task.status === 'done') return task.lastUndo ? '已撤回修改' : '已完成'
  if (task.lastUndo) return '已撤回，等待编译'
  if (task.delivery === 'failed') return '投递失败'
  if (task.delivery === 'waiting') return task.mobile && task.automatic === false ? '待电脑确认' : '等待当前会话空闲'
  if (task.delivery === 'queued') return '会话队列已收件'
  if (task.changes?.length) return '已修改，等待编译'
  if (task.approved) {
    return task.delivery === 'read' ? '修改请求已读取' : '正在提交修改请求'
  }
  if (task.reply) return '已回复'
  if (task.delivery === 'read') return 'Codex 已读取'
  return '等待投递'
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
  if (!tasks.length) fragment.append(element('p', '在论文中选中文字，发送后可在这里查看进度与修改。', 'empty'))
  for (const task of tasks) {
    const article = element('article')
    const meta = element('div', undefined, 'meta')
    const label = element('span', taskStatus(task), 'label')
    if (task.delivery === 'failed') label.classList.add('error')
    if (task.mobile) meta.append(element('span', task.wholePaper ? '手机 · 全文' : '手机', 'mobile-origin'))
    meta.append(label)
    if (task.createdAt) {
      const date = new Date(task.createdAt)
      meta.append(element('time', date.toLocaleString('zh-CN', {
        month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
      })))
    }
    article.append(meta)
    const point = task.points?.[0]
    if (!task.wholePaper && point) {
      const source = task.locations?.[0]
      const location = element('button', '第 ' + point.page + ' 页' + (source ? ' · ' + source.file + ':' + source.line : ''), 'location')
      location.title = '定位到 PDF 选区'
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
      details.append(element('summary', '查看修改 · ' + change.filePath),
        element('pre', '− ' + change.oldText, 'old'), element('pre', '+ ' + change.newText, 'new'))
      article.append(details)
    }
    const actions = element('div', undefined, 'task-buttons')
    if (task.canUndo) actions.append(actionButton('撤回修改', 'undo', task.id))
    if (task.status === 'pending' && !task.lastUndo) {
      if (task.delivery === 'failed' && !task.manual && !task.changes?.length) actions.append(actionButton('重新投递', 'retry', task.id))
      if (task.delivery === 'waiting' && task.mobile && task.automatic === false && !task.manual && !task.changes?.length) {
        actions.append(actionButton('发到会话', 'retry', task.id))
      }
      if (!task.changes?.length) {
        if (!task.wholePaper && !task.approved && !task.manual && task.intent === 'discuss' && task.reply && task.delivery === 'read' && task.canApply !== false) {
          const approve = actionButton('按建议修改', 'approve', task.id)
          approve.dataset.reply = task.reply
          actions.append(approve)
        }
        const cancel = actionButton('取消待办', 'cancel', task.id)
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
    sheet.node.append(element('p', '此页渲染失败，重新打开或调整缩放可重试。', 'render-error'))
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
  byId('fit').textContent = zoom === 'fit' ? '适宽' : Math.round(scale * 75) + '%'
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
      node.setAttribute('aria-label', '第 ' + (index + 1) + ' 页')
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
      const title = state.title || '论文阅读'
      byId('title').textContent = title
      byId('title').title = title
      document.title = title + ' · VibeLeaf'
      const editor = byId('editor')
      if (/^https?:\/\//.test(state.projectUrl)) {
        editor.href = state.projectUrl
        editor.hidden = false
      }
      byId('thread-name').textContent = state.threadLabel || '当前 Codex 会话'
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
          if (!before.has(updated.id)) toast('收到手机指令，点「记录」查看。')
          else toast(updated.changes?.length ? '论文已修改，可在「记录」核对差异。' : '收到回复，可在「记录」查看。')
        }
      }
      if (!state.buildId && !sheets.length) byId('loading').textContent = '暂无可用 PDF。请查看编译报告，修复后重新编译。'
      byId('thread').dataset.online = 'true'
      byId('network').hidden = true
    } catch (error) {
      renderMobile(false)
      byId('thread').dataset.online = 'false'
      byId('network').hidden = false
      byId('network').textContent = '无法更新论文，正在重连。' + error.message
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
  if (!draft) reason = '请先在 PDF 中重新选择原文。'
  else if (draft.buildId !== state.buildId) reason = '论文已重新编译，请在新 PDF 上重新划词。'
  else if (draft.selectedText.length > 4000) reason = '选区超过 4000 字符，请分段发送。'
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
  if (!draft) byId('selection-page').textContent = '草稿'
  composer.hidden = false
  checkDraft()
  updateNoteControls()
  const box = viewer.getBoundingClientRect()
  placeComposer({ left: box.right, top: box.bottom, bottom: box.bottom, width: 0 })
  instruction.focus({ preventScroll: true })
})
deleteNote.addEventListener('click', () => {
  if (!sending && confirm('丢弃这条未发送的批注？')) clearSelection()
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
    toast('选区位置无法识别，请在 PDF 正文中重新划词。')
    return
  }
  const changed = !draft || draft.selectedText !== text || draft.buildId !== activeBuild ||
    draft.points[0].page !== points[0].page
  if (changed && instruction.value.trim()) {
    noteInfo.hidden = false
    noteInfo.textContent = '已保留草稿，请核对新选区。'
  }
  draft = {
    id: changed ? crypto.randomUUID().replaceAll('-', '').slice(0, 24) : draft.id,
    selectedText: text, buildId: activeBuild, points,
  }
  if (CSS.highlights) CSS.highlights.set('paper-selection', new Highlight(range.cloneRange()))
  byId('quote').hidden = false
  byId('quote').textContent = text
  byId('selection-page').textContent = '第 ' + points[0].page + ' 页 · ' + text.length + ' 字'
  composer.hidden = false
  updateNoteControls()
  togglePanel('diagnostics', false)
  checkDraft()
  placeComposer(range.getBoundingClientRect())
}

function setIntent() {
  const edit = composer.elements.intent.value === 'edit'
  instruction.placeholder = edit ? '默认润色，保留事实、引用和公式' : '想讨论什么？可以只发送选区'
  byId('send').querySelector('span').textContent = edit ? '提交修改' : '发到当前会话'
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
    toast(task ? taskStatus(task) : '选区已提交，可在记录中查看投递状态。')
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
      toast(task.delivery === 'failed' ? '选区已保存，投递失败。请在记录中重新投递。' : taskStatus(task))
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
  button.querySelector('span').textContent = '编译中'
  try {
    await update('compile', {})
    if (!byId('network').hidden) toast('已提交编译，正在等待最新 PDF。')
    else if (state?.summary?.builtCleanly) toast('编译完成，PDF 已更新。')
    else togglePanel('diagnostics', true)
  } catch (error) {
    toast(error.message)
  } finally {
    button.disabled = false
    button.setAttribute('aria-busy', 'false')
    button.querySelector('span').textContent = '重新编译'
    compiling = false
  }
})

byId('tasks').addEventListener('click', async event => {
  const button = event.target.closest('button[data-action]')
  if (!button || taskAction) return
  const { action, id } = button.dataset
  if (action === 'approve' && !confirm('确认按这条建议修改论文源码？')) return
  taskAction = true
  const controls = button.parentElement.querySelectorAll('button:enabled')
  for (const control of controls) control.disabled = true
  try {
    const message = {
      undo: '已撤回修改。', retry: '已提交到当前会话。', cancel: '已取消待办。', approve: '修改请求已发到当前会话。',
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
    toast('已复制手机端网址。')
  } catch {
    document.getSelection().selectAllChildren(link)
    toast('浏览器未允许自动复制。网址已选中，请按 ⌘ / Ctrl + C。')
  }
})

mobileSwitch.addEventListener('click', async () => {
  if (mobileAction || !state?.mobile || mobileSwitch.disabled) return
  const enabled = !state.mobile.enabled
  const body = enabled ? { enabled, automatic: mobileAutomatic.checked } : { enabled }
  mobileAction = enabled ? '正在开启' : '正在停止'
  renderMobile()
  try {
    await update('mobile', body)
    if (!byId('network').hidden) toast('等待确认手机协作状态。')
    else if (state.mobile?.enabled === enabled) toast(enabled ? '手机协作已开启。' : '手机协作已停止。')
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
