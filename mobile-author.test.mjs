import test from 'node:test'
import assert from 'node:assert/strict'
import { replaceFromPhone } from './mobile-author.mjs'
import { safeEdit } from './tasks.mjs'

function example(overrides = {}) {
  const doc = { content: 'The sentence is short.', revision: '4' }
  const task = { mobile: true, intent: 'discuss', selectedText: 'short', instruction: 'brief',
    locations: [{ file: 'main.tex', line: 1 }], ...overrides }
  const calls = []
  const api = {
    get: async () => task,
    progress: async body => calls.push(body),
    replace: async patch => calls.push({ op: 'replace', patch }),
    compile: async finish => {
      calls.push({ op: 'compile', finish })
      return { taskCompleted: true }
    },
  }
  const stop = new AbortController()
  const run = (read = async () => doc) => replaceFromPhone({ api, task, read, signal: stop.signal })
  return { calls, task, doc, run, stop }
}

test('restrict unattended edits to unambiguous plain text', () => {
  const { doc } = example()
  for (const text of ['short', '\\input{a}', '%note', 'line\nbreak', 'a&b', '$x$', '']) {
    assert.equal(safeEdit(doc, 'main.tex', 'short', text), undefined)
  }
  assert.equal(safeEdit(doc, 'main.bib', 'short', 'brief'), undefined)
  assert.equal(safeEdit({ content: 'short short' }, 'main.tex', 'short', 'brief'), undefined)
  assert.equal(safeEdit({ content: '\\short' }, 'main.tex', 'short', 'brief'), undefined)
})

test('phone replacements stay close to the PDF anchor and out of display math', () => {
  const locations = [{ file: 'main.tex', line: 2 }]
  const check = content => safeEdit({ content, revision: '1' }, 'main.tex', 'short', 'brief', locations)
  assert.equal(check('Title\nA short sentence.').newText, 'brief')
  for (const content of [
    'Title\n' + '\n'.repeat(50) + 'short', '\\begin{align*}\nshort\n\\end{align*}',
    '\\[\nshort\n\\]', '$$\nshort\n$$', '\\begin{verbatim}\nshort\n\\end{verbatim}',
  ]) assert.equal(check(content), undefined)
})

test('manual edit bypasses inference and compiles only the requested change', async () => {
  const { calls, run } = example({ intent: 'edit', manual: true })
  await run()
  assert.deepEqual(calls, [
    { op: 'replace', patch: { filePath: 'main.tex', revision: '4', oldText: 'short', newText: 'brief' } },
    { op: 'compile', finish: true },
  ])
})

test('the direct replacement path cannot be used for discussion or AI requests', async () => {
  for (const overrides of [{}, { intent: 'edit' }, { manual: true }]) {
    const { run, calls } = example(overrides)
    await assert.rejects(run(), /作者指定/)
    assert.deepEqual(calls, [])
  }
})

test('stopping during source lookup prevents a subsequent write', async () => {
  const { doc, calls, run, stop } = example({ intent: 'edit', manual: true })
  await assert.rejects(run(async () => {
    stop.abort()
    return doc
  }), { name: 'AbortError' })
  assert.deepEqual(calls, [])
})
