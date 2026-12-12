import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, FormEvent, KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { PDFFile } from '@ol-types/compile'
import { getJSON, postJSON } from '@/infrastructure/fetch-json'
import { useDetachCompileContext } from '../../../shared/context/detach-compile-context'
import type PDFJSWrapper from '../util/pdf-js-wrapper'

const language = typeof document === 'undefined' ? 'en'
  : document.cookie.match(/(?:^|;\s*)vibeleaf-lang=(en|zh-CN)(?:;|$)/)?.[1]
    ?? (navigator.language.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en')
const t = (zh: string, en: string) => language === 'en' ? en : zh
const pageLabel = (page: number) => t(`第 ${page} 页`, `Page ${page}`)

type Point = { page: number; h: number; v: number }
type SourceLocation = { file: string; line: number }
type AgentRouting = {
  defaultConnectionId: string | null
  connections: { id: string; provider: keyof typeof agentNames; label: string }[]
}
const agentNames = {
  codex: 'Codex',
  'claude-code': 'Claude Code',
  antigravity: 'Antigravity',
  opencode: 'OpenCode',
  other: t('其他 MCP 客户端', 'Other MCP client'),
}
type Selection = {
  id: string
  text: string
  points: Point[]
  buildId: string
  editorId?: string
  clsiServerId?: string | null
}

function pageAt(node: Node) {
  const element = node instanceof Element ? node : node.parentElement
  return element?.closest<HTMLElement>('.page[data-page-number]')
}

function pointAt(
  wrapper: PDFJSWrapper,
  page: HTMLElement | null | undefined,
  rect: DOMRect
) {
  const pageNumber = Number(page?.dataset.pageNumber)
  const canvas = page?.querySelector('canvas')
  if (!pageNumber || !canvas) return

  const position = wrapper.clickPosition(
    new MouseEvent('mouseup', {
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
    }),
    canvas,
    pageNumber - 1
  )
  if (!position) return
  return { page: pageNumber, h: position.offset.left, v: position.offset.top }
}

function captureSelection(
  wrapper: PDFJSWrapper,
  pdfFile: PDFFile,
  clsiServerId?: string | null
): Selection | undefined {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || !selection.rangeCount || !pdfFile.build) {
    return
  }

  const range = selection.getRangeAt(0)
  if (!wrapper.container.contains(range.commonAncestorContainer)) return
  const text = selection.toString().trim()
  if (!text) return

  const rects = Array.from(range.getClientRects()).filter(
    rect => rect.width > 0 && rect.height > 0
  )
  if (!rects.length) return
  const start = pointAt(wrapper, pageAt(range.startContainer), rects[0])
  const end = pointAt(wrapper, pageAt(range.endContainer), rects[rects.length - 1])
  if (!start) return

  const points = [start]
  if (end && (end.page !== start.page || end.h !== start.h || end.v !== start.v)) {
    points.push(end)
  }
  const id = Array.from(crypto.getRandomValues(new Uint8Array(12)), value =>
    value.toString(16).padStart(2, '0')
  ).join('')
  return {
    id,
    text,
    points,
    buildId: pdfFile.build,
    editorId: pdfFile.editorId,
    clsiServerId,
  }
}

async function mapPoint(projectId: string, selection: Selection, point: Point) {
  const search = new URLSearchParams({
    page: String(point.page),
    h: point.h.toFixed(2),
    v: point.v.toFixed(2),
    buildId: selection.buildId,
  })
  if (selection.editorId) search.set('editorId', selection.editorId)
  if (selection.clsiServerId) search.set('clsiserverid', selection.clsiServerId)
  const result = await getJSON<{ code: SourceLocation[] }>(
    `/project/${projectId}/sync/pdf?${search}`
  )
  return result.code.filter(location => location.line > 0)
}

