import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const web = '/overleaf/services/web'
const useChinese = String.raw`(document.cookie.match(/(?:^|;\s*)vibeleaf-lang=(en|zh-CN)(?:;|$)/)?.[1] ?? navigator.language).toLowerCase().startsWith('zh')`

function insert(file, marker, replacement) {
  const path = join(web, file)
  const source = readFileSync(path, 'utf8')
  if (source.split(marker).length !== 2) {
    throw new Error(`Unexpected Overleaf 6.3.4 source in ${file}`)
  }
  writeFileSync(path, source.replace(marker, replacement))
}

if (process.argv[2] === 'frontend') {
  const directory = 'frontend/js/features/pdf-preview/components'
  const viewer = `${directory}/pdf-js-viewer.tsx`
  copyFileSync(
    '/tmp/overleaf-agent/pdf-agent-task.tsx',
    join(web, directory, 'pdf-agent-task.tsx')
  )
  insert(
    viewer,
    "import PdfViewerControlsToolbar from './pdf-viewer-controls-toolbar'",
    "import PdfViewerControlsToolbar from './pdf-viewer-controls-toolbar'\nimport PdfAgentTask from './pdf-agent-task'"
  )
  insert(
    viewer,
    '      {toolbarInfoLoaded && (',
    '      {pdfJsWrapper && (\n' +
      '        <PdfAgentTask projectId={projectId} pdfFile={pdfFile} wrapper={pdfJsWrapper} />\n' +
      '      )}\n' +
      '      {toolbarInfoLoaded && ('
  )
  const accountMenu = 'frontend/js/shared/components/navbar/account-menu-items.tsx'
  insert(accountMenu, '  const logOutFormId =', `  const vlChinese = typeof document !== 'undefined' && ${useChinese}\n  const logOutFormId =`)
  insert(
    accountMenu,
    '      {showSubscriptionLink ? (',
    '      <NavDropdownLinkItem href="/user/agent-connections">\n' +
      "        {vlChinese ? '连接设置' : 'Agent connections'}\n" +
      '      </NavDropdownLinkItem>\n' +
      '      <NavDropdownLinkItem href="/mobile">{vlChinese ? "手机协作" : "Mobile reader"}</NavDropdownLinkItem>\n' +
      '      <NavDropdownLinkItem href="/user/agent-connections/source">{vlChinese ? "VibeLeaf 源码" : "VibeLeaf source"}</NavDropdownLinkItem>\n' +
      '      {showSubscriptionLink ? ('
  )
} else if (process.argv[2] === 'webpack') {
  const status = readFileSync('/proc/self/status', 'utf8')
  const ranges = status.match(/^Cpus_allowed_list:\s*(.+)$/m)[1]
  const selected = []
  for (const range of ranges.split(',')) {
    const [start, end = start] = range.split('-').map(Number)
    for (let cpu = start; cpu <= end && selected.length < 6; cpu++) {
      selected.push(cpu)
    }
  }
  const result = spawnSync(
    'taskset',
    ['-c', selected.join(','), 'yarn', 'webpack:production'],
    { stdio: 'inherit' }
  )
  process.exit(result.status ?? 1)
} else if (process.argv[2] === 'server') {
  insert(
    'config/settings.defaults.js',
    "    'launchpad',",
    "    'launchpad',\n    'agent-tasks',"
  )
  insert(
    'app/src/infrastructure/mongodb.mjs',
    'export const db = {',
    "export const db = {\n  agentTasks: internalDb.collection('agentTasks'),\n  agentConnections: internalDb.collection('agentConnections'),\n  agentMobileDevices: internalDb.collection('agentMobileDevices'),\n  researchWorkspace: internalDb.collection('researchWorkspace'),\n  researchReminders: internalDb.collection('researchReminders'),"
  )
  const settings = 'app/views/user/settings'
  insert(
    `${settings}.pug`,
    '\t\t#settings-page-root',
    [
      '\t\t.container.pt-3',
      "\t\t\ta#vl-connections.btn.btn-outline-primary.btn-sm(href='/user/agent-connections') Agent connections",
      '\t\t\tscript(nonce=scriptNonce).',
      `\t\t\t\tif (${useChinese}) document.getElementById('vl-connections').textContent = '连接设置'`,
      '\t\t#settings-page-root',
    ].join('\n')
  )
  unlinkSync(join(web, `${settings}.js`))
} else {
  throw new Error('Expected frontend, webpack, or server')
}
