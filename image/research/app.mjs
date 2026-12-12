import { en, locale, t, translatePage, bindLanguage } from '/vibeleaf-locale.mjs'

translatePage({
  '投稿与协作 · VibeLeaf': 'Submission workspace · VibeLeaf',
  '返回论文': 'Back to paper', '刷新': 'Refresh', '管理插件': 'Plugins', '投稿与协作': 'Submission workspace',
  '导出日历': 'Export calendar', '正在加载项目…': 'Loading project…', '研究插件': 'Project plugins',
  '项目提醒': 'Project reminders', '只看我负责的': 'Assigned to me', '截止日期月历': 'Deadline calendar',
  '截止日期': 'Deadlines', '上个月': 'Previous month', '下个月': 'Next month', '待完成': 'Open deadline',
  '回到本月': 'This month', '日期按各事项的截止时区标注。': 'Each deadline uses its own time zone.',
  '关闭': 'Close', '取消': 'Cancel', '保存': 'Save',
})

// Keep the plugin protocol and stored enum values independent of the UI language.
const pluginText = {
  submission: {
    title: 'Deadlines', action: 'Add deadline', placeholder: 'Conference, journal, or milestone',
    empty: 'Add a deadline in the venue’s time zone to start the countdown.',
    labels: { stage: 'Stage', link: 'Submission link' },
  },
  assignment: {
    title: 'Tasks', action: 'Assign task', placeholder: 'Check the results in Table 2',
    empty: 'Assign writing, review, or formatting tasks to your coauthors.',
    labels: { section: 'Section', details: 'Completion criteria' },
  },
  evidence: {
    title: 'Evidence', action: 'Add evidence', placeholder: 'Claim, figure, or table to verify',
    empty: 'Record the sources, experiments, or datasets behind each claim so your coauthors can verify it.',
    labels: { reference: 'Reference, experiment, or data version', link: 'Source link', notes: 'Review notes' },
  },
}
const stages = {
  '摘要': 'Abstract', '全文': 'Full paper', '补充材料': 'Supplementary material', '答辩': 'Rebuttal',
  '修订': 'Revision', '终稿': 'Camera-ready', '其他': 'Other',
}
function displayPlugin(plugin) {
  if (!en || !Object.hasOwn(pluginText, plugin.id)) return plugin
  const { labels, ...text } = pluginText[plugin.id]
  return { ...plugin, ...text, fields: plugin.fields.map(field => ({
    ...field, label: labels[field.key] ?? field.label,
  })) }
}
function displayOption(field, value) {
  return en && active.id === 'submission' && field.key === 'stage' ? stages[value] ?? value : value
}

const $ = selector => document.querySelector(selector)
const pagePath = location.pathname.replace(/\/$/, '')
const local = pagePath === '/plugins'
const endpoint = local ? '/api/plugins' : pagePath + '/state'
const params = new URLSearchParams(location.search)
const room = params.get('room')
const mobilePath = params.get('from') === 'mobile'
  ? '/mobile' + (/^[a-f0-9]{24}$/.test(room) ? '?room=' + room : '') : ''
