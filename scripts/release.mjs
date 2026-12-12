import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile, lstat, mkdtemp, rm, copyFile, readdir, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createCanvas, loadImage } from '@napi-rs/canvas'

const root = fileURLToPath(new URL('../', import.meta.url))
const dist = join(root, 'dist')
await mkdir(dist, { recursive: true })
const work = await mkdtemp(join(tmpdir(), 'vibeleaf-release-'))
const checksums = []
const common = [
  'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'LICENSE', 'NOTICE.md',
  'mcp.mjs', 'connect.mjs', 'codex-queue.mjs', 'tasks.mjs', 'companion.mjs',
  'mobile-author.mjs', 'mobile-relay.mjs', 'image/brand/vibeleaf.svg',
  'image/locale.mjs', 'image/language.mjs',
  'image/research/index.html', 'image/research/app.mjs', 'image/research/style.css',
  'reader/index.html', 'reader/reader.mjs', 'reader/reader.css',
  'reader/library.html', 'reader/library.mjs', 'reader/library.css',
]
const source = [
  ...common, 'README.md', 'README.zh-CN.md', 'CONTRIBUTING.md', 'SECURITY.md', 'docs/usage.md', 'docs/release.md',
  'docs/media/wordmark.svg', 'image/language.test.mjs',
  ...['en', 'zh-CN'].flatMap(locale =>
    ['reader.gif', 'reader.png', 'mobile-compose.png', 'mobile.png', 'workspace.png']
      .map(file => 'docs/media/' + locale + '/' + file)),
  '.gitignore', '.dockerignore', '.github/workflows/check.yml', 'scripts/release.mjs',
  'tasks.test.mjs', 'mobile-author.test.mjs', 'mobile-relay.test.mjs',
  'workbench/build.mjs', 'workbench/view.mjs', 'workbench/index.html',
  'image/Dockerfile', 'image/texlive.Dockerfile', 'image/prepare.mjs',
  'image/brand/vibeleaf.css', 'image/brand/install.mjs',
  'image/task-policy.mjs', 'image/task-policy.test.mjs',
  'image/agent-connections.mjs', 'image/agent-connections.pug', 'image/agent-tasks.mjs', 'image/pdf-agent-task.tsx',
  'image/mobile/app.mjs', 'image/mobile/index.html', 'image/mobile/index.mjs',
  'image/mobile/model.mjs', 'image/mobile/model.test.mjs', 'image/mobile/style.css',
  'image/research/delivery.mjs', 'image/research/index.mjs', 'image/research/model.mjs',
  'image/research/registry.mjs', 'image/research/research.test.mjs', 'image/research/README.md',
  ...(await readdir(join(root, 'image/research/plugins'))).filter(name => name.endsWith('.mjs'))
    .map(name => 'image/research/plugins/' + name),
]

// Public archives should not contain the builder's account or filesystem metadata.
const tarVersion = execFileSync('tar', ['--version'], { encoding: 'utf8' })
const archiveOptions = tarVersion.includes('bsdtar')
  ? ['--uid', '0', '--gid', '0', '--uname', 'root', '--gname', 'root', '--no-xattrs', '--no-acls', '--no-fflags']
  : ['--owner=0', '--group=0', '--numeric-owner']

async function archive(kind, files) {
  const name = 'vibeleaf-' + kind + '.tar.gz'
  const folder = join(work, kind)
  for (const file of files.sort()) {
    const path = resolve(root, file)
    if (!(await lstat(path)).isFile() || await realpath(path) !== path) throw Error('Expected regular file: ' + file)
    const target = join(folder, 'vibeleaf', file)
    await mkdir(dirname(target), { recursive: true })
    await copyFile(path, target)
  }
  execFileSync('tar', [...archiveOptions, '-czf', join(dist, name), '-C', folder, 'vibeleaf'], {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  })
  const hash = createHash('sha256').update(await readFile(join(dist, name))).digest('hex')
  checksums.push(hash + '  ' + name)
  console.log(name, files.length, 'files')
}
try {
  const mark = await loadImage(await readFile(join(root, 'image/brand/vibeleaf.svg')))
  await mkdir(join(dist, 'icons'), { recursive: true })
  for (const size of [16, 32, 180, 512]) {
    const canvas = createCanvas(size, size)
    const ctx = canvas.getContext('2d')
    const inset = size === 180 ? 18 : 0
    if (inset) {
      ctx.fillStyle = '#fafaf7'
      ctx.fillRect(0, 0, size, size)
    }
    ctx.drawImage(mark, inset, inset, size - 2 * inset, size - 2 * inset)
    const name = size === 180 ? 'apple-touch-icon.png' : 'favicon-' + size + 'x' + size + '.png'
    await writeFile(join(dist, 'icons', name), canvas.toBuffer('image/png'))
  }
  await archive('source', source)
  await archive('connector', [...common, 'workbench/app.html', 'workbench/NOTICES.txt'])
  await writeFile(join(dist, 'SHA256SUMS'), checksums.join('\n') + '\n')
} finally {
  await rm(work, { recursive: true, force: true })
}
