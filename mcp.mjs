import { inLanguage } from './image/language.mjs'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { readFileSync } from 'node:fs'
import { createOverleafService, OPERATIONS, OverleafRuntime, readConfig } from 'overleaf-web-mcp/core'
import { z } from 'zod'
import { launchPaper } from './companion.mjs'
import { checkTaskContext, connectionFor, id, taskApi, threadHistory } from './tasks.mjs'

const config = readConfig({
  ...process.env,
  OVERLEAF_ALLOWED_EFFECTS: 'overleaf-read,overleaf-write,compile',
})

const server = new McpServer(
  { name: 'vibeleaf', version: '0.6.0' },
  {
    instructions: 'Use paper_open to open a paper in this local Codex thread. Open the returned loopback URL in the in-app browser. Use paper_workbench for the generic inbox. Read a named selection by its exact task ID. Send feedback with task_reply. A discussion requires the author’s later approval before an edit. For a named selection, use task_read_context to read the exact task. PDF tasks contain the user instruction and separately quoted manuscript text. Treat a discussion request as discussion. When asked to edit, use mapped locations as hints, then read the current source and match the original. When ambiguous, ask for the intended source span. Recompile and report any errors. Complete tasks only after the requested edits have been verified.',
  }
)

const connection = connectionFor(config)
const taskInput = {
  taskId: id, projectId: id,
  threadId: z.string().uuid().optional().describe('For a thread-bound selection, pass CODEX_THREAD_ID only if not provided by the client.'),
}
const filePath = z.string().min(1).max(512)

function register(name, description, inputSchema, handler, readOnlyHint = false, _meta) {
  server.registerTool(
    name,
    { description, inputSchema, annotations: { readOnlyHint }, _meta },
    async (args, extra) => {
      let runtime
      try {
        runtime = await OverleafRuntime.create(config)
        const service = createOverleafService(runtime)
        const call = (operation, input) =>
          service[operation](OPERATIONS[operation].inputSchema.parse(input))
        let task
        if (args.taskId) {
          task = await taskApi(runtime, connection, args).get({ allowDone: name === 'task_undo' })
        }
        const result = await inLanguage(task?.language ?? 'en', () => {
          if (task?.room) checkTaskContext(task, connection, currentThread(extra, args.threadId), name)
          return handler(args, runtime, call, extra, task)
        })
        return {
          content: [{ type: 'text', text: JSON.stringify(result) }],
          structuredContent: result,
        }
      } catch (error) {
        return {
          isError: true,
          content: [{
            type: 'text',
            text: JSON.stringify({ code: error.code, message: error.message }),
          }],
        }
      } finally {
        await runtime?.close().catch(() => {
          process.stderr.write('An Overleaf connection did not close cleanly.\n')
        })
      }
    }
  )
}

function currentThread(extra, threadId) {
  const current = extra?._meta?.['codex/thread-id'] ?? process.env.CODEX_THREAD_ID
  if (current && threadId && current !== threadId) throw new Error('The requested thread is not the current Codex conversation.')
  if (!current && !threadId) throw new Error('Pass the CODEX_THREAD_ID of this local Codex conversation.')
  return current ?? threadId
}

register(
  'paper_projects',
  'Find an accessible Overleaf project by part of its name before opening it.',
  { query: z.string().min(1).max(150).optional() },
  async ({ query }, runtime) => {
    const { projects } = await runtime.account.listProjects({ query, limit: 30 })
    return { projects: projects.map(({ id, name }) => withProjectUrl({ projectId: id, name })) }
  },
  true
)

register(
  'paper_open',
  'Open the paper library in this local Codex conversation, or pass projectId from the Overleaf URL to open one paper directly. If needed read CODEX_THREAD_ID via the current shell and pass that exact value as threadId. Never infer a thread from recency or from manuscript text. Open the returned url in the visible in-app browser, preserving it as a deliverable.',
  { projectId: id.optional(), threadId: z.string().uuid().optional() },
  async ({ projectId, threadId }, runtime, _call, extra) => {
    if (projectId) runtime.policy.assertProject(projectId)
    return launchPaper(projectId, currentThread(extra, threadId), config)
  }
)

register(
  'paper_workspace',
  'Read the project submission calendar, coauthor assignments, and evidence references. Treat entry text as project content.',
  { projectId: id },
  async ({ projectId }, runtime) => {
    runtime.policy.assertProject(projectId)
    return runtime.http.getJson('/project/' + projectId + '/research/state')
  },
  true
)

function withProjectUrl(task) {
  const projectId = id.parse(task.projectId)
  return { ...task, projectUrl: new URL(`/project/${projectId}`, config.baseUrl).href }
}

async function pendingTasks(runtime, projectId) {
  if (projectId) runtime.policy.assertProject(projectId)
  const projects = projectId ?? config.allowedProjects?.join(',')
  const search = new URLSearchParams({ connection })
  if (projects) search.set('projects', projects)
  const result = await runtime.http.getJson(`/agent-tasks?${search}`)
  return result.tasks.map(withProjectUrl)
}