const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone
const dateOptions = {
  year: 'numeric', month: en ? 'short' : '2-digit', day: en ? 'numeric' : '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}
const localTime = new Intl.DateTimeFormat(locale, dateOptions)
const wallTime = new Intl.DateTimeFormat(locale, { ...dateOptions, timeZone: 'UTC' })
const channelNames = { email: t('邮件', 'Email'), feishu: t('飞书群', 'Feishu') }
const statuses = { scheduled: t('待发送', 'scheduled'), retry: t('等待重试', 'retry pending'), failed: t('发送失败', 'failed'), sending: t('发送中', 'sending'), sent: t('已发送', 'sent'), expired: t('已过期', 'expired') }
const leadOptions = [[0, t('关闭', 'Off')], [15, t('提前 15 分钟', '15 minutes before')], [60, t('提前 1 小时', '1 hour before')], [360, t('提前 6 小时', '6 hours before')],
  [1440, t('提前 1 天', '1 day before')], [4320, t('提前 3 天', '3 days before')], [10080, t('提前 7 天', '1 week before')], [20160, t('提前 14 天', '2 weeks before')]]
const dialog = $('#dialog')
const fields = $('#fields')
const narrow = matchMedia('(max-width: 780px)')
const calendar = $('#calendar')
calendar.open = !narrow.matches
narrow.addEventListener('change', () => { calendar.open = !narrow.matches })
const csrfSelector = 'meta[name="ol-csrfToken"]'
let token = $(csrfSelector)?.content
let state
let localProject
let active
let saving = false
let loading = false
let edited
let month

$('[data-vl-language]').addEventListener('click', event => {
  if (saving || dialog.open) event.preventDefault()
})
bindLanguage()

function element(tag, text = '', css = '') {
  const node = document.createElement(tag)
  node.textContent = text
  if (css) node.className = css
  return node
}

function button(text, onClick, css) {
  const node = element('button', text, css)
  node.type = 'button'
  node.onclick = onClick
  return node
}

async function request(body) {
  const headers = { Accept: 'application/json' }
  if (local) headers['X-VibeLeaf-Lang'] = locale
  if (body) {
    if (!local && !token) {
      const page = await fetch('/project', { cache: 'no-store' })
      const doc = new DOMParser().parseFromString(await page.text(), 'text/html')
      token = doc.querySelector(csrfSelector)?.content
      if (!token) throw new Error(t('登录已过期，请重新登录 Overleaf。', 'Session expired. Sign in to Overleaf again.'))
    }
    if (!local) headers['X-CSRF-Token'] = token
    if (local && localProject) headers['X-Paper-Project'] = localProject
    headers['Content-Type'] = 'application/json'
    headers['X-Paper-Request'] = '1'
  }
  const response = await fetch(endpoint, {
    method: body ? 'POST' : 'GET', cache: 'no-store', headers,
    body: body && JSON.stringify({ ...body, version: state.version }),
  })
  if (response.redirected) throw new Error(t('登录已过期，请重新登录 Overleaf。', 'Session expired. Sign in to Overleaf again.'))
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error || t('读取失败，请确认登录状态和论文权限。', 'Could not load the project. Check your sign-in and editing permissions.'))
  if (local && data.projectId) {
    if (localProject && data.projectId !== localProject) {
      throw new Error(t('阅读器已切换论文，请重新打开「投稿与协作」。', 'The reader switched to a different paper. Reopen the submission workspace.'))
    }
    localProject = data.projectId
  }
  return data
}

async function sync(body) {
  if (saving || (!body && (dialog.open || loading))) return
  if (body) {
    saving = true
    $('#save').disabled = true
    fields.inert = true
  } else loading = true
  $('#reload').disabled = true
  try {
    const data = await request(body)
    if (data.preview) {
      $('#preview').textContent = data.preview
      $('#preview').hidden = false
      $('#error').textContent = ''
      $('#preview').scrollIntoView({ block: 'nearest' })
      return
    }
    if (!data.plugins) throw new Error(t('无法读取项目插件，请刷新重试。', 'Could not load project plugins. Refresh and try again.'))
    if (body) {
      dialog.close()
      if (body.action === 'save') {
        month = body.entry.date?.slice(0, 7)
        if (body.entry.assignee !== data.me) $('#mine').checked = false
      }
    } else if (dialog.open || saving || data.version < state?.version) return
    $('#message').classList.remove('error')
    $('#message').textContent = ''
    if (!body && active && JSON.stringify(data) === JSON.stringify(state)) {
      updateClocks()
      return
    }
    state = data
    render()
  } catch (error) {
    const target = $(dialog.open ? '#error' : '#message')
    target.textContent = error.message
    target.classList.add('error')
    target.scrollIntoView({ block: 'nearest' })
  } finally {
    if (body) {
      saving = false
      fields.inert = false
      $('#save').disabled = false
    } else loading = false
    $('#reload').disabled = saving || loading
  }
}

