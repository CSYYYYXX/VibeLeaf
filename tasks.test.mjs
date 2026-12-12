import test from 'node:test'
import assert from 'node:assert/strict'
import { createPaper } from './companion.mjs'
import { compileProject, digest, replacement, taskApi, threadHistory } from './tasks.mjs'

const projectId = '1'.repeat(24)
const taskId = '2'.repeat(24)
const connection = '3'.repeat(24)
const summary = { builtCleanly: true, errorCount: 0, warningCount: 0, errors: [],
  warnings: [], undefinedCitations: [], undefinedReferences: [] }

test('replace a unique phrase, rejecting duplicate and overlapping matches', () => {
  assert.deepEqual(replacement('一二三', '二', ''), { at: 1, content: '一三' })
  assert.deepEqual(replacement('一三', '', '二', 1), { at: 1, content: '一二三' })
  for (const text of ['none', 'aaa', 'aa aa']) {
    assert.throws(() => replacement(text, 'aa', 'b'), { code: 'REVISION_CONFLICT' })
  }
})

test('retry a rate-limited compile once only when a short wait was specified', async () => {
  let calls = 0
  const failure = Object.assign(new Error('rate limited'), {
    code: 'COMPILE_RATE_LIMITED', details: { retryAfterMs: 1 },
  })
  const runtime = { compile: { compileProject() {
    calls++
    throw failure
  } } }
  await assert.rejects(compileProject(runtime, projectId), failure)
  assert.equal(calls, 2)
  failure.details = {}
  await assert.rejects(compileProject(runtime, projectId), failure)
  assert.equal(calls, 3)
})

function fixture() {
  let build = 0
  const history = []
  const sent = []
  const runtime = {
    config: { baseUrl: 'http://example.test' },
    policy: { assertProject: value => assert.equal(value, projectId) },
    http: {
      async getJson() { return { tasks: history } },
      async postJson(path, body) { sent.push(body) },
    },
    compile: {
      async compileProject() {
        return { status: 'success', summary, buildId: String(++build), buildRef: 'ref' + build }
      },
      async readCompileOutput() { return { buildId: String(build), bytes: Buffer.from('%PDF-' + build) } },
    },
  }
  const paper = createPaper(runtime, connection, { id: projectId }, 'test', 'test')
  const api = taskApi(runtime, connection, { projectId, taskId })
  return { runtime, paper, history, sent, api }
}

test('another author making the same edit is never recorded as our change', async () => {
  const { runtime, api, sent } = fixture()
  runtime.http.getJson = async () => ({ status: 'pending', intent: 'edit' })
  let reads = 0
  runtime.documents = {
    readFile: async () => ++reads === 1
      ? { content: 'old', revision: '1' } : { content: 'new', revision: '2' },
    async writeFile() { throw Object.assign(new Error('stale'), { code: 'REVISION_CONFLICT' }) },
  }
  await assert.rejects(api.replace({
    filePath: 'main.tex', revision: '1', oldText: 'old', newText: 'new',
  }), { code: 'REVISION_CONFLICT' })
  assert.deepEqual(sent.map(item => item.op), ['reserve', 'release'])
  assert.equal(sent[1].key, sent[0].key)
})

test('CRLF replacements and undo receipts match the LF document', async () => {
  const { runtime, api, sent } = fixture()
  let content = 'one\ntwo\n'
  let revision = 1
  const task = { status: 'pending', intent: 'edit' }
  runtime.http.getJson = async () => task
  runtime.documents = {
    readFile: async () => ({ content, revision: String(revision) }),
    async writeFile(id, file, base, text) {
      assert.equal(base, String(revision))
      content = text
      return { revision: String(++revision) }
    },
  }
  await api.replace({ filePath: 'main.tex', revision: '1', oldText: 'one\r\ntwo', newText: 'a\r\nb' })
  assert.equal(content, 'a\nb\n')
  assert.equal(sent[0].change.digest, digest(content))
  task.changes = [sent[0].change]
  await api.undo()
  assert.equal(content, 'one\ntwo\n')
  assert.deepEqual(sent.map(item => item.op), ['reserve', 'commit', 'reserve', 'commit', 'compile'])
})

