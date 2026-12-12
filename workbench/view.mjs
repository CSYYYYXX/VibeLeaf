import { App } from '@modelcontextprotocol/ext-apps'

const app = new App({ name: 'VibeLeaf', version: '0.5.0' })
const tasksPanel = document.getElementById('tasks')
const picker = document.getElementById('task')
const status = document.getElementById('status')
const location = document.getElementById('location')
const instruction = document.getElementById('instruction')
const intent = document.getElementById('intent')
const projectLink = document.getElementById('project-link')
const discussion = document.getElementById('discussion')
const note = document.getElementById('message')
const send = document.getElementById('send')
const sendLabel = document.getElementById('send-label')
const count = document.getElementById('count')
const pager = document.getElementById('pager')
const previous = document.getElementById('previous')
const next = document.getElementById('next')
const labels = { discuss: '讨论', edit: '改稿' }
const drafts = new Map()
let tasks = []
let capabilities

function showStatus(message, error = false) {
  status.textContent = message
  status.toggleAttribute('data-error', error)
}

function selectedTask() {
  return tasks.find(task => task.taskId === picker.value)
}

function updatePager() {
  const index = picker.selectedIndex
  pager.hidden = tasks.length < 2
  picker.hidden = tasks.length < 2
  count.textContent = tasks.length > 1 ? `${index + 1} / ${tasks.length}` : ''
  previous.disabled = picker.disabled || index <= 0
  next.disabled = picker.disabled || index >= tasks.length - 1
}

function updateSelection() {
  const task = selectedTask()
  updatePager()
  tasksPanel.hidden = !task
  discussion.hidden = !task || !(capabilities?.message || capabilities?.updateModelContext)
  if (!task) return
  note.value = drafts.get(task.taskId) ?? ''
  const source = task.locations?.[0]
  intent.textContent = labels[task.intent] ?? '选区'
  location.textContent = source
    ? `PDF 第 ${task.page} 页 · ${source.file}:${source.line}`
    : `PDF 第 ${task.page} 页`
  instruction.textContent = task.instruction
  projectLink.hidden = !/^https?:\/\//i.test(task.projectUrl)
  if (!projectLink.hidden) projectLink.href = task.projectUrl
  sendLabel.textContent = capabilities?.message ? '发到当前会话' : '带入会话上下文'
}

app.ontoolresult = result => {
  const selected = picker.value
  tasks = result.isError ? [] : result.structuredContent?.tasks ?? []
  picker.replaceChildren(...tasks.map(task =>
    new Option(`${labels[task.intent] ?? '选区'} · 第 ${task.page} 页 · ${task.instruction.slice(0, 85)}`, task.taskId)
  ))
  if (tasks.some(task => task.taskId === selected)) picker.value = selected
  if (result.isError) showStatus('读取失败，请在会话中查看原因。', true)
  else showStatus(tasks.length ? '' : '暂无待办。在 PDF 中划词，选择此连接并点击「加入待办」。')
  updateSelection()
}

note.addEventListener('input', () => drafts.set(picker.value, note.value))
note.addEventListener('keydown', event => {
  if (!event.isComposing && event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    discussion.requestSubmit()
  }
})

function choose(index) {
  if (picker.disabled || !tasks[index]) return
  picker.selectedIndex = index
  showStatus('')
  updateSelection()
}

picker.addEventListener('change', () => choose(picker.selectedIndex))
previous.addEventListener('click', () => choose(picker.selectedIndex - 1))
next.addEventListener('click', () => choose(picker.selectedIndex + 1))
projectLink.addEventListener('click', async event => {
  if (!capabilities?.openLinks) return
  event.preventDefault()
  try {
    const result = await app.openLink({ url: projectLink.href })
    if (result.isError) throw new Error('Host declined the link')
  } catch {
    showStatus('客户端未打开链接，请从链接菜单打开。', true)
  }
})

discussion.addEventListener('submit', async event => {
  event.preventDefault()
  const task = selectedTask()
  if (!task || send.disabled || discussion.hidden) return
  const text = note.value.trim() || '请解释选区的意思，讨论论证和表述。'
  const reference = {
    projectId: task.projectId,
    taskId: task.taskId,
    page: task.page,
    locations: task.locations,
  }
  picker.disabled = true
  note.disabled = true
  send.disabled = true
  sendLabel.textContent = '发送中…'
  updatePager()
  showStatus('')
  try {
    if (capabilities.message) {
      const request = await app.sendMessage({
        role: 'user',
        content: [{
          type: 'text',
          text: `请用 task_read_context 读取此 VibeLeaf 选区，仅讨论，不修改原文或完成待办。项目 ${task.projectId}，待办 ${task.taskId}。\n\n${text}`,
        }],
      })
      if (request.isError) throw new Error('Host declined the message')
      showStatus('已发到当前会话。')
    } else {
      const result = await app.updateModelContext({
        structuredContent: { overleafSelection: reference, authorDiscussion: text },
      })
      if (result?.isError) throw new Error('Host declined the context')
      showStatus('已带入上下文。请在会话里发消息继续讨论。')
    }
    drafts.delete(task.taskId)
    if (picker.value === task.taskId) note.value = ''
  } catch {
    showStatus('发送失败，已保留问题。请重试或在会话里查看待办。', true)
  } finally {
    picker.disabled = false
    note.disabled = false
    send.disabled = false
    updateSelection()
  }
})

try {
  await app.connect()
  capabilities = app.getHostCapabilities()
  updateSelection()
} catch {
  showStatus('客户端未连接到论文待办。', true)
}