function memberName(id) {
  if (!id) return t('全体作者', 'All authors')
  const member = state.members.find(item => item.id === id)
  return member ? member.label + (id === state.me ? t('（我）', ' (me)') : '') : t('已离开项目的成员', 'Former coauthor')
}

function dueDate(entry) {
  const date = en ? wallTime.format(new Date(entry.date + 'Z')) : entry.date.replace('T', ' ')
  return date + ' ' + entry.zone
}

function formatLocal(time) {
  return localTime.format(time)
}

function updateClocks() {
  const now = Date.now()
  for (const clock of document.querySelectorAll('[data-due]')) {
    const delay = Number(clock.dataset.due) - now
    const minutes = Math.ceil(Math.abs(delay) / 60000)
    const hours = Math.floor(minutes / 60)
    const label = hours >= 24 ? Math.floor(hours / 24) + t(' 天 ', 'd ') + (hours % 24) + t(' 小时', 'h') :
      hours ? hours + t(' 小时 ', 'h ') + (minutes % 60) + t(' 分钟', 'm') : minutes + t(' 分钟', 'm')
    clock.textContent = delay > 0 ? t('还剩 ' + label, label + ' left') : t('已逾期 ' + label, label + ' overdue')
    clock.classList.toggle('late', delay <= 0)
  }
  const alerts = state.entries.filter(entry => !state.disabled.includes(entry.type) && !entry.done &&
    entry.remindAt && entry.remindAt <= now && entry.due > now && (!entry.assignee || entry.assignee === state.me))
  $('#alerts').hidden = !alerts.length
  $('#alerts').replaceChildren(...alerts.map(item => element('p', t('即将截止 · ', 'Due soon · ') + item.title + ' · ' + dueDate(item))))
}