test('a multi-line selection never spans two builds during recompilation', async () => {
  const { runtime, paper, sent } = fixture()
  const refs = []
  runtime.compile.inspectBuild = async (_, point) => {
    refs.push(point.buildRef)
    if (refs.length === 1) await paper.compile()
    return { locations: [{ filePath: 'main.tex', line: 4 }] }
  }
  await paper.start()
  await assert.rejects(paper.update('/api/selection', {
    id: taskId, buildId: '1', selectedText: 'example',
    points: [{ page: 1, h: 10, v: 30 }, { page: 1, h: 50, v: 60 }],
  }), /重新划选/)
  assert.deepEqual(refs, ['ref1', 'ref1'])
  assert.deepEqual(sent, [])
})

test('reader fetches the exact verified build once and preserves it on a failed compile', async () => {
  const { paper, runtime, history } = fixture()
  await paper.start()
  const buildId = 'abc-123'
  const buildRef = Buffer.from(JSON.stringify({ format: 1, projectId, buildId })).toString('base64url')
  const compile = { buildId, buildRef, at: '2026-12-01T00:00:00Z', ...summary }
  history.push({ compile })
  let reads = 0
  runtime.http.getStream = async path => {
    reads++
    assert.equal(path, '/project/' + projectId + '/build/abc-123/output/output.pdf')
    return new Response('%PDF-verified')
  }
  await Promise.all([paper.state(), paper.state()])
  assert.equal(reads, 1)
  assert.equal(paper.getPdf(buildId).toString(), '%PDF-verified')
  history.push({ compile: { ...summary, builtCleanly: false, at: '2026-12-01T00:01:00Z' } })
  const state = await paper.state()
  assert.equal(state.buildId, buildId)
  assert.equal(state.summary.builtCleanly, false)
})

test('a discussion blocks writes, and a newer document blocks undo', async () => {
  const { api, runtime, sent } = fixture()
  runtime.http.getJson = async () => ({
    status: 'pending', intent: 'discuss', changes: [{ filePath: 'main.tex', digest: digest('old') }],
  })
  runtime.documents = { readFile: async () => ({ content: 'other edit', revision: '2' }) }
  await assert.rejects(api.replace({}), { code: 'DISCUSSION_ONLY' })
  await assert.rejects(api.replace({ authorApproved: true, revision: '1' }), { code: 'REVISION_CONFLICT' })
  await assert.rejects(api.undo(), { code: 'REVISION_CONFLICT' })
  assert.deepEqual(sent, [])
})

test('phone discussion cannot be self-approved or closed without a change', async () => {
  const { api, runtime, sent } = fixture()
  runtime.http.getJson = async () => ({ status: 'pending', intent: 'discuss', mobile: true })
  await assert.rejects(api.replace({ authorApproved: true }), { code: 'DISCUSSION_ONLY' })
  await assert.rejects(api.compile(true), { code: 'REVISION_CONFLICT' })
  assert.deepEqual(sent, [])
})

test('phone changes must match the selected file, original and manual instruction', async () => {
  const { api, runtime, sent } = fixture()
  const args = { filePath: 'main.tex', revision: '1', oldText: 'hello', newText: 'greetings' }
  runtime.http.getJson = async () => ({
    status: 'pending', intent: 'edit', mobile: true, manual: true, selectedText: 'hello',
    instruction: 'greetings', locations: [{ line: 1, file: 'main.tex' }],
  })
  runtime.documents = { readFile: async () => ({ content: 'hello world', revision: '1' }) }
  for (const patch of [{ filePath: 'other.tex' }, { oldText: 'world' }, { newText: 'other' }]) {
    await assert.rejects(api.replace({ ...args, ...patch }), { code: 'REVISION_CONFLICT' })
  }
  assert.deepEqual(sent, [])
})