type Intent = 'discuss' | 'edit'
type Result = {
  status: 'pending' | 'done' | 'cancelled'
  updatedAt?: string
  reply?: string
  changes?: { filePath: string; oldText: string; newText: string }[]
  compile?: {
    builtCleanly: boolean
    errorCount: number
    warningCount: number
    errors?: { file?: string; line?: number; message: string }[]
  }
}
type Entry = Result & {
  id: string
  intent: Intent
  quote: string
  page: number
  instruction: string
  destination: string
  error?: string
}

const ink = '#1d2823'
const pine = '#164e3a'
const muted = '#59665f'
const line = '#e3e6df'
const paper = '#fafaf7'
const font = 'system-ui, -apple-system, "PingFang SC", sans-serif'
const row: CSSProperties = { display: 'flex', gap: 7, alignItems: 'center', flexWrap: 'wrap' }
const control: CSSProperties = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5,
  color: pine, background: 'transparent', padding: '4px 6px', border: '1px solid transparent',
  borderRadius: 6, fontFamily: font, fontSize: 12, fontWeight: 560, lineHeight: 1.5, whiteSpace: 'nowrap',
}
const field: CSSProperties = {
  minWidth: 0, width: '100%', color: ink, backgroundColor: 'white', borderColor: line,
  fontFamily: font, fontSize: 13, borderRadius: 6, paddingBlock: 6,
}
const note: CSSProperties = { color: muted, fontSize: 12 }
const statusColor = { pending: pine, cancelled: muted, done: pine }
const statusLabel = {
  pending: t('待处理', 'Pending'),
  cancelled: t('已取消', 'Cancelled'),
  done: t('已完成', 'Completed'),
}
const icons = {
  paper: 'M3.5 2h9l4 4v12h-13zM12.5 2v4h4m-10 4h7m-7 4h4',
  calendar: 'M2 5h16v12H2zM6 3v4m8-4v4M2 9h16M6 13h3',
  discuss: 'M3 3h14v11H9l-5 3v-3H3zM6.5 7h7m-7 3h4',
  edit: 'm4 12 9.5-9.5 4 4L8 16l-5 1zM11 5l4 4',
  close: 'm5 5 10 10M5 15 15 5',
  arrow: 'M3 10h14m-6-6 6 6-6 6',
  connection: 'M3 6h9m4 0h1M3 14h1m4 0h9M16 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0M8 14a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
}

function Icon({ name }: { name: keyof typeof icons }) {
  return (
    <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor"
      strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={icons[name]} />
    </svg>
  )
}

// Keep one loop per pending entry, independent of the open selection and PDF rebuilds.
function WatchTask({ url, intent, update }: {
  url: string
  intent: Intent
  update: (patch: Partial<Entry>) => void
}) {
  const { startCompile } = useDetachCompileContext()
  const latest = useRef({ startCompile, update })
  useEffect(() => {
    latest.current = { startCompile, update }
  }, [startCompile, update])
  useEffect(() => {
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let lastUpdate: string | undefined
    async function poll() {
      let result: Result
      try {
        result = await getJSON<Result>(url, { signal: abort.signal })
      } catch {
        if (!abort.signal.aborted) {
          lastUpdate = undefined
          latest.current.update({ error: t('状态读取失败，稍后自动重试。', 'Couldn’t load task status. Retrying shortly.') })
          timer = setTimeout(poll, 7500)
        }
        return
      }
      if (abort.signal.aborted) return
      const { status, reply, changes, compile, updatedAt } = result
      if (status === 'pending') {
        if (!lastUpdate || lastUpdate !== updatedAt) {
          latest.current.update({ reply, changes, compile, error: undefined })
          lastUpdate = updatedAt
        }
        timer = setTimeout(poll, 3000)
        return
      }
      latest.current.update({ status, reply, changes, compile, error: undefined })
      if (status === 'done' && (changes?.length || (changes == null && intent === 'edit'))) {
        try {
          await latest.current.startCompile()
        } catch {
          latest.current.update({ error: t('PDF 刷新失败，请手动重新编译。', 'Couldn’t refresh the PDF. Recompile it manually.') })
        }
      }
    }
    timer = setTimeout(poll, 2000)
    return () => {
      abort.abort()
      clearTimeout(timer)
    }
  }, [url, intent])
  return null
}

