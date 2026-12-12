import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const entry = fileURLToPath(new URL('./view.mjs', import.meta.url))
const source = await readFile(new URL('./index.html', import.meta.url), 'utf8')
const bundled = await build({
  entryPoints: [entry],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  write: false,
  metafile: true,
})
const script = bundled.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')
const html = source.replace('<!-- BUNDLED_WORKBENCH -->', () => `<script type="module">${script}</script>`)
await writeFile(new URL('./app.html', import.meta.url), html)

// Collect the license texts of libraries actually bundled into the MCP app.
const packageRoots = new Set()
for (const input of Object.keys(bundled.metafile.inputs)) {
  const parts = input.split('node_modules/')
  if (parts.length < 2) continue
  const relative = parts.pop()
  const name = relative.split('/').slice(0, relative.startsWith('@') ? 2 : 1).join('/')
  packageRoots.add(parts.join('node_modules/') + 'node_modules/' + name)
}
const notices = []
for (const dir of [...packageRoots].sort()) {
  const { name, version } = JSON.parse(await readFile(dir + '/package.json', 'utf8'))
  const license = await readFile(dir + '/LICENSE', 'utf8')
  notices.push(name + ' ' + version + '\n' + license)
}
await writeFile(new URL('./NOTICES.txt', import.meta.url), notices.join('\n\n'))

// Bundle the locked PDF.js browser distribution with the server image.
const pdf = new URL('../', import.meta.resolve('pdfjs-dist'))
const out = new URL('./pdfjs/', import.meta.url)
async function asset(source, target = source) {
  const bytes = await readFile(new URL(source, pdf))
  const dest = new URL(target, out)
  const existing = await readFile(dest).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!existing?.equals(bytes)) await writeFile(dest, bytes)
}
await mkdir(out, { recursive: true })
await asset('LICENSE')
for (const dir of ['cmaps', 'standard_fonts', 'wasm']) {
  await mkdir(new URL(dir, out), { recursive: true })
  for (const name of await readdir(new URL(dir, pdf))) await asset(dir + '/' + name)
}
for (const name of ['pdf', 'pdf.worker']) {
  await asset('legacy/build/' + name + '.min.mjs', name + '.mjs')
}
