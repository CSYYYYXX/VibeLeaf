import { getDocument, GlobalWorkerOptions, TextLayer } from '/paper-mobile-static/pdfjs/pdf.mjs'

GlobalWorkerOptions.workerSrc = '/paper-mobile-static/pdfjs/pdf.worker.mjs'
const byId = id => document.getElementById(id)
const viewer = byId('viewer')
const paper = byId('paper')
const instruction = byId('instruction')
const historyPanel = byId('history')
const pageInput = byId('page')
let state
let activeBuild
let pdfJob
let sheets = []
let currentPage = 1
let zoom = 'fit'
let draft
let sending = false
let toastTimer
let renderObserver
let device
let loading
const roomParam = new URLSearchParams(location.search).get('room')
let currentRoom = /^[a-f0-9]{24}$/.test(roomParam) ? roomParam : undefined
let connected = false
let pendingRequest
let unread = false
const panel = byId('panel')
const composer = byId('composer')
const pairForm = byId('pair-form')
const pairInput = byId('pair-input')
byId('pair-warning').hidden = location.protocol !== 'http:'
const drafts = new Map()
const submissions = new Map()
const base = location.pathname.replace(/\/mobile\/?$/, '')
const endpoint = base + '/mobile/state'
byId('source').href = base
function researchLink() {
  byId('research').href = base + '/research?from=mobile' + (currentRoom ? '&room=' + currentRoom : '')
}
researchLink()
const tokenSelector = 'meta[name="ol-csrfToken"]'
let token = document.querySelector(tokenSelector)?.content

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

function readingPosition() {
  const sheet = sheets[currentPage - 1]?.node
  if (!sheet) return { page: 1, fraction: 0, left: 0 }
  return {
    page: currentPage,
    fraction: Math.max(0, (viewer.scrollTop - sheet.offsetTop) / sheet.offsetHeight),
    left: viewer.scrollLeft / viewer.scrollWidth,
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
  const canvas = sheet.node.querySelector('canvas')
  if (canvas) canvas.width = canvas.height = 0
  sheet.node.replaceChildren()
}

async function paint(sheet) {
  if (sheet.node.childElementCount) return
  const viewport = sheet.viewport
  const canvas = document.createElement('canvas')
  const layer = element('div', undefined, 'textLayer')
  const ratio = Math.min(devicePixelRatio || 1, 3, Math.sqrt(4_000_000 / (viewport.width * viewport.height)))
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
  }, { root: viewer, rootMargin: '60% 0px' })
  for (const sheet of sheets) renderObserver.observe(sheet.node)
  updatePage()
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

function empty(title, message) {
  byId('empty').hidden = false
  byId('empty-title').textContent = title
  byId('empty-help').textContent = message
}

function resetPdf() {
  loading?.job.destroy()
  loading = null
  renderObserver?.disconnect()
  sheets.forEach(release)
  sheets = []
  paper.replaceChildren()
  pdfJob?.destroy()
  pdfJob = null
  activeBuild = null
  currentPage = 1
  zoom = 'fit'
  for (const id of ['page', 'previous', 'next', 'fit', 'in', 'out']) byId(id).disabled = true
  pageInput.value = '–'
  byId('total').textContent = '/ –'
  byId('fit').textContent = '适宽'
}