function Feedback({ entry }: { entry: Entry }) {
  const { compile, changes, reply } = entry
  return (
    <>
      {reply && (
        <div style={{ borderTop: `1px solid ${line}`, paddingTop: 9 }}>
          <strong style={{ ...row, ...note, marginBottom: 4 }}><Icon name="discuss" />{t('回复', 'Reply')}</strong>
          <div style={{ whiteSpace: 'pre-wrap' }}>{reply}</div>
        </div>
      )}
      {compile && (
        <div style={{ ...note, color: compile.builtCleanly ? pine : '#974119' }}>
          <strong>{compile.builtCleanly ? t('编译通过', 'Compiled') : t('编译异常', 'Compile failed')}</strong>
          {' · '}{t(`${compile.errorCount} 个错误`, `${compile.errorCount} ${compile.errorCount === 1 ? 'error' : 'errors'}`)}
          {' · '}{t(`${compile.warningCount} 条警告`, `${compile.warningCount} ${compile.warningCount === 1 ? 'warning' : 'warnings'}`)}
          {compile.errors?.map((error, i) => (
            <div key={i}>{[error.file, error.line, error.message].filter(Boolean).join(' · ')}</div>
          ))}
        </div>
      )}
      {changes?.map((change, i) => (
        <details key={i}>
          <summary style={{ cursor: 'pointer', color: pine }}>{t('查看改动', 'View changes')} · {change.filePath}</summary>
          <div style={{ marginTop: 5, whiteSpace: 'pre-wrap', font: '12px/1.6 ui-monospace, monospace' }}>
            <div style={{ padding: 6, background: '#fdf0e9', color: '#85341c' }}>− {change.oldText}</div>
            <div style={{ padding: 6, background: '#eaf4ed', color: pine }}>+ {change.newText}</div>
          </div>
        </details>
      ))}
      {entry.error && <div role="alert" className="text-danger">{entry.error}</div>}
    </>
  )
}

