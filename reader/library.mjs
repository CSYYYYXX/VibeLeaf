const byId = id => document.getElementById(id)
const query = byId('query')
const papers = byId('papers')
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
let pending
let timer
let opening = false
let projects = []
const saved = JSON.parse(sessionStorage.getItem('vibeleaf-library') || '{}')
let order = saved.order || 'date'
let ascending = saved.ascending ?? false
query.value = saved.search || ''

function webUrl(value) {
  const url = new URL(value, location.origin)
  if (!value || !['https:', 'http:'].includes(url.protocol)) throw new Error('论文链接无效。')
  return url.href
}

async function request(path, options) {
  const response = await fetch(path, { cache: 'no-store', ...options })
  const data = await response.json()
  if (!response.ok || data.error) throw new Error(data.error || '无法连接到 Overleaf，请检查登录状态。')
  return data
}

async function openReader(project, row) {
  if (opening) return
  opening = true
  sessionStorage.setItem('vibeleaf-library', JSON.stringify({ search: query.value, order, ascending }))
  const title = row.querySelector('.open span')
  const error = row.querySelector('.error')
  for (const alert of papers.querySelectorAll('.error')) alert.hidden = true
  row.setAttribute('aria-busy', 'true')
  papers.setAttribute('aria-busy', 'true')
  title.textContent = '打开中…'
  for (const button of papers.querySelectorAll('button')) button.disabled = true
  query.disabled = byId('refresh').disabled = true
  try {
    const data = await request('/api/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Paper-Request': '1', 'X-Paper-Project': project.id },
      body: JSON.stringify({ projectId: project.id }),
    })
    location.replace(webUrl(data.url))
  } catch (cause) {
    error.textContent = cause.message
    error.hidden = false
    title.textContent = '阅读'
    row.removeAttribute('aria-busy')
    papers.removeAttribute('aria-busy')
    for (const button of papers.querySelectorAll('button')) button.disabled = false
    query.disabled = byId('refresh').disabled = false
    opening = false
    row.querySelector('.open').focus({ preventScroll: true })
  }
}

function paperRow(project) {
  const row = byId('paper').content.firstElementChild.cloneNode(true)
  const name = project.name || '未命名论文'
  row.querySelector('.paper-title').textContent = name
  if (sessionStorage.getItem('vibeleaf-draft:' + project.id)) {
    const note = document.createElement('small')
    note.textContent = '草稿'
    row.querySelector('.name').append(note)
  }
  for (const button of row.querySelectorAll('button')) {
    button.title = '在当前会话中阅读'
    if (button.classList.contains('open')) button.setAttribute('aria-label', '阅读「' + name + '」')
    button.onclick = () => openReader(project, row)
  }
  const link = row.querySelector('a')
  link.href = webUrl(project.projectUrl)
  link.title = '在 Overleaf 中打开源码'
  link.setAttribute('aria-label', '打开「' + name + '」的源码')
  const time = row.querySelector('time')
  const updated = new Date(project.lastUpdated)
  if (project.lastUpdated && Number.isFinite(updated.getTime())) {
    time.dateTime = updated.toISOString()
    time.textContent = dateFormat.format(updated)
    time.title = '最后修改于 ' + updated.toLocaleString('zh-CN')
  } else time.textContent = '—'
  return row
}

function message(text, action) {
  byId('status').textContent = text
  byId('message').hidden = !text
  byId('empty-mark').toggleAttribute('hidden', action !== 'import')
  byId('import').hidden = action !== 'import'
  byId('retry').hidden = action !== 'retry'
  byId('reset').hidden = action !== 'reset'
}

const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

function displayProjects() {
  for (const button of document.querySelectorAll('[data-sort]')) {
    const selected = order === button.dataset.sort
    button.classList.toggle('current', selected)
    button.classList.toggle('ascending', selected && ascending)
    button.setAttribute('aria-pressed', String(selected))
    button.title = selected ? (ascending ? '切换为降序' : '切换为升序') : '按' + button.textContent + '排序'
  }
  const ordered = [...projects].sort((a, b) => {
    if (order === 'name') return collator.compare(a.name, b.name) * (ascending ? 1 : -1)
    const first = Date.parse(a.lastUpdated)
    const second = Date.parse(b.lastUpdated)
    if (!Number.isFinite(first) || !Number.isFinite(second)) {
      return Number.isFinite(second) - Number.isFinite(first)
    }
    return ascending ? first - second : second - first
  })
  papers.replaceChildren(...ordered.map(paperRow))
}

for (const button of document.querySelectorAll('[data-sort]')) {
  button.onclick = () => {
    if (opening || byId('library').getAttribute('aria-busy') === 'true') return
    const key = button.dataset.sort
    ascending = order === key ? !ascending : key === 'name'
    order = key
    displayProjects()
  }
}

async function load() {
  if (opening) return
  clearTimeout(timer)
  pending?.abort()
  const search = query.value.trim()
  pending = new AbortController()
  const { signal } = pending
  byId('library').setAttribute('aria-busy', 'true')
  byId('count').textContent = ''
  byId('limit').hidden = true
  papers.replaceChildren()
  message('正在读取论文…')
  try {
    const data = await request('/api/library?' + new URLSearchParams({ q: search }), { signal })
    if (signal.aborted) return
    for (const [id, url] of [['create', data.projectsUrl], ['mobile', data.mobileUrl], ['connections', data.connectionsUrl]]) {
      byId(id).href = webUrl(url)
      byId(id).hidden = false
    }
    byId('import').href = byId('create').href
    projects = data.projects
    displayProjects()
    byId('count').textContent = projects.length + ' 篇'
    byId('limit').hidden = projects.length < 100
    if (projects.length) message('')
    else if (search) message('没有找到匹配的论文。', 'reset')
    else message('还没有论文', 'import')
  } catch (error) {
    if (!signal.aborted) {
      projects = []
      message(error.message, 'retry')
    }
  } finally {
    if (!signal.aborted) byId('library').setAttribute('aria-busy', 'false')
  }
}

query.oninput = event => {
  clearTimeout(timer)
  pending?.abort()
  if (!event.isComposing) timer = setTimeout(load, 220)
}
query.oncompositionend = () => {
  clearTimeout(timer)
  timer = setTimeout(load, 220)
}
byId('filter').onsubmit = event => {
  event.preventDefault()
  load()
}
byId('reset').onclick = () => {
  query.value = ''
  query.focus()
  load()
}
byId('retry').onclick = load
document.addEventListener('keydown', event => {
  if (event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey && event.target !== query && !opening) {
    event.preventDefault()
    query.select()
  }
})

load()
