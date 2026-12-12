import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { language } from './locale.mjs'
import { currentLanguage, inLanguage, requestLanguage, t } from './language.mjs'
import { messageFor } from '../companion.mjs'
import { replacement } from '../tasks.mjs'
import { applyCommand, command, jobsFor } from './research/model.mjs'

test('site cookies override the preferred language, including at different reader ports', () => {
  assert.equal(language('', 'zh-TW,zh;q=0.9,en-US;q=0.8'), 'zh-CN')
  assert.equal(language('', 'en-US,zh;q=0.8'), 'en')
  assert.equal(language('', 'fr-FR'), 'en')
  assert.equal(language('id=abc; vibeleaf-lang=en; something=1', 'zh-CN'), 'en')
  assert.equal(language('vibeleaf-lang=zh-CN', 'en'), 'zh-CN')
  assert.equal(language('vibeleaf-lang=zh-CN-invalid', 'en'), 'en')
  assert.equal(language('other-vibeleaf-lang=en', 'zh'), 'zh-CN')
  const headers = { 'accept-language': 'zh-CN', 'x-vibeleaf-lang': 'en' }
  assert.equal(requestLanguage({ headers }), 'en')
  assert.equal(requestLanguage({ headers, query: { lang: 'zh-CN' } }), 'zh-CN')
})

test('concurrent requests keep independent locales, including validation failures', async () => {
  const results = await Promise.all(['en', 'zh-CN'].map(locale => inLanguage(locale, async () => {
    await setImmediate()
    assert.equal(currentLanguage(), locale)
    assert.throws(() => replacement('aa', 'a', 'x'), locale === 'en' ? /multiple matches/ : /多处匹配/)
    return t('历史', 'History')
  })))
  assert.deepEqual(results, ['History', '历史'])
})

test('queued prompts follow the original selection and keep author input intact', () => {
  const task = {
    projectId: '1'.repeat(24), _id: '2'.repeat(24), points: [{ page: 5 }],
    instruction: '请缩短这句话。', selectedText: '投稿与协作', intent: 'discuss', language: 'en',
  }
  const text = inLanguage('zh-CN', () => messageFor(task))
  assert.match(text, /Page 5/)
  assert.ok(text.includes(task.instruction) && text.includes(JSON.stringify(task.selectedText)))
  assert.match(text, /explicit approval/)
  assert.match(messageFor({ ...task, mobile: true }), /wait for the author/)
  assert.match(messageFor({ ...task, mobile: true, intent: 'edit' }), /unique plain-text match/)
  assert.match(messageFor({ ...task, approvedReply: 'ok' }), /approvedReply/)
  assert.match(inLanguage('en', () => messageFor({ ...task, language: 'zh-CN' })), /第 5 页/)
})

test('reminder translation leaves deadlines, job IDs, plugin keys and user fields untouched', () => {
  const workspace = { _id: '1'.repeat(24), entries: [], disabled: [] }
  const context = { project: { title: '实验' }, owner: true, me: '2'.repeat(24), members: [], channels: { feishu: true } }
  const entry = {
    id: '3'.repeat(24), type: 'submission', title: '写作', assignee: null,
    fields: { stage: '全文' }, channels: ['feishu'], lead: 30, date: '2027-06-01T23:59', zone: 'AoE',
  }
  const run = (lang, action) => inLanguage(lang, () =>
    applyCommand(workspace, command.parse({ version: 0, entry, action }), context))
  const english = run('en', 'save')
  const chinese = run('zh-CN', 'save')
  assert.equal(english.entries[0].language, 'en')
  assert.equal(english.entries[0].fields.stage, '全文')
  assert.equal(english.entries[0].title, '写作')
  assert.deepEqual(jobsFor({ ...workspace, ...english }), jobsFor({ ...workspace, ...chinese }))
  assert.match(run('en', 'preview').preview, /Due  2027-06-01 23:59 AoE/)
  assert.match(run('zh-CN', 'preview').preview, /截止时间/)
})