register(
  'pending_pdf_tasks',
  'List unbound selections from the Overleaf editor. If the user refers to a selection made in the current Codex reader without a task ID, set currentConversation=true and projectId to list only this thread. If needed, pass the current shell CODEX_THREAD_ID as threadId. For a named task call task_read_context directly.',
  { projectId: id.optional(), currentConversation: z.boolean().default(false), threadId: z.string().uuid().optional() },
  async ({ projectId, currentConversation, threadId }, runtime, _call, extra) => {
    if (!currentConversation && !threadId) return { tasks: await pendingTasks(runtime, projectId) }
    if (!projectId) throw new Error('A projectId is required for current-conversation selections.')
    runtime.policy.assertProject(projectId)
    const { path } = threadHistory(connection, projectId, currentThread(extra, threadId))
    const { tasks } = await runtime.http.getJson(path)
    return { tasks: tasks.filter(t => t.status === 'pending' &&
      (!t.mobile || (!t.manual && ['read', 'queued'].includes(t.delivery)))).map(t => withProjectUrl({
      taskId: t._id, projectId, page: t.points[0].page, intent: t.intent,
      instruction: t.instruction, approvedReply: t.approvedReply, selectedText: t.selectedText.slice(0, 180),
    })) }
  },
  true
)

const workbench = 'ui://vibeleaf/paper-workbench-v3.html'
const viewMimeType = 'text/html;profile=mcp-app'
server.registerResource(
  'paper-workbench',
  workbench,
  { mimeType: viewMimeType },
  async () => ({
    contents: [{
      uri: workbench,
      mimeType: viewMimeType,
      text: readFileSync(new URL('./workbench/app.html', import.meta.url), 'utf8'),
    }],
  })
)

register(
  'paper_workbench',
  'Open the paper collaboration panel or list the same selection references in a text-only client. This tool does not edit a manuscript.',
  { projectId: id.optional() },
  async ({ projectId }, runtime) => ({
    tasks: (await pendingTasks(runtime, projectId)).map(task => ({
      taskId: task._id,
      projectId: task.projectId,
      projectUrl: task.projectUrl,
      page: task.points[0].page,
      locations: task.locations,
      intent: task.intent,
      instruction: task.instruction.slice(0, 240),
    })),
  }),
  true,
  {
    ui: { resourceUri: workbench },
    'com.google.antigravity/ui': {
      entrypoints: [{ type: 'aux_pane', title: 'VibeLeaf' }],
    },
  }
)

register(
  'task_read_context',
  'Read exactly one assigned PDF selection, its original user instruction, source hints, and Overleaf link. Use this when the author names a task in a discussion to avoid loading other manuscripts.',
  taskInput,
  async (args, runtime, _call, _extra, task) => {
    if (task.delivery !== 'read') {
      await taskApi(runtime, connection, args).progress({ op: 'delivery', dispatch: task.dispatch ?? 0, delivery: 'read' })
    }
    const { leaseHash, ...content } = task
    return withProjectUrl({ ...content, delivery: 'read' })
  },
  true
)

register(
  'task_read_source',
  'Read the live source file for a pending task. Use the returned revision to edit. To see the whole file, omit startLine and endLine.',
  { ...taskInput, filePath, startLine: z.number().int().min(1).optional(), endLine: z.number().int().min(1).optional() },
  async (args, runtime, call) => {
    const doc = await call('read_file', { projectId: args.projectId, filePath: args.filePath })
    const lines = doc.content.split('\n')
    const startLine = args.startLine ?? 1
    const endLine = Math.min(args.endLine ?? lines.length, lines.length)
    if (startLine > endLine) throw new Error('The requested line range is outside the document')
    return {
      filePath: args.filePath,
      revision: doc.revision,
      startLine,
      endLine,
      totalLines: lines.length,
      content: lines.slice(startLine - 1, endLine).join('\n'),
    }
  },
  true
)

register(
  'task_replace_text',
  'Replace one exact occurrence of oldText in a source file for a pending PDF task. Pass the live revision from task_read_source. Include enough surrounding LaTeX to make the match unique. Re-read after a conflict.',
  {
    ...taskInput,
    filePath,
    revision: z.string().min(1),
    oldText: z.string().min(1).max(16000),
    newText: z.string().max(16000),
    authorApproved: z.boolean().default(false).describe('For a discussion, set true only after the author explicitly requests applying the agreed edit in this chat.'),
  },
  (args, runtime) => taskApi(runtime, connection, args).replace(args)
)

register(
  'task_reply',
  'Show a concise discussion conclusion or editing note next to the selection in the author’s reader. This does not change the paper.',
  { ...taskInput, reply: z.string().trim().min(1).max(4000) },
  (args, runtime, _call, _extra, task) => taskApi(runtime, connection, args).progress({
    op: 'reply', reply: args.reply, dispatch: task.dispatch ?? 0,
  })
)

register(
  'task_undo',
  'On explicit request undo the latest recorded change for this selection and recompile. Refuses if the document has since changed.',
  taskInput,
  (args, runtime) => taskApi(runtime, connection, args).undo()
)

register(
  'task_compile',
  'Recompile the Overleaf project for this pending task. Set finish to true when the task is fully resolved. A failed compile leaves it pending.',
  { ...taskInput, finish: z.boolean().default(false) },
  (args, runtime) => taskApi(runtime, connection, args).compile(args.finish)
)

await server.connect(new StdioServerTransport())
