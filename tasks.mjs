import { t } from './image/language.mjs'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'

export const id = z.string().regex(/^[a-f0-9]{24}$/)
export const digest = value => createHash('sha256').update(value).digest('hex')

export function threadHistory(connection, projectId, threadId) {
  const room = digest([connection, projectId, threadId].join('/')).slice(0, 24)
  const path = '/project/' + projectId + '/agent-tasks/history?' + new URLSearchParams({ connection, room })
  return { room, path }
}

export function checkTaskContext(task, connection, threadId, operation) {
  if (task.room && (!threadId || task.room !== threadHistory(connection, task.projectId, threadId).room)) {
    throw new Error(t('请在发起选区的 Codex 会话中操作。若客户端未提供会话，请传入本机会话的 CODEX_THREAD_ID。', 'Use the Codex chat that created the selection. If the client omits it, pass its local CODEX_THREAD_ID.'))
  }
  if (task.mobile && operation !== 'task_undo' &&
      (task.manual || !['queued', 'read'].includes(task.delivery))) {
    throw new Error(t('该手机待办尚未发到会话，或由作者手动替换。', 'This phone request is waiting for desktop confirmation or is a manual replacement.'))
  }
}

export async function compileProject(runtime, projectId) {
  try {
    return await runtime.compile.compileProject(projectId)
  } catch (error) {
    const wait = error.details?.retryAfterMs
    if (error.code !== 'COMPILE_RATE_LIMITED' || !(wait > 0 && wait <= 15000)) throw error
    await delay(wait + 100)
    return runtime.compile.compileProject(projectId)
  }
}

export function connectionFor(config) {
  if (process.env.OVERLEAF_AGENT_CONNECTION_ID) return id.parse(process.env.OVERLEAF_AGENT_CONNECTION_ID)
  try {
    const saved = readFileSync(config.cookieJarFile + '.connection.json', 'utf8')
    return id.parse(JSON.parse(saved).connectionId)
  } catch (error) {
    if (error.code === 'ENOENT') return 'legacy'
    throw error
  }
}

function conflict(message) {
  return Object.assign(new Error(message), { code: 'REVISION_CONFLICT' })
}

export function replacement(content, oldText, newText, offset) {
  const at = offset ?? content.indexOf(oldText)
  if (at < 0 || content.slice(at, at + oldText.length) !== oldText ||
      (offset === undefined && content.indexOf(oldText, at + 1) !== -1)) {
    throw conflict(t('原文已变化或有多处匹配。请重新读取源码，补全上下文后再修改。', 'The text changed or has multiple matches. Read the source again and include enough context to identify one match.'))
  }
  if (oldText === newText) throw new Error(t('修改前后内容相同', 'The replacement is identical to the original.'))
  return { at, content: content.slice(0, at) + newText + content.slice(at + oldText.length) }
}

// A SyncTeX anchor identifies a line, not an immutable source span.
// Keep phone writes to plain prose on that line or its immediate neighbours.
function insideMath(prefix) {
  const tokens = prefix.replace(/\\[%$]/g, '').replace(/%.*/g, '')
    .match(/\$\$?|\\[()[\]]|\\(?:begin|end)\{(?:equation|align(?:at)?|gather|multline|flalign|math|displaymath|eqnarray|verbatim|lstlisting|tikzpicture)\*?\}/g) || []
  let depth = 0
  let dollars = false
  for (const token of tokens) {
    if (token.startsWith('$')) dollars = !dollars
    else if (token.startsWith('\\end') || token === '\\]' || token === '\\)') depth--
    else depth++
  }
  return dollars || depth !== 0
}