async function openPdf({ pdfUrl, buildId }, force) {
  if (!force && (loading?.build === buildId || (activeBuild === buildId && sheets.length))) return
  const url = new URL(pdfUrl, location.origin)
  if (url.origin !== location.origin) throw new Error('无法加载其他站点的 PDF。')
  loading?.job.destroy()
  if (!sheets.length) empty('正在打开论文…', '')
  const job = getDocument({
    url: url.href,
    cMapUrl: '/paper-mobile-static/pdfjs/cmaps/', cMapPacked: true,
    standardFontDataUrl: '/paper-mobile-static/pdfjs/standard_fonts/',
    wasmUrl: '/paper-mobile-static/pdfjs/wasm/',
    disableWorkerRendering: true,
  })
  loading = { job, build: buildId }
  try {
    const pdf = await job.promise
    const next = await Promise.all(Array.from({ length: pdf.numPages }, async (_, index) => {
      const pdfPage = await pdf.getPage(index + 1)
      const node = element('div', undefined, 'sheet')
      node.dataset.page = index + 1
      node.setAttribute('aria-label', '第 ' + (index + 1) + ' 页')
      return { node, pdfPage, width: pdfPage.getViewport({ scale: 1 }).width }
    }))
    if (loading?.job !== job) return
    const position = readingPosition()
    renderObserver?.disconnect()
    sheets.forEach(release)
    pdfJob?.destroy()
    pdfJob = job
    sheets = next
    activeBuild = buildId
    paper.replaceChildren(...sheets.map(sheet => sheet.node))
    byId('total').textContent = '/ ' + pdf.numPages
    byId('empty').hidden = true
    pageInput.disabled = byId('fit').disabled = false
    layout(position)
    if (force) toast('PDF 已刷新')
    if (draft && draft.buildId !== activeBuild) toast('PDF 已更新，请重新选择段落。')
    checkDraft()
  } catch (error) {
    if (loading?.job !== job) return
    if (job !== pdfJob) await job.destroy()
    if (!sheets.length) empty('PDF 加载失败', '请确认电脑端已编译，再点刷新。')
    else toast('更新失败，仍显示上次的 PDF。')
    console.error(error)
  } finally {
    if (loading?.job === job) loading = null
  }
}

byId('jump').onsubmit = event => {
  event.preventDefault()
  jumpTo(Number(pageInput.value))
}
byId('previous').onclick = () => jumpTo(currentPage - 1)
byId('next').onclick = () => jumpTo(currentPage + 1)
byId('fit').onclick = () => { zoom = 'fit'; layout() }
function changeZoom(factor) {
  zoom = Math.max(.25, Math.min(4, sheets[0].scale * factor))
  layout()
}
byId('in').onclick = () => changeZoom(1.25)
byId('out').onclick = () => changeZoom(.8)
viewer.addEventListener('scroll', updatePage, { passive: true })
let width = viewer.clientWidth
new ResizeObserver(() => {
  if (width !== viewer.clientWidth) {
    width = viewer.clientWidth
    layout()
  }
}).observe(viewer)

function capture() {
  if (sending || panel.open || !activeBuild) return
  const selection = document.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return
  const range = selection.getRangeAt(0)
  if (!paper.contains(range.commonAncestorContainer)) return
  const text = selection.toString().trim()
  const rects = [...range.getClientRects()].filter(rect => rect.width && rect.height)
  if (!text || !rects.length) return
  const points = [pointFor(rects[0])]
  if (rects.length > 1) points.push(pointFor(rects.at(-1)))
  if (points.some(point => !point)) {
    toast('定位失败，请重新选择正文。')
    return
  }
  if (draft?.selectedText !== text || draft?.buildId !== activeBuild) {
    composer.elements.intent.value = 'discuss'
    byId('replacement').value = ''
    draft = { selectedText: text, points, buildId: activeBuild }
  } else draft.points = points
  if (CSS.highlights) CSS.highlights.set('paper-selection', new Highlight(range.cloneRange()))
  checkDraft()
}
let selectionTimer
document.addEventListener('selectionchange', () => {
  clearTimeout(selectionTimer)
  selectionTimer = setTimeout(capture, 90)
})
paper.addEventListener('pointerup', capture)
byId('compose').addEventListener('pointerdown', capture)
function clearSelection() {
  document.getSelection()?.removeAllRanges()
  CSS.highlights?.delete('paper-selection')
  draft = undefined
  checkDraft()
}
byId('clear').onclick = byId('whole').onclick = clearSelection

function online() {
  return Boolean(connected && device?.online && device.expiresAt > Date.now())
}
function needsPair() {
  return device?.automatic && !device.paired
}