test('recovery after an interrupted undo commits and compiles without another write', async () => {
  const { api, runtime, sent } = fixture()
  const reservation = { key: taskId, undo: true, change: { filePath: 'main.tex', digest: digest('restored') } }
  runtime.http.getJson = async () => sent.length === 0
    ? { status: 'done', reservation } : { status: 'pending', lastUndo: true }
  runtime.documents = { readFile: async () => ({ content: 'restored', revision: '3' }) }
  assert.equal((await api.undo()).taskCompleted, true)
  assert.deepEqual(sent.map(item => item.op), ['commit', 'compile'])
})

test('reader approval requires the same connection, thread and visible reply', async () => {
  const { paper, runtime, sent } = fixture()
  const { room } = threadHistory(connection, projectId, 'test')
  const task = { room, status: 'pending', intent: 'discuss', agentConnectionId: connection, reply: 'new' }
  runtime.http.getJson = async () => task
  const approve = reply => paper.update('/api/approve', { id: taskId, reply })
  await assert.rejects(approve('outdated'), /建议已更新/)
  task.room = threadHistory(connection, projectId, 'other').room
  await assert.rejects(approve('new'), /另一个会话/)
  task.room = room
  task.agentConnectionId = '4'.repeat(24)
  await assert.rejects(approve('new'), /另一个会话/)
  assert.deepEqual(sent, [])
})

test('a stale reader cannot enable a relay during or after switching papers', async t => {
  const { listen } = await import('./companion.mjs')
  const { runtime, paper, sent } = fixture()
  const lookup = Promise.withResolvers()
  const barrier = Promise.withResolvers()
  runtime.account = {
    async findProject() { lookup.resolve(); return barrier.promise },
    async listProjects({ query }) {
      assert.equal(query, 'title')
      return { projects: [{ id: projectId, name: 'title' }] }
    },
  }
  runtime.close = async () => {}
  await paper.start()
  const { server, url } = await listen(runtime, paper, { connection, threadId: 'test' })
  t.after(() => server.close())
  const cookie = (await fetch(url)).headers.get('set-cookie').split(';')[0]
  const listing = await (await fetch(url + 'api/library?q=title', { headers: { cookie } })).json()
  assert.equal(listing.projects[0].projectUrl, 'http://example.test/project/' + projectId)
  const post = (path, body, target = projectId) => fetch(url + 'api/' + path, {
    method: 'POST', headers: { cookie, origin: new URL(url).origin,
      'x-paper-request': '1', 'content-type': 'application/json', 'x-paper-project': target },
    body: JSON.stringify(body),
  })
  const switchProject = post('open', { projectId })
  await lookup.promise
  assert.equal((await post('mobile', { enabled: true })).status, 409)
  barrier.resolve({ id: projectId, name: 'title' })
  assert.equal((await switchProject).status, 200)
  assert.equal((await post('mobile', { enabled: true }, '5'.repeat(24))).status, 409)
  assert.equal((await post('plugins', { action: 'save' }, '5'.repeat(24))).status, 409)
  assert.deepEqual(sent, [])
})

test('loopback rejects an unrelated site and requires the browser session for the PDF', async t => {
  const { listen } = await import('./companion.mjs')
  const { runtime, paper } = fixture()
  runtime.close = async () => {}
  await paper.start()
  const { server, url } = await listen(runtime, paper)
  t.after(() => server.close())
  const foreign = await fetch(url, { headers: { 'sec-fetch-site': 'cross-site' } })
  assert.equal(foreign.status, 403)
  assert.equal(foreign.headers.get('set-cookie'), null)
  const response = await fetch(url)
  assert.equal(response.status, 200)
  const cookie = response.headers.get('set-cookie').split(';')[0]
  const pdf = url + 'api/pdf?buildId=1'
  assert.equal((await fetch(pdf)).status, 403)
  assert.equal(await (await fetch(pdf, { headers: { cookie } })).text(), '%PDF-1')
  const forged = await fetch(url + 'api/compile', {
    method: 'POST', headers: { cookie, origin: 'https://example.test', 'x-paper-request': '1',
      'content-type': 'application/json' }, body: '{}',
  })
  assert.equal(forged.status, 403)
})
