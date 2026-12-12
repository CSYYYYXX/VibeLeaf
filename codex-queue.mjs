import { t } from './image/language.mjs'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

export function codexPath() {
  const bundled = join(dirname(process.execPath), 'codex-cli/CodexCLI.app/Contents/MacOS/codex')
  return process.env.CODEX_APP_RUNTIME_CLI_PATH || (existsSync(bundled) ? bundled : 'codex')
}

export async function withCodex(fn) {
  const child = spawn(codexPath(), ['app-server', '--stdio'], {
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  let next = 0
  const requests = new Map()
  function fail(error) {
    for (const { reject } of requests.values()) reject(error)
    requests.clear()
  }
  child.on('error', fail)
  child.once('exit', () => fail(new Error(t('Codex App Server 已停止', 'Codex App Server stopped.'))))
  child.stdin.on('error', fail)
  createInterface({ input: child.stdout }).on('line', line => {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      fail(new Error(t('Codex 返回了无法识别的消息', 'Unexpected response from Codex.')))
      return
    }
    const request = requests.get(message.id)
    if (!request) return
    requests.delete(message.id)
    if (message.error) request.reject(new Error(message.error.message))
    else request.resolve(message.result)
  })
  async function rpc(method, params) {
    const id = ++next
    const reply = new Promise((resolve, reject) => {
      requests.set(id, { resolve, reject })
    })
    const timeout = setTimeout(() => fail(new Error(t('Codex 没有及时响应', 'Codex did not respond in time.'))), 12000)
    try {
      child.stdin.write(JSON.stringify({ id, method, params }) + '\n')
      return await reply
    } finally {
      clearTimeout(timeout)
    }
  }
  try {
    await rpc('initialize', {
      clientInfo: { name: 'vibeleaf', version: '0.6.0' },
      capabilities: { experimentalApi: true },
    })
    child.stdin.write('{"method":"initialized"}\n')
    return await fn(rpc)
  } finally {
    child.stdin.end()
    child.kill()
  }
}

export async function verifyThread(threadId) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(threadId)) {
    throw new Error(t('请从要接收选区的本机 Codex 会话打开论文', 'Open the paper from the local Codex chat that should receive selections.'))
  }
  return withCodex(async rpc => {
    const { thread } = await rpc('thread/read', { threadId, includeTurns: false })
    if (thread.id !== threadId || thread.ephemeral) throw new Error(t('该会话不能接收论文选区', 'This chat cannot receive paper selections.'))
    await rpc('thread/queue/list', { threadId, limit: 1 })
    return thread.name || ''
  })
}

export async function enqueue(threadId, text, clientUserMessageId = randomUUID(), rpc) {
  if (!rpc) return withCodex(client => enqueue(threadId, text, clientUserMessageId, client))
  const { queuedSubmission } = await rpc('thread/queue/add', {
    threadId,
    input: [{ type: 'text', text, text_elements: [] }],
    clientUserMessageId,
  })
  if (queuedSubmission?.clientUserMessageId !== clientUserMessageId) {
    throw new Error(t('Codex 没有确认接收选区', 'Codex did not confirm receipt of the selection.'))
  }
  return queuedSubmission.id
}