function checkDraft() {
  const editOption = composer.querySelector('input[value="edit"]')
  const ownOption = composer.querySelector('input[value="replace"]')
  editOption.parentElement.hidden = !draft
  composer.querySelector('fieldset').hidden = !draft
  ownOption.parentElement.hidden = !device?.automatic || !draft
  if (editOption.parentElement.hidden || (ownOption.checked && ownOption.parentElement.hidden)) composer.elements.intent.value = 'discuss'
  const edit = composer.elements.intent.value === 'edit'
  const manual = ownOption.checked
  instruction.hidden = manual
  byId('replacement').hidden = !manual
  byId('mode').textContent = manual ? '直接替换选中的纯文本，不调用模型。' : device?.automatic
    ? '指令会进入电脑上的原会话，处理时会消耗 Codex 额度。'
    : '先存为待办。在电脑的「记录」中点「发到会话」后才会处理。'
  byId('compose-label').textContent = needsPair() ? '配对电脑' : device?.automatic ? '写指令' : '添加待办'
  const quote = draft?.selectedText || ''
  const scope = draft ? '第 ' + draft.points[0].page + ' 页 · ' + quote.length + ' 字' : '全文讨论'
  byId('scope').hidden = Boolean(needsPair())
  byId('scope').textContent = draft ? '选中 ' + quote.length + ' 字' : '全文'
  byId('target').textContent = scope + ' → ' + (device?.label || '未配对')
  byId('quote').textContent = quote
  byId('quote').hidden = byId('clear').hidden = byId('whole').hidden = !draft
  byId('hint').hidden = Boolean(draft || !activeBuild)
  byId('compose').disabled = sending || !online()
  instruction.placeholder = edit ? '描述希望修改的内容与要求' : draft ? '可留空，默认解释选区并给出建议' : '例如，检查全文论证是否连贯'
  let reason = ''
  if (!online()) reason = '电脑离线，请保持电脑唤醒、本机阅读器运行。'
  else if (needsPair()) reason = '请先在设备面板完成配对。'
  else if (draft && draft.buildId !== device.buildId) reason = 'PDF 已更新，请重新选择段落或改为全文。'
  else if (quote.length > 4000) reason = '选区超过 4000 个字符，请分段发送。'
  else if (manual && quote.length > 1200) reason = '手动替换每次最多 1200 字符。'
  else if (manual && (!draft.replacement?.trim() || draft.replacement.trim() === quote)) reason = '请填写修改后的文字。'
  else if (!instruction.value.trim() && (edit || !draft)) reason = '请填写' + (edit ? '修改要求。' : '全文讨论的问题。')
  byId('reason').textContent = reason || (manual ? '确认后将写入论文源码。' : edit ? '处理时将修改论文源码。' : '')
  byId('reason').hidden = !byId('reason').textContent
  byId('send').textContent = sending ? '提交中…' : manual ? '替换并编译' : !device?.automatic ? '加入待办' : edit ? '发送改稿要求' : '发送讨论'
  byId('send').disabled = sending || Boolean(reason)
}
instruction.oninput = checkDraft
byId('replacement').oninput = event => {
  if (draft) draft.replacement = event.target.value
  checkDraft()
}
composer.onchange = () => {
  if (draft && composer.elements.intent.value === 'replace') {
    draft.replacement ??= draft.selectedText.length <= 1200 ? draft.selectedText : ''
    byId('replacement').value = draft.replacement
  }
  checkDraft()
}
function show(section, title) {
  byId('heading').textContent = title
  notice('')
  for (const id of ['pairing', 'composer', 'history']) byId(id).hidden = section !== id
  if (!panel.open) panel.showModal()
  else byId('close').focus({ preventScroll: true })
  panel.scrollTop = 0
}
function showDevices() {
  show('pairing', '协作设备')
  if (!pairForm.hidden && online()) pairInput.focus()
}
byId('devices').onclick = showDevices
byId('compose').onclick = () => {
  if (needsPair()) return showDevices()
  checkDraft()
  show('composer', device.automatic ? '当前会话' : '添加待办')
  const field = instruction.hidden ? byId('replacement') : instruction
  field.focus()
}
byId('receipts').onclick = () => {
  unread = false
  byId('count').classList.remove('new')
  show('history', '指令与回执')
}
byId('close').onclick = () => panel.close()
panel.oncancel = event => { if (sending) event.preventDefault() }
panel.onclose = () => { pairInput.value = '' }
window.addEventListener('pagehide', () => { pairInput.value = '' })

