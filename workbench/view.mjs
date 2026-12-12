import { App } from '@modelcontextprotocol/ext-apps'
import { t, translatePage } from '../image/locale.mjs'

// A host can render this panel in a sandbox with no cookie or reload support.
translatePage({
  '论文待办 · VibeLeaf': 'Paper tasks · VibeLeaf',
  '论文待办': 'Paper tasks',
  '上一条': 'Previous task',
  '下一条': 'Next task',
  '正在读取待办…': 'Loading tasks…',
  '切换待办': 'Switch tasks',
  '打开项目': 'Open project',
  '讨论选区': 'Discuss the selection',
  '补充问题，或留空讨论原文': 'Ask a question or leave blank to discuss the passage',
  '仅讨论，保留待办': 'Discussion only. Task stays open.',
  '发到当前会话': 'Send to chat',
})

const app = new App({ name: 'VibeLeaf', version: '0.6.0' })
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
const labels = { discuss: t('讨论', 'Discuss'), edit: t('改稿', 'Edit') }
const taskLabel = task => labels[task.intent] ?? t('选区', 'Selection')
const pageLabel = page => t(`第 ${page} 页`, `Page ${page}`)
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
  intent.textContent = taskLabel(task)
  const page = t(`PDF ${pageLabel(task.page)}`, `PDF page ${task.page}`)
  location.textContent = source ? `${page} · ${source.file}:${source.line}` : page
  instruction.textContent = task.instruction
  projectLink.hidden = !/^https?:\/\//i.test(task.projectUrl)
  if (!projectLink.hidden) projectLink.href = task.projectUrl
  sendLabel.textContent = capabilities?.message ? t('发到当前会话', 'Send to chat') : t('带入会话上下文', 'Add to context')
}

app.ontoolresult = result => {
  const selected = picker.value
  tasks = result.isError ? [] : result.structuredContent?.tasks ?? []
  picker.replaceChildren(...tasks.map(task =>
    new Option(`${taskLabel(task)} · ${pageLabel(task.page)} · ${task.instruction.slice(0, 85)}`, task.taskId)
  ))
  if (tasks.some(task => task.taskId === selected)) picker.value = selected
  if (result.isError) showStatus(t('读取失败，请在会话中查看原因。', 'Couldn’t load tasks. Check the chat for details.'), true)
  else showStatus(tasks.length ? '' : t(
    '暂无待办。在 PDF 中划词，选择此连接并点击「加入待办」。',
    'No pending tasks. Select text in the PDF, choose this connection and click “Add task”.'
  ))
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
    showStatus(t('客户端未打开链接，请从链接菜单打开。', 'Couldn’t open the project. Try opening it from the link menu.'), true)
  }
})

discussion.addEventListener('submit', async event => {
  event.preventDefault()
  const task = selectedTask()
  if (!task || send.disabled || discussion.hidden) return
  const text = note.value.trim() || t('请解释选区的意思，讨论论证和表述。', 'Explain the passage and discuss its argument and wording.')
  const reference = {
    projectId: task.projectId,
    taskId: task.taskId,
    page: task.page,
    locations: task.locations,
  }
  picker.disabled = true
  note.disabled = true
  send.disabled = true
  sendLabel.textContent = t('发送中…', 'Sending…')
  updatePager()
  showStatus('')
  try {
    if (capabilities.message) {
      const request = await app.sendMessage({
        role: 'user',
        content: [{
          type: 'text',
          text: t(
            `请用 task_read_context 读取此 VibeLeaf 选区，仅讨论，不修改原文或完成待办。项目 ${task.projectId}，待办 ${task.taskId}。`,
            `Use task_read_context to read this VibeLeaf selection. Discuss it only. Leave the manuscript unchanged and the task open. Project ${task.projectId}, task ${task.taskId}.`
          ) + '\n\n' + text,
        }],
      })
      if (request.isError) throw new Error('Host declined the message')
      showStatus(t('已发到当前会话。', 'Sent to this chat.'))
    } else {
      const result = await app.updateModelContext({
        structuredContent: { overleafSelection: reference, authorDiscussion: text },
      })
      if (result?.isError) throw new Error('Host declined the context')
      showStatus(t('已带入上下文。请在会话里发消息继续讨论。', 'Added to context. Send a message in the chat to continue.'))
    }
    drafts.delete(task.taskId)
    if (picker.value === task.taskId) note.value = ''
  } catch {
    showStatus(t('发送失败，已保留问题。请重试或在会话里查看待办。', 'Couldn’t send. Your draft is saved. Try again or open the task in the chat.'), true)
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
  showStatus(t('客户端未连接到论文待办。', 'Couldn’t connect to the task panel.'), true)
}