export function safeEdit(doc, filePath, selectedText, newText, locations) {
  if (!filePath?.endsWith('.tex') || !selectedText || !newText || newText === selectedText ||
      /[\\{}$%&#_^~\p{C}]/u.test(selectedText + newText)) return
  let at
  try { at = replacement(doc.content, selectedText, newText).at } catch { return }
  const prefix = doc.content.slice(0, at)
  const line = prefix.split('\n').length
  if (locations && !locations.some(loc => loc.file === filePath && Math.abs(loc.line - line) <= 1)) return
  if (insideMath(prefix)) return
  const before = prefix.slice(prefix.lastIndexOf('\n') + 1)
  if (/[\\%$][^\n]*$/.test(before) || /\\$/.test(prefix)) return
  return { filePath, revision: doc.revision, oldText: selectedText, newText }
}

export function taskApi(runtime, connection, { projectId, taskId }) {
  runtime.policy.assertProject(id.parse(projectId))
  const path = '/project/' + projectId + '/agent-tasks/' + id.parse(taskId)
  const url = action => path + action + '?' + new URLSearchParams({ connection })
  const progress = body => runtime.http.postJson(url('/progress'), body)
  const commit = (record, revision) => progress({
    op: 'commit', key: record.key, undo: record.undo, revision,
  })

  async function get({ allowDone = false } = {}) {
    const task = await runtime.http.getJson(url(''))
    if (task.status === 'pending' || (allowDone && task.status === 'done')) return task
    throw Object.assign(new Error(t('此选区已完成或已取消', 'This selection has been completed or cancelled.')), { code: 'TASK_CLOSED' })
  }

  // A request may have been interrupted between Overleaf's OT write and the receipt.
  // Resolve only when the entire document matches one of the two known states.
  async function recover(task) {
    const record = task.reservation
    if (!record) return task
    const doc = await runtime.documents.readFile(projectId, record.change.filePath)
    if (digest(doc.content) === record.change.digest) {
      await commit(record, doc.revision)
    } else if (doc.revision === record.change.revision &&
               Date.now() - Date.parse(record.startedAt) > 120000) {
      await progress({ op: 'release', key: record.key })
    } else {
      throw conflict(t('上一次修改仍在进行或需要核对源码，未重复写入。', 'The previous edit is in progress or needs review. No second edit was made.'))
    }
    return get({ allowDone: true })
  }

  async function write(task, doc, patch, undo) {
    const { filePath, offset } = patch
    const oldText = patch.oldText.replace(/\r\n?/g, '\n')
    const newText = patch.newText.replace(/\r\n?/g, '\n')
    const next = replacement(doc.content, oldText, newText, offset)
    const record = {
      op: 'reserve', key: randomBytes(12).toString('hex'), undo, generation: task.generation ?? 0,
      change: { filePath, oldText, newText, at: next.at, revision: doc.revision, digest: digest(next.content) },
    }
    await progress(record)
    let result
    try {
      result = await runtime.documents.writeFile(projectId, filePath, doc.revision, next.content)
    } catch (error) {
      // A rejected precondition means our write was never sent. The same
      // text from another editor must not become an undoable change of ours.
      if (error.code === 'REVISION_CONFLICT' && error.details?.outcome !== 'unknown') {
        await progress({ op: 'release', key: record.key })
        throw error
      }
      const latest = await runtime.documents.readFile(projectId, filePath)
      if (latest.content === next.content) {
        result = { revision: latest.revision, recovered: true }
      } else {
        if (latest.revision === doc.revision || error.code === 'REVISION_CONFLICT') {
          await progress({ op: 'release', key: record.key })
        }
        throw error
      }
    }
    await commit(record, result.revision)
    return result
  }

  async function replace(args) {
    const task = await recover(await get())
    if (task.intent === 'discuss' && (task.mobile || !args.authorApproved)) {
      throw Object.assign(new Error(t('选区处于讨论阶段，请先让作者确认修改。', 'This selection is under discussion. Get the author’s approval before editing.')), { code: 'DISCUSSION_ONLY' })
    }
    const doc = await runtime.documents.readFile(projectId, args.filePath)
    if (doc.revision !== args.revision) throw conflict(t('文件已变化，重新读取源码后再修改。', 'The file changed. Read the source again before editing.'))
    if (task.mobile && (task.wholePaper || task.lastUndo || task.changes?.length ||
        !task.locations?.length || task.selectedText !== args.oldText ||
        (task.manual && args.newText !== task.instruction) ||
        !safeEdit(doc, args.filePath, args.oldText, args.newText, task.locations))) {
      throw conflict(t('手机改稿仅允许替换选区唯一对应的纯文本。请回到电脑核对源码。', 'Mobile edits require a unique plain-text selection. Check the source on your computer.'))
    }
    return write(task, doc, args, false)
  }

  async function undo() {
    const previous = await get({ allowDone: true })
    const task = await recover(previous)
    if (task.status === 'pending' && task.lastUndo && !task.compile) return compile(true)
    const last = task.changes?.at(-1)
    if (!last) throw new Error(t('没有可以撤回的修改', 'There is no edit to undo.'))
    const doc = await runtime.documents.readFile(projectId, last.filePath)
    if (digest(doc.content) !== last.digest) throw conflict(t('文件有后续修改，不能自动撤回。请让 Codex 核对差异。', 'The file has newer edits. Ask Codex to review the diff before reverting.'))
    await write(task, doc, {
      filePath: last.filePath, oldText: last.newText, newText: last.oldText, offset: last.at,
    }, true)
    return compile(true)
  }

  async function compile(finish) {
    const task = await recover(await get())
    if (task.mobile && finish && !task.changes?.length && !task.lastUndo) {
      throw conflict(t('尚无可核验的改稿。讨论请用 task_reply 回传。', 'There is no edit to verify. Use task_reply to send a discussion response.'))
    }
    const build = await compileProject(runtime, projectId)
    const { builtCleanly, errorCount, warningCount, errors, warnings, undefinedCitations, undefinedReferences } = build.summary
    const entries = list => list.slice(0, 10).map(({ message, file, line }) =>
      ({ message: message.slice(0, 2000), file: file?.slice(0, 512), line }))
    const keys = list => list.slice(0, 20).map(key => key.slice(0, 512))
    const taskCompleted = Boolean(finish && build.status === 'success' && builtCleanly)
    await progress({
      op: 'compile', finish: taskCompleted, generation: task.generation ?? 0,
      buildId: build.buildId, buildRef: build.buildRef,
      summary: {
        builtCleanly, errorCount, warningCount,
        errors: entries(errors), warnings: entries(warnings),
        undefinedCitations: keys(undefinedCitations), undefinedReferences: keys(undefinedReferences),
      },
    })
    return { ...build, taskCompleted }
  }
  return { get, progress, replace, undo, compile, cancel: () => runtime.http.postJson(url('/cancel'), {}) }
}
