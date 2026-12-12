import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, copyFile, mkdir, mkdtemp, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { OverleafRuntime, readConfig } from 'overleaf-web-mcp/core'

const providers = new Map([
  ['codex', 'Codex'],
  ['claude-code', 'Claude Code'],
  ['antigravity', 'Antigravity'],
  ['opencode', 'OpenCode'],
  ['other', 'Other MCP client'],
])

async function installAntigravityConfig(file, name, entry) {
  let config = {}
  let original
  try {
    original = await readFile(file, 'utf8')
    config = JSON.parse(original)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  if (!config || Array.isArray(config) || typeof config !== 'object' ||
      (config.mcpServers && (Array.isArray(config.mcpServers) || typeof config.mcpServers !== 'object'))) {
    throw new Error('The Antigravity MCP configuration has an unexpected structure')
  }
  config.mcpServers ??= {}
  config.mcpServers[name] = entry
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${randomUUID()}.tmp`
  await writeFile(temporary, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  try {
    const current = await readFile(file, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (current !== original) throw new Error('Antigravity configuration changed during setup')
    await rename(temporary, file)
  } finally {
    await unlink(temporary).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
  }
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      'saved-session': { type: 'string' },
      'config': { type: 'string' },
      'print-config': { type: 'boolean' },
    },
  })
  const [provider, preferredLabel] = positionals
  if (!providers.has(provider) || positionals.length > 2) {
    throw new Error('Usage: node connect.mjs codex|claude-code|antigravity|opencode|other [device name]')
  }
  const label = preferredLabel ?? `${providers.get(provider)} · ${hostname().split('.')[0]}`
  if (!label.trim() || label.length > 80) throw new Error('Use a device name between 1 and 80 characters')
  if (!process.env.OVERLEAF_BASE_URL) throw new Error('Set OVERLEAF_BASE_URL to your Overleaf site before connecting.')
  const root = resolve(process.env.OVERLEAF_AGENT_STATE_DIR ??
    join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'vibeleaf'))
  await mkdir(root, { recursive: true, mode: 0o700 })
  const directory = await mkdtemp(join(root, `${provider}-`))
  const jar = join(directory, 'overleaf.cookies.txt')
  const env = {
    OVERLEAF_BASE_URL: process.env.OVERLEAF_BASE_URL,
    OVERLEAF_COOKIE_JAR_FILE: jar,
    OVERLEAF_BROWSER_PROFILE_DIR: join(directory, 'browser'),
  }

  if (values['saved-session']) {
    await copyFile(values['saved-session'], jar)
    await chmod(jar, 0o600)
  } else {
    const cli = fileURLToPath(new URL('./cli.js', import.meta.resolve('overleaf-web-mcp/core')))
    const login = spawnSync(process.execPath, [cli, 'login'], { env: { ...process.env, ...env }, stdio: 'inherit' })
    if (login.status !== 0) throw new Error('Overleaf sign-in did not complete')
  }

  const runtime = await OverleafRuntime.create(readConfig({ ...process.env, ...env }))
  let linked
  try {
    linked = await runtime.http.postJson('/user/agent-connections/connect', { provider, label })
  } finally {
    await runtime.close()
  }

  const name = `vibeleaf-${provider}-${linked.connection.id.slice(-8)}`
  const entry = {
    command: process.execPath,
    args: [fileURLToPath(new URL('./mcp.mjs', import.meta.url))],
    env: { ...env, OVERLEAF_AGENT_CONNECTION_ID: linked.connection.id },
  }
  const openCodeEntry = {
    type: 'local',
    command: [entry.command, ...entry.args],
    environment: entry.env,
  }
  const exportFile = join(directory, provider === 'opencode' ? 'opencode.json' : 'stdio.json')
  const clientConfig = provider === 'opencode'
    ? { mcp: { servers: { [name]: openCodeEntry } } }
    : { mcpServers: { [name]: entry } }
  await writeFile(exportFile, JSON.stringify(clientConfig, null, 2) + '\n', { mode: 0o600 })
  console.log(`VibeLeaf connected · ${label}`)

  if (values['print-config']) {
    console.log(exportFile)
    return
  }
  if (provider === 'codex' || provider === 'claude-code') {
    const options = Object.entries(entry.env).flatMap(([key, value]) => ['--env', `${key}=${value}`])
    const args = provider === 'codex'
      ? ['mcp', 'add', name, ...options, '--', entry.command, ...entry.args]
      : ['mcp', 'add', '--transport', 'stdio', '--scope', 'user', ...options, name, '--', entry.command, ...entry.args]
    const cli = spawnSync(provider === 'codex' ? 'codex' : 'claude', args, { stdio: 'inherit' })
    if (cli.status === 0) {
      console.log('Open a new agent chat to load the connection.')
      return
    }
  }
  if (provider === 'opencode') {
    const options = Object.entries(entry.env).flatMap(([key, value]) => ['--env', `${key}=${value}`])
    const args = ['mcp', 'add', '--global', name, ...options, '--', entry.command, ...entry.args]
    let cli = spawnSync('opencode', args, { stdio: 'inherit' })
    const desktopCli = '/Applications/OpenCode.app/Contents/Resources/opencode-cli'
    if (cli.error?.code === 'ENOENT' && process.platform === 'darwin' && existsSync(desktopCli)) {
      cli = spawnSync(desktopCli, args, { stdio: 'inherit' })
    }
    if (cli.status === 0) {
      console.log('Start a new OpenCode session to load the connection.')
      return
    }
  }
  if (provider === 'antigravity') {
    const file = resolve(values.config ?? join(homedir(), '.gemini', 'config', 'mcp_config.json'))
    try {
      await installAntigravityConfig(file, name, entry)
      console.log(`Added MCP to ${file}. Refresh MCP servers in Antigravity.`)
      return
    } catch {
      console.log(`The existing configuration at ${file} needs a manual merge.`)
    }
  }
  console.log(`Add the MCP entry in ${exportFile} to your client.`)
}

try {
  await main()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