function entryRow(entry) {
  const row = element('article', '', entry.done ? 'done' : '')
  row.tabIndex = -1
  row.id = 'entry-' + entry.id
  const body = element('div')
  body.append(element('h3', entry.title))
  if (entry.date) {
    const time = element('p', dueDate(entry), 'time')
    if (entry.zone !== browserZone) time.append(element('span', t('本地 ', 'Local · ') + formatLocal(entry.due)))
    body.append(time)
  }
  const details = []
  const notes = []
  if (entry.assignee || active.scheduled) details.push(memberName(entry.assignee))
  for (const field of active.fields) {
    const value = entry.fields[field.key]
    if (!value) continue
    if (field.type === 'url') {
      if (!/^https?:\/\//i.test(value)) continue
      const link = element('a', field.label + ' ↗')
      link.href = value
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      notes.push(link)
    } else if (field.type === 'textarea') notes.push(element('p', value, 'notes'))
    else details.push(field.type === 'select' ? displayOption(field, value) : value)
  }
  if (details.length) body.append(element('p', details.join(' · ')))
  body.append(...notes)
  if (!entry.done && entry.lead) {
    const deliveries = state.receipts.filter(receipt => receipt.entryId === entry.id)
      .map(receipt => channelNames[receipt.channel] + t('', ' ') + statuses[receipt.status])
    body.append(element('p', [t('站内提醒 ', 'In-app reminder · ') + formatLocal(entry.remindAt), ...deliveries].join(' · ')))
  }
  row.append(body)
  if (entry.done) row.append(element('small', t('已完成', 'Done')))
  else if (entry.due) {
    const clock = element('span', '', 'countdown')
    clock.dataset.due = entry.due
    row.append(clock)
  }
  const controls = element('div', '', 'actions')
  const editable = state.owner || !entry.channels.length
  if (editable || (!entry.done && entry.assignee === state.me)) {
    const doneLabel = active.id === 'evidence' ? t('完成复核', 'Mark verified') : t('标记完成', 'Mark done')
    controls.append(button(entry.done ? t('重新打开', 'Reopen') : doneLabel, () => sync({ action: 'complete', id: entry.id, done: !entry.done })))
  }
  if (editable) {
    controls.append(button(t('编辑', 'Edit'), () => openEditor(entry)))
    controls.append(button(t('删除', 'Delete'), () => {
      const reminder = entry.lead && !entry.done ? t('尚未发出的提醒也会取消。', ' This will cancel any unsent reminders.') : ''
      if (confirm(t('从项目中删除「' + entry.title + '」？', 'Delete “' + entry.title + '” from this project?') + reminder)) sync({ action: 'delete', id: entry.id })
    }, 'danger'))
  }
  if (controls.childElementCount) row.append(controls)
  return row
}

function activeEntries() {
  return state.entries.filter(item => item.type === active.id && (!$('#mine').checked || item.assignee === state.me))
    .sort((a, b) => Number(Boolean(a.done)) - Number(Boolean(b.done)) || (a.due ?? 0) - (b.due ?? 0))
}

function localDate() {
  const now = new Date()
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-')
}

function renderMonth(items) {
  // Use the submitted wall date, so a late AoE deadline stays on the conference's calendar day.
  const today = localDate()
  month ??= items.find(entry => entry.due > Date.now())?.date.slice(0, 7) ?? today.slice(0, 7)
  const [year, number] = month.split('-').map(Number)
  $('#month').textContent = new Date(year, number - 1, 1).toLocaleDateString(locale, { year: 'numeric', month: 'long' })
  const days = $('#days')
  const weekdays = en ? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] : [...'一二三四五六日']
  days.replaceChildren(...weekdays.map(weekday => element('small', weekday)))
  const offset = (new Date(year, number - 1, 1).getDay() + 6) % 7
  for (let i = 0; i < offset; i++) days.append(element('span'))
  const count = new Date(year, number, 0).getDate()
  for (let d = 1; d <= count; d++) {
    const date = month + '-' + String(d).padStart(2, '0')
    const due = items.filter(entry => entry.date.startsWith(date))
    const day = due.length ? button(d, () => {
      const target = $('#entry-' + due[0].id)
      target.focus({ preventScroll: true })
      target.scrollIntoView({ block: 'center' })
    }) : element('span', d)
    if (date === today) day.setAttribute('aria-current', 'date')
    if (due.length) {
      day.title = due.map(entry => entry.title).join(t('、', ', '))
      day.setAttribute('aria-label', date + t('，' + due.length + ' 项待完成，跳至', ', ' + due.length + ' open. Go to ') + due[0].title)
    }
    days.append(day)
  }
}

function changeMonth(step) {
  const [year, number] = month.split('-').map(Number)
  month = step ? new Date(Date.UTC(year, number - 1 + step, 1)).toISOString().slice(0, 7) : localDate().slice(0, 7)
  renderMonth(activeEntries().filter(item => !item.done))
}

function emptyState() {
  const blank = element('div', '', 'empty')
  if ($('#mine').checked) {
    blank.append(element('strong', t('暂无分给我的事项', 'Nothing assigned to you yet')), button(t('查看全部', 'Show all'), () => {
      $('#mine').checked = false
      render()
      $('#mine').focus()
    }))
  } else {
    const titles = { submission: t('还没有截稿时间', 'No deadlines yet'), assignment: t('还没有分配任务', 'No tasks yet'), evidence: t('还没有记录论据', 'No evidence yet') }
    blank.append(element('strong', titles[active.id] ?? t('暂无记录', 'No entries yet')), element('p', active.empty))
  }
  return blank
}