function notice(text, error = false) {
  byId('notice').textContent = text
  byId('notice').classList.toggle('warn', error)
  if (text && panel.open) panel.scrollTop = 0
}
function updatePairButton() {
  byId('pair-submit').disabled = sending || !online() || !/^\d{8}$/.test(pairInput.value)
}
pairInput.oninput = updatePairButton
pairForm.onsubmit = event => {
  event.preventDefault()
  updatePairButton()
  if (byId('pair-submit').disabled || !needsPair()) return
  post({ action: 'pair', room: currentRoom, code: pairInput.value })
  pairInput.value = ''
}

function taskStatus(task) {
  if (task.status === 'cancelled') return '已取消'
  if (task.status === 'done') return '已完成'
  if (task.delivery === 'failed') return '投递失败'
  if (task.delivery === 'waiting') return (task.automatic ?? device?.automatic) ? '等待当前会话空闲' : '待电脑确认'
  if (task.delivery === 'queued') return '已进入原会话队列'
  if (task.changes?.length) return task.compile?.builtCleanly === false ? '已修改，编译未通过' : '已修改，等待编译'
  if (task.reply && !task.approvedAt) return task.manual ? '电脑已回复' : '已回复'
  if (task.manual) return '等待电脑替换'
  if (task.delivery === 'read') return 'Codex 已读取'
  return '等待电脑收件'
}

function actionButton(label, action, task) {
  const button = element('button', label, action === 'approve' ? 'primary' : '')
  button.onclick = () => {
    const data = { action, id: task._id, room: currentRoom }
    if (action === 'retry' && task.manual && !confirm('重新尝试将这段文字替换到论文源码中并编译？')) return
    if (action === 'approve') {
      if (!confirm('确认让 Codex 按这条建议修改论文源码？')) return
      data.reply = task.reply
    }
    post(data)
  }
  return button
}