export default function PdfAgentTask({
  projectId, pdfFile, wrapper,
}: {
  projectId: string
  pdfFile: PDFFile
  wrapper: PDFJSWrapper
}) {
  const { clsiServerId } = useDetachCompileContext()
  const [selection, setSelection] = useState<Selection>()
  const [instruction, setInstruction] = useState('')
  const [intent, setIntent] = useState<Intent>('discuss')
  const [state, setState] = useState<'idle' | 'saving' | 'failed'>('idle')
  const [routing, setRouting] = useState<AgentRouting>()
  const [routingError, setRoutingError] = useState(false)
  const [connectionId, setConnectionId] = useState('')
  const [entries, setEntries] = useState<Entry[]>([])
  const [active, setActive] = useState('')
  const [top, setTop] = useState(false)
  const [cancelling, setCancelling] = useState('')
  const entry = entries.find(item => item.id === active)
  const pending = entries.filter(item => item.status === 'pending')
  const base = `/project/${projectId}/agent-tasks`
  const saving = state === 'saving'

  useEffect(() => {
    const container = wrapper.container
    function onSelect(event: Event) {
      if (saving || (event instanceof KeyboardEvent && !event.shiftKey)) return
      const captured = captureSelection(wrapper, pdfFile, clsiServerId)
      if (!captured) return
      const rect = window.getSelection()?.getRangeAt(0).getBoundingClientRect()
      const bounds = container.getBoundingClientRect()
      setTop(!!rect && rect.top - bounds.top > bounds.bottom - rect.bottom)
      setActive('')
      setSelection(captured)
      setState('idle')
      setRouting(undefined)
      setRoutingError(false)
    }
    container.addEventListener('pointerup', onSelect)
    container.addEventListener('keyup', onSelect)
    return () => {
      container.removeEventListener('pointerup', onSelect)
      container.removeEventListener('keyup', onSelect)
    }
  }, [wrapper, pdfFile, clsiServerId, saving])

  useEffect(() => {
    if (!selection) return
    const abort = new AbortController()
    function reload() {
      getJSON<AgentRouting>('/user/agent-connections/state', { signal: abort.signal })
        .then(result => {
          if (abort.signal.aborted) return
          setRouting(result)
          setRoutingError(false)
          setConnectionId(id => result.connections.some(item => item.id === id)
            ? id : result.defaultConnectionId ?? result.connections[0]?.id ?? '')
        })
        .catch(() => {
          if (!abort.signal.aborted) setRoutingError(true)
        })
    }
    reload()
    window.addEventListener('focus', reload)
    return () => {
      abort.abort()
      window.removeEventListener('focus', reload)
    }
  }, [selection])

  function update(id: string, patch: Partial<Entry>) {
    setEntries(items => items.map(item => item.id === id ? { ...item, ...patch } : item))
  }

  async function cancel(id: string) {
    setCancelling(id)
    try {
      await postJSON(`${base}/${id}/cancel`, { body: {} })
      update(id, { status: 'cancelled', error: undefined })
    } catch {
      update(id, { error: t('取消失败，请核对待办状态后重试。', 'Couldn’t cancel. Check the task status and try again.') })
    } finally {
      setCancelling('')
    }
  }

  function close() {
    setSelection(undefined)
    setInstruction('')
    setIntent('discuss')
    setState('idle')
    setActive('')
  }

  function handleEscape(event: ReactKeyboardEvent) {
    if (event.key === 'Escape' && !saving) close()
  }

  const destination = routing?.connections.find(item => item.id === connectionId)
  const request = instruction.trim() || (intent === 'discuss' ? t(
    '请解释选中段落，讨论其论证和表述，不修改原文。',
    'Explain this passage and discuss its argument and wording. Leave the manuscript unchanged.'
  ) : '')
  const tooLong = (selection?.text.length ?? 0) > 4000
  const disabled = saving || tooLong || !request || !routing || routingError

  async function send(event: FormEvent) {
    event.preventDefault()
    if (!selection || disabled) return
    setState('saving')
    const mapped = await Promise.allSettled(
      selection.points.map(point => mapPoint(projectId, selection, point))
    )
    const locations = new Map<string, SourceLocation>()
    for (const point of mapped) {
      if (point.status !== 'fulfilled') continue
      for (const location of point.value) {
        locations.set(`${location.file}:${location.line}`, location)
      }
    }
    try {
      await postJSON(base, {
        body: {
          id: selection.id, intent,
          selectedText: selection.text,
          instruction: request,
          buildId: selection.buildId,
          connectionId: connectionId || undefined,
          points: selection.points,
          locations: Array.from(locations.values()).slice(0, 8),
        },
      })
      const queued: Entry = {
        id: selection.id, intent, status: 'pending', quote: selection.text,
        page: selection.points[0].page, instruction: request,
        destination: destination?.label ?? t('待绑定', 'Unassigned'),
      }
      setEntries(items => [queued, ...items])
      close()
      setActive(queued.id)
      window.getSelection()?.removeAllRanges()
    } catch {
      setState('failed')
    }
  }

  const quote = selection?.text ?? entry?.quote ?? ''
  const page = selection?.points[0].page ?? entry?.page
  const open = !!selection || !!entry
  const research = (
    <a style={{ ...control, textDecoration: 'none' }} href={`/project/${projectId}/research`}
      target="_blank" rel="noreferrer" title={t('打开投稿与协作', 'Open submissions and collaboration')}>
      <Icon name="calendar" />{t('投稿与协作', 'Workspace')}
    </a>
  )

  return (
    <>
      {pending.map(item => (
        <WatchTask key={item.id} url={`${base}/${item.id}`} intent={item.intent}
          update={patch => update(item.id, patch)} />
      ))}
      <form lang={language} aria-label={t('VibeLeaf 论文协作', 'VibeLeaf paper collaboration')} onSubmit={send} onKeyDown={handleEscape}
        style={{
          position: 'absolute', right: 10, ...(open && top ? { top: 52 } : { bottom: 12 }),
          width: open ? 'min(340px, calc(100% - 20px))' : 'fit-content',
          maxWidth: 'calc(100% - 20px)', maxHeight: 'calc(100% - 64px)', overflow: 'auto',
          display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 10, zIndex: 5,
          padding: open ? '10px 13px 13px' : 3, overflowWrap: 'anywhere',
          fontFamily: font, fontSize: 13, lineHeight: 1.55, colorScheme: 'light',
          color: ink, background: 'white', border: `1px solid ${line}`, borderRadius: 9,
          boxShadow: '0 2px 4px #1d28230c, 0 8px 24px #1d282319',
        }}>
        <div style={{ ...row, justifyContent: 'space-between', gap: 3 }}>
          {open && (
            <strong style={{ ...row, marginRight: 'auto', gap: 5 }}>
              <Icon name="paper" />{page && pageLabel(page)}
              <span style={note}>{entry ? t('待办', 'Task') : t('选区', 'Selection')}</span>
            </strong>
          )}
          {!open && entries.length > 0 && (
            <button type="button" className="btn btn-sm" style={control} onClick={() => setActive(entries[0].id)}>
              <Icon name="discuss" />{pending.length ? t(`${pending.length} 条待办`, `${pending.length} pending`) : t('查看反馈', 'Feedback')}
            </button>
          )}
          {research}
          {open && (
            <button type="button" className="btn btn-sm" style={{ ...control, color: muted, padding: 4 }}
              aria-label={t('关闭', 'Close')} disabled={saving} onClick={close}><Icon name="close" /></button>
          )}
        </div>
        {open && (
          <blockquote style={{
            margin: 0, padding: '7px 10px', background: paper, color: ink, borderLeft: `2px solid ${pine}`,
            maxHeight: '6em', overflow: 'auto', whiteSpace: 'pre-wrap', font: 'inherit',
          }}>{quote}</blockquote>
        )}
        {entry && (
          <>
            {entries.length > 1 && (
              <select className="form-select form-select-sm" aria-label={t('切换待办', 'Switch tasks')} value={active} style={field}
                onChange={event => setActive(event.target.value)}>
                {entries.map(item => (
                  <option key={item.id} value={item.id}>{statusLabel[item.status]} · {pageLabel(item.page)} · {item.quote.slice(0, 25)}</option>
                ))}
              </select>
            )}
            <div role="status" style={{ ...note, ...row }}>
              <strong style={{ color: statusColor[entry.status] }}>
                {entry.status === 'pending' && entry.reply ? t('已回复', 'Replied') : statusLabel[entry.status]}
              </strong>
              <span>{entry.destination} · {entry.intent === 'edit' ? t('改稿', 'Edit') : t('讨论', 'Discuss')}</span>
            </div>
            <div style={{ whiteSpace: 'pre-wrap' }}>{entry.instruction}</div>
            <Feedback key={entry.id} entry={entry} />
            {entry.status === 'pending' && !entry.changes?.length && (
              <div style={{ ...row, justifyContent: 'flex-end' }}>
                {!entry.reply && <span style={{ ...note, flex: '1 1 140px' }}>{t('请在客户端读取论文待办。', 'Ask your agent to open this task.')}</span>}
                <button type="button" className="btn btn-sm" style={{ ...control, color: muted, borderColor: line }}
                  disabled={!!cancelling} onClick={() => cancel(entry.id)}>
                  {cancelling === entry.id ? t('正在取消…', 'Cancelling…') : t('取消待办', 'Cancel task')}
                </button>
              </div>
            )}
          </>
        )}
        {selection && (
          <>
            <div style={{ display: 'flex', flexWrap: 'wrap', padding: 3, background: '#f0f2ed', borderRadius: 7 }}
              role="group" aria-label={t('协作方式', 'Task type')}>
              {(['discuss', 'edit'] as const).map(mode => (
                <button type="button" className="btn btn-sm" key={mode} disabled={saving}
                  style={{
                    ...control, flex: 1, color: intent === mode ? pine : muted,
                    ...(intent === mode ? { background: 'white', boxShadow: '0 1px 3px #1d282321' } : {}),
                  }}
                  aria-pressed={intent === mode} onClick={() => setIntent(mode)}>
                  <Icon name={mode} />{mode === 'discuss' ? t('先讨论', 'Discuss first') : t('直接修改', 'Edit directly')}
                </button>
              ))}
            </div>
            <textarea aria-label={t('留言', 'Instructions')} className="form-control form-control-sm" rows={2} maxLength={1200}
              style={{ ...field, resize: 'vertical', minHeight: 65, lineHeight: 1.5 }}
              placeholder={intent === 'discuss' ? t('想讨论什么？可留空', 'What would you like to discuss? (optional)') : t('写下修改要求', 'Describe the changes you want')}
              onKeyDown={event => {
                if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  event.currentTarget.form?.requestSubmit()
                }
              }}
              value={instruction} onChange={event => setInstruction(event.target.value)} disabled={saving} />
            {routingError && <button type="button" className="btn btn-sm" style={control} onClick={() => setSelection({ ...selection })}>{t('重新读取连接', 'Reload connections')}</button>}
            {tooLong && <div role="alert">{t('请选择不超过 4000 字符的文字。', 'Select up to 4,000 characters.')}</div>}
            {state === 'failed' && <div className="text-danger" role="alert">{t('提交失败，请检查连接和项目编辑权限。', 'Couldn’t add the task. Check your connection and project edit permissions.')}</div>}
            {routing && !destination && <div style={note}>{t('绑定客户端后可领取待办。', 'Connect a client to pick up this task.')}</div>}
            <div style={{ ...row, gap: 5 }}>
              <select aria-label={t('连接', 'Agent connection')} className="form-select form-select-sm" style={{ ...field, flex: '1 1 126px' }}
                title={destination?.label}
                value={connectionId} onChange={event => setConnectionId(event.target.value)}
                disabled={saving || !routing?.connections.length}>
                {routing?.connections.length ? routing.connections.map(item => (
                  <option key={item.id} value={item.id}>{item.label} · {agentNames[item.provider]}</option>
                )) : <option value="">{routingError ? t('连接读取失败', 'Couldn’t load connections') : routing ? t('尚未绑定客户端', 'No clients connected') : t('读取连接…', 'Loading connections…')}</option>}
              </select>
              <a style={{ ...control, height: 32 }} href="/user/agent-connections" target="_blank" rel="noreferrer"
                aria-label={t('管理连接', 'Manage connections')} title={t('管理连接', 'Manage connections')}>
                <Icon name="connection" />{routing && !destination ? t('绑定', 'Connect') : ''}
              </a>
              <button className="btn btn-sm" style={{ ...control, padding: '6px 10px', marginLeft: 'auto', background: pine, color: 'white' }}
                type="submit" title={t('加入待办（⌘ / Ctrl + Enter）', 'Add task (⌘ / Ctrl + Enter)')} disabled={disabled}>
                {saving ? t('提交中…', 'Adding…') : t('加入待办', 'Add task')}<Icon name="arrow" />
              </button>
            </div>
          </>
        )}
      </form>
    </>
  )
}