function render() {
  const focused = document.activeElement
  const oldRow = focused.closest('article')
  $('#paper').textContent = state.project.title
  $('#paper').title = state.project.title
  document.title = state.project.title + t(' · 投稿与协作 · VibeLeaf', ' · Submission workspace · VibeLeaf')
  $('#back').href = local ? '/' : '/project/' + state.project.id + mobilePath
  $('#settings').hidden = !state.owner
  const enabled = state.plugins.filter(plugin => !state.disabled.includes(plugin.id)).map(displayPlugin)
  const previous = active?.id
  active = enabled.find(plugin => plugin.id === active?.id) || enabled[0]
  if (active?.id !== previous) month = undefined
  $('#tabs').replaceChildren(...enabled.map(plugin => {
    const tab = button(plugin.title, () => {
      if (active === plugin) return
      active = plugin
      month = undefined
      $('#mine').checked = false
      render()
      $('#tabs [aria-current]').focus()
    })
    const count = state.entries.filter(item => item.type === plugin.id && !item.done).length
    if (count) tab.append(element('small', count))
    if (active === plugin) tab.setAttribute('aria-current', 'page')
    return tab
  }))
  $('#content').hidden = $('#add').hidden = !active
  if (!active) {
    $('#export').hidden = true
    $('#message').textContent = t('本项目的插件都已关闭。', 'All plugins are disabled for this project.')
    $('#alerts').hidden = true
    return
  }
  $('#filter').hidden = !state.entries.some(item => item.type === active.id && item.assignee)
  if ($('#filter').hidden) $('#mine').checked = false
  const items = activeEntries()
  const pending = items.filter(item => !item.done)
  const done = items.length - pending.length
  $('#heading').textContent = pending.length + (active.id === 'evidence' ? t(' 项待复核', ' to verify') : t(' 项待完成', ' open')) +
    (done ? ' · ' + done + t(' 项已完成', ' done') : '')
  $('#add-label').textContent = active.action
  $('#export').hidden = !active.scheduled || !pending.length
  $('#export').title = t('导出当前显示的 ' + pending.length + ' 项待办为 ICS 文件',
    'Export visible deadlines to an ICS file (' + pending.length + ')')
  $('#entries').replaceChildren(...(items.length ? items.map(entryRow) : [emptyState()]))
  calendar.hidden = !active.scheduled
  if (active.scheduled) renderMonth(pending)
  updateClocks()
  if (oldRow) ($('#' + oldRow.id) || $('#add')).focus({ preventScroll: true })
}

function input(label, name, type, value, required = false, options = []) {
  const wrapper = element('label', label)
  const control = element(type === 'select' || type === 'textarea' ? type : 'input')
  if (control.tagName === 'INPUT') control.type = type
  if (type === 'select') {
    for (const option of options) {
      const [key, text] = Array.isArray(option) ? option : [option, option]
      control.add(new Option(text, key))
    }
  }
  if (type === 'text' || type === 'textarea' || type === 'url') {
    control.maxLength = type === 'textarea' ? 2000 : type === 'url' ? 1500 : 240
  }
  control.name = name
  if (value != null) control.value = String(value)
  control.required = required
  wrapper.append(control)
  return wrapper
}

function checkbox(text, checked, disabled) {
  const label = element('label', '', 'choice')
  const control = element('input')
  control.type = 'checkbox'
  control.checked = checked
  control.disabled = disabled
  label.append(control, text)
  return label
}

function resetDialog(title) {
  $('#dialog-title').textContent = title
  $('#error').textContent = ''
  $('#preview').hidden = true
  fields.replaceChildren()
  $('#save').hidden = false
  $('#cancel').textContent = t('取消', 'Cancel')
}