function renderHistory(tasks) {
  const opened = new Set([...historyPanel.querySelectorAll('details[open]')].map(item => item.dataset.key))
  historyPanel.replaceChildren()
  if (!tasks.length) historyPanel.append(element('p', needsPair() ? '配对电脑后可查看回执。' : '暂无指令和修改记录。', 'muted'))
  for (const task of tasks) {
    const article = element('article')
    const meta = element('div', undefined, 'meta')
    const time = new Date(task.createdAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    const page = task.wholePaper || task.selectedText === '（全文）' ? undefined : task.points?.[0]?.page
    const scope = page ? '第 ' + page + ' 页' : '全文'
    const mode = task.manual ? '手动替换' : task.approvedAt ? '已确认改稿' : task.intent === 'edit' ? '改稿' : '讨论'
    meta.append(element('span', [time, scope, mode].join(' · ')), element('strong', taskStatus(task)))
    article.append(meta)
    if (page) article.append(element('blockquote', task.selectedText))
    article.append(element('p', task.instruction))
    if (task.reply) article.append(element('p', task.reply, 'reply'))
    task.changes?.forEach((change, index) => {
      const details = element('details')
      details.dataset.key = task._id + ':' + index
      details.open = opened.has(details.dataset.key)
      details.append(element('summary', '查看改动 · ' + change.filePath),
        element('div', '− ' + change.oldText), element('div', '+ ' + change.newText))
      article.append(details)
    })
    if (task.compile) {
      article.append(element('strong', task.compile.builtCleanly ? '编译通过' : '编译有问题'))
      for (const error of task.compile.errors ?? []) {
        article.append(element('p', [error.file, error.line, error.message].filter(Boolean).join(' · '), 'warn'))
      }
    }
    if (task.status === 'pending' && !task.changes?.length) {
      const controls = element('div', undefined, 'actions')
      if (task.delivery === 'failed') controls.append(actionButton(task.manual ? '重试替换' : '重新投递', 'retry', task))
      if (!task.manual && task.canApply !== false && task.intent === 'discuss' && task.reply && !task.approvedAt && task.delivery === 'read' && page) {
        controls.append(actionButton('确认按建议改稿', 'approve', task))
      }
      controls.append(actionButton('取消指令', 'cancel', task))
      article.append(controls)
    }
    historyPanel.append(article)
  }
}

async function request(room, body) {
  const headers = { Accept: 'application/json' }
  if (body) {
    if (!token) {
      const page = await fetch('/project', { cache: 'no-store' })
      const doc = new DOMParser().parseFromString(await page.text(), 'text/html')
      token = doc.querySelector(tokenSelector)?.content
      if (!token) throw new Error('请重新登录 Overleaf。')
    }
    headers['X-CSRF-Token'] = token
    headers['Content-Type'] = 'application/json'
  }
  const response = await fetch(endpoint + (room && !body ? '?room=' + room : ''), {
    method: body ? 'POST' : 'GET', cache: 'no-store', headers,
    body: body && JSON.stringify(body),
  })
  if (response.redirected) throw new Error('请重新登录 Overleaf。')
  const data = await response.json()
  if (!response.ok || (body && !data.ok)) throw new Error(data.error || '请求失败，请检查登录状态和论文权限。')
  return data
}

function renderDevice() {
  byId('devices').classList.toggle('online', online())
  const status = !connected ? '连接中断' : online() ? '在线' : '离线'
  const mode = needsPair() ? '待配对' : device?.automatic ? '原会话' : '仅收集'
  const summary = byId('device')
  if (device) {
    const label = device.label.replace(/ · [a-f0-9]{4}$/, '')
    summary.replaceChildren(element('span', status + ' · ' + mode), element('span', label, 'device-name'),
      element('span', device.room.slice(-4)))
  } else summary.textContent = '连接电脑'
  byId('devices').setAttribute('aria-label', '协作设备，' + (device ? [status, mode, device.label].join(' · ') : summary.textContent))
  pairForm.hidden = !needsPair()
  if (pairForm.hidden) pairInput.value = ''
  pairInput.disabled = sending || !online()
  updatePairButton()
  for (const button of byId('choices').querySelectorAll('button')) button.disabled = sending
  for (const button of historyPanel.querySelectorAll('button')) button.disabled = sending || !online() || needsPair()
  checkDraft()
}

function switchRoom(room) {
  pairInput.value = ''
  if (currentRoom) {
    drafts.set(currentRoom, { draft, text: instruction.value, intent: composer.elements.intent.value })
    if (panel.open && byId('pairing').hidden) panel.close()
  }
  resetPdf()
  clearSelection()
  currentRoom = room
  researchLink()
  const saved = drafts.get(room)
  draft = saved?.draft
  byId('replacement').value = draft?.replacement || ''
  instruction.value = saved?.text ?? ''
  composer.elements.intent.value = saved?.intent ?? 'discuss'
  unread = false
  const url = new URL(location.href)
  if (room) url.searchParams.set('room', room)
  else url.searchParams.delete('room')
  history.replaceState(null, '', url)
}

function applyState(data, force, requestedRoom) {
  // Keep a stale deep link pinned until the author explicitly chooses another session.
  const room = requestedRoom ?? data.room
  const changed = room !== currentRoom
  if (changed) switchRoom(room)
  const previous = device
  device = data.room === room ? data.devices.find(item => item.room === room) : undefined
  byId('title').textContent = data.title || '论文阅读'
  byId('title').title = byId('title').textContent
  document.title = byId('title').textContent + ' · VibeLeaf'
  if (JSON.stringify(state?.devices) !== JSON.stringify(data.devices) || changed) {
    byId('choices').replaceChildren(...data.devices.map(item => {
      const expires = new Date(item.expiresAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      const button = element('button')
      const mode = item.automatic ? item.paired ? '原会话自动处理' : '等待配对' : '仅收集待办'
      const expiry = item.expiresAt <= Date.now() ? '已到期' : expires + ' 到期'
      button.append(element('strong', item.label), element('span', item.online ? '在线' : '离线'),
        element('small', mode + ' · ' + expiry))
      button.setAttribute('aria-pressed', String(item.room === currentRoom))
      button.onclick = async () => {
        await refresh(true, item.room, false)
        if (panel.open && !pairForm.hidden) pairInput.focus()
      }
      return button
    }))
  }
  if (changed || previous?.automatic !== device?.automatic || JSON.stringify(state?.tasks) !== JSON.stringify(data.tasks)) {
    if (!changed && state && !(panel.open && !historyPanel.hidden)) unread = true
    const tasks = device ? data.tasks : []
    renderHistory(tasks)
    byId('count').textContent = tasks.length || ''
    byId('count').classList.toggle('new', unread)
  }
  state = data
  renderDevice()
  if (device?.pdfUrl && device.buildId) {
    openPdf(device, force).catch(error => {
      if (device?.room === data.room) empty('无法打开 PDF', error.message)
    })
  } else {
    if (!device && (activeBuild || loading)) {
      resetPdf()
      clearSelection()
    }
    if (sheets.length) return
    if (!device && currentRoom) empty('原会话已断开', '点下方「连接电脑」选择其他会话，或在电脑上重新开启手机协作。')
    else if (!device) empty('连接电脑阅读论文', '在电脑的 Codex 阅读器中开启「手机协作」，两端使用同一 Overleaf 账号。')
    else if (!online()) empty('电脑已离线', '请保持电脑唤醒，恢复连接后将自动刷新。')
    else empty('等待 PDF', '请在电脑上编译论文。现在也可以发起全文讨论。')
  }
}

async function refresh(force = false, room = currentRoom, reloadPdf = force) {
  if (pendingRequest) {
    if (!force) return
    await pendingRequest
  }
  byId('refresh').disabled = true
  pendingRequest = (async () => {
    try {
      const data = await request(room)
      connected = true
      byId('network').hidden = true
      applyState(data, reloadPdf, room)
      if (force && panel.open && !byId('pairing').hidden && !needsPair()) panel.close()
    } catch (error) {
      connected = false
      renderDevice()
      byId('network').hidden = false
      byId('network').textContent = '同步失败，正在重试。' + error.message
      if (panel.open) notice(error.message, true)
    } finally {
      pendingRequest = null
      byId('refresh').disabled = false
    }
  })()
  await pendingRequest
}

async function post(body) {
  if (sending || !online() || body.room !== currentRoom) return
  if (body.action !== 'pair' && needsPair()) return showDevices()
  sending = true
  notice('')
  byId('replacement').disabled = byId('close').disabled = instruction.disabled = composer.querySelector('fieldset').disabled = byId('whole').disabled = true
  renderDevice()
  try {
    await request(body.room, body)
    if (body.action === 'send') submissions.delete(body.room)
    if (body.room !== currentRoom) return
    if (body.action === 'send') {
      instruction.value = ''
      composer.elements.intent.value = 'discuss'
      clearSelection()
    }
    await refresh(true, currentRoom, false)
    if (body.room !== currentRoom) return
    if (body.action === 'pair') {
      if (device?.paired) toast('已配对，可以发送指令。')
      else notice('等待电脑确认配对。')
      return
    }
    if (body.action === 'send') {
      byId('receipts').click()
      if (state?.tasks.some(task => task._id === body.id)) return
    }
    notice(({
      send: device?.automatic ? '已提交，等待电脑收件。' : '已加入待办。', approve: '已提交改稿确认。',
      cancel: '已取消指令。', retry: '已提交重新投递请求。',
    })[body.action])
  } catch (error) {
    notice(error.message, true)
  } finally {
    sending = false
    byId('replacement').disabled = byId('close').disabled = instruction.disabled = composer.querySelector('fieldset').disabled = byId('whole').disabled = false
    renderDevice()
  }
}
function randomId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), n => n.toString(16).padStart(2, '0')).join('')
}
composer.onsubmit = event => {
  event.preventDefault()
  checkDraft()
  if (byId('send').disabled) return
  const payload = {
    action: 'send', room: currentRoom,
    buildId: draft?.buildId ?? device.buildId ?? '',
    selectedText: draft?.selectedText ?? '', points: draft?.points ?? [],
    instruction: composer.elements.intent.value === 'replace' ? draft.replacement.trim()
      : instruction.value.trim() || '请解释选区并给出建议，只讨论，不修改原文。',
    intent: composer.elements.intent.value,
  }
  // A lost response must not create a second task when the same draft is retried.
  const key = JSON.stringify(payload)
  const previous = submissions.get(currentRoom)
  const id = previous?.key === key ? previous.id : randomId()
  submissions.set(currentRoom, { key, id })
  post({ ...payload, id })
}
// A truncated link must never open an unrelated online session.
if (roomParam !== null && !currentRoom) location.replace('/mobile')
else {
  byId('refresh').onclick = () => refresh(true)
  refresh()
  setInterval(() => { if (!document.hidden && !sending) refresh() }, 5000)
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !sending) refresh()
  })
}