function reminderFields(entry) {
  const group = element('div', '', 'reminders')
  const lead = input(t('站内提醒', 'In-app reminder'), 'lead', 'select', entry?.lead ?? 1440, true, leadOptions)
  const options = []
  const unavailable = []
  group.append(lead)
  for (const [name, label] of Object.entries(channelNames)) {
    if (!state.channels[name]) {
      unavailable.push(label)
      continue
    }
    if (!state.owner) continue
    const check = checkbox(name === 'email' ? t('邮件提醒负责人', 'Email the assignee') : t('提醒项目飞书群', 'Notify the project’s Feishu group'), entry?.channels.includes(name), false)
    check.firstChild.name = name
    options.push(check.firstChild)
    group.append(check)
  }
  if (unavailable.length) group.append(element('p', t(unavailable.join('和') + '提醒尚未配置。', unavailable.join(' and ') + ' reminders are not configured.'), 'hint'))
  if (!state.owner && Object.values(state.channels).some(Boolean)) {
    group.append(element('p', t('只有项目所有者可以设置外部提醒。', 'Only the project owner can set up external reminders.'), 'hint'))
  }
  const preview = button(t('预览提醒', 'Preview reminder'), () => {
    if ($('#form').reportValidity()) sync({ action: 'preview', entry: formEntry() })
  })
  const update = () => {
    const off = lead.lastChild.value === '0'
    preview.disabled = off
    for (const check of options) check.disabled = off
  }
  lead.lastChild.onchange = update
  update()
  group.append(preview)
  return group
}

function openEditor(entry) {
  if (saving) return
  edited = entry?.id || Array.from(crypto.getRandomValues(new Uint8Array(12)), n => n.toString(16).padStart(2, '0')).join('')
  resetDialog(entry ? t('编辑事项', 'Edit item') : active.action)
  const title = input(t('事项名称', 'Title'), 'title', 'text', entry?.title, true)
  title.lastChild.autofocus = true
  title.lastChild.placeholder = active.placeholder
  title.lastChild.maxLength = 140
  fields.append(title)
  for (const field of active.fields) {
    fields.append(input(field.label + (field.optional ? t(' · 可选', ' · optional') : ''), 'field-' + field.key,
      field.type, entry?.fields[field.key], !field.optional, field.options?.map(value => [value, displayOption(field, value)])))
  }
  const members = state.members.map(member => [member.id, member.label + (member.id === state.me ? t('（我）', ' (me)') : '')])
  if (!active.assigned) members.unshift(['', t('全体作者', 'All authors')])
  fields.append(input(t('负责人', 'Assignee'), 'assignee', 'select', entry?.assignee || (active.assigned ? state.me : ''), active.assigned, members))
  if (active.scheduled) {
    const zones = [...new Set(['AoE', 'Asia/Shanghai', 'UTC', browserZone, entry?.zone,
      ...Intl.supportedValuesOf('timeZone')].filter(Boolean))]
    const grid = element('div', '', 'grid')
    grid.append(input(t('截止日期与时间', 'Due date and time'), 'date', 'datetime-local', entry?.date, true),
      input(t('截止时区', 'Time zone'), 'zone', 'select', entry?.zone ?? (active.id === 'submission' ? 'AoE' : browserZone), true,
        zones.map(zone => [zone, zone === 'AoE' ? 'AoE · UTC−12' : zone])))
    fields.append(grid, reminderFields(entry))
  }
  dialog.showModal()
}

function formEntry() {
  const data = new FormData($('#form'))
  const entry = {
    id: edited, title: data.get('title'), type: active.id, assignee: data.get('assignee') || null,
    fields: Object.fromEntries(active.fields.map(field => [field.key, data.get('field-' + field.key)])),
  }
  if (active.scheduled) {
    entry.date = data.get('date')
    entry.zone = data.get('zone')
    entry.lead = Number(data.get('lead'))
    entry.channels = Object.keys(channelNames).filter(channel => data.has(channel))
  }
  return entry
}

function manage() {
  if (saving) return
  resetDialog(t('管理项目插件', 'Project plugins'))
  $('#save').hidden = true
  $('#cancel').textContent = t('关闭', 'Close')
  fields.append(element('p', t('所有作者共用此设置。关闭插件会暂停提醒，已有记录会保留。', 'These settings apply to all coauthors. Disabling a plugin pauses reminders and keeps existing entries.'), 'hint'))
  for (const plugin of state.plugins) {
    const group = element('div', '', 'heading plugin')
    const enabled = !state.disabled.includes(plugin.id)
    group.append(element('strong', displayPlugin(plugin).title), button(enabled ? t('关闭插件', 'Disable') : t('启用插件', 'Enable'), () => {
      if (!enabled && state.entries.some(entry => entry.type === plugin.id && !entry.done && entry.channels.length) &&
          !confirm(t('启用后将恢复此插件已配置的外部提醒。继续？', 'Enabling this plugin will resume external reminders. Continue?'))) return
      sync({ action: 'toggle', type: plugin.id, enabled: !enabled })
    }))
    fields.append(group)
  }
  dialog.showModal()
}

function exportCalendar() {
  const stamp = milliseconds => new Date(milliseconds).toISOString().slice(0, 19).replace(/[-:]/g, '') + 'Z'
  const escape = text => text.replace(/[\\;,]/g, char => '\\' + char).replace(/\r?\n/g, '\\n')
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//VibeLeaf//Submission Calendar//' + t('ZH', 'EN')]
  for (const entry of activeEntries().filter(item => !item.done)) {
    // Keep the UID namespace stable for calendars imported before the rename.
    lines.push('BEGIN:VEVENT', 'UID:' + entry.id + '@vibe-research', 'DTSTAMP:' + stamp(Date.now()),
      'DTSTART:' + stamp(entry.due), 'SUMMARY:' + escape(entry.title),
      'DESCRIPTION:' + escape(state.project.title + ' · ' + dueDate(entry) + ' · ' + memberName(entry.assignee)))
    if (entry.lead) lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT' + entry.lead + 'M',
      'DESCRIPTION:' + escape(entry.title), 'END:VALARM')
    lines.push('END:VEVENT')
  }
  lines.push('END:VCALENDAR', '')
  const encoder = new TextEncoder()
  function fold(line) {
    let length = 0
    let output = ''
    for (const character of line) {
      const bytes = encoder.encode(character).length
      if (length + bytes > 75) { output += '\r\n '; length = 1 }
      output += character
      length += bytes
    }
    return output
  }
  const link = element('a')
  link.download = 'research.ics'
  link.href = URL.createObjectURL(new Blob([lines.map(fold).join('\r\n')], { type: 'text/calendar;charset=utf-8' }))
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

$('#add').onclick = () => openEditor()
$('#mine').onchange = () => {
  month = undefined
  render()
}
$('#previous').onclick = () => changeMonth(-1)
$('#today').onclick = () => changeMonth(0)
$('#next').onclick = () => changeMonth(1)
$('#reload').onclick = () => sync()
$('#settings').onclick = manage
$('#export').onclick = exportCalendar
$('#cancel').onclick = $('#close').onclick = () => { if (!saving) dialog.close() }
dialog.oncancel = event => { if (saving) event.preventDefault() }
$('#form').oninput = () => {
  $('#preview').hidden = true
  $('#error').textContent = ''
}
$('#form').onsubmit = event => {
  event.preventDefault()
  if ($('#save').hidden) return
  const entry = formEntry()
  if (entry.channels?.length) {
    if (entry.channels.includes('email') && !entry.assignee) {
      $('#error').textContent = t('发送邮件提醒需要先指定一位负责人。', 'Choose an assignee for email reminders.')
      $('#form').elements.assignee.focus()
      return
    }
    const destinations = entry.channels.map(name => name === 'email' ? t('负责人 ' + memberName(entry.assignee) + ' 的邮箱', memberName(entry.assignee) + ' by email') : t('本项目的飞书群', 'the project’s Feishu group'))
    if (!confirm(t('保存后将按时向' + destinations.join('和') + '发送提醒。若已到提醒时间，将在近期发出。继续？',
      'Notify ' + destinations.join(' and ') + ' at the scheduled time? Past reminders will go out shortly.'))) return
  }
  sync({ action: 'save', entry })
}
setInterval(() => { if (state && !document.hidden) updateClocks() }, 15000)
setInterval(() => { if (!document.hidden) sync() }, 60000)
document.addEventListener('visibilitychange', () => { if (!document.hidden) sync() })
sync()
