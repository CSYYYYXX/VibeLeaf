import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const web = '/overleaf/services/web'
const assets = join(web, 'public')
const views = join(web, 'app/views')
function replaceOnce(file, marker, replacement) {
  const path = join(views, file + '.pug')
  const source = readFileSync(path, 'utf8')
  if (source.split(marker).length !== 2) throw new Error('Unexpected CE template in ' + file)
  writeFileSync(path, source.replace(marker, () => replacement))
}

for (const file of ['vibeleaf.svg', 'vibeleaf.css']) {
  copyFileSync(new URL(file, import.meta.url), join(assets, file))
}
// The two fans share a spine. Their tangents follow the turn of a page.
const lines = []
for (let i = 0; i <= 40; i++) {
  const t = i / 40
  const curl = Math.sin(t * Math.PI)
  lines.push(
    'M245 335 C193 ' + (241 - t * 124) + ' ' + (99 + 75 * t) + ' ' + (328 - t * 217) + ' ' + (23 + 91 * t) + ' ' + (262 - t * 157),
    'M245 335 C' + (265 + 69 * t) + ' ' + (160 + t * 144) + ' ' + (330 + 86 * t - 30 * curl) + ' ' + (171 + 132 * t) + ' ' + (385 + 115 * t) + ' ' + (32 + 207 * t),
  )
}
writeFileSync(join(assets, 'pages.svg'),
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 520 384">' +
  '<path fill="none" stroke="#164e3a" stroke-width="1.12" d="' + lines.join(' ') + '"/></svg>')
const symbol = readFileSync(join(assets, 'vibeleaf.svg'), 'utf8')
for (const file of ['favicon.svg', 'mask-favicon.svg']) writeFileSync(join(assets, file), symbol)
for (const [status, color] of Object.entries({ compiling: '#bd792b', compiled: '#208959', error: '#bd3939' })) {
  const badge = '<circle cx="25" cy="24.5" r="5" fill="' + color + '" stroke="white" stroke-width="1.8"/>'
  writeFileSync(join(assets, 'favicon-' + status + '.svg'), symbol.replace('</svg>', badge + '</svg>'))
}
replaceOnce('layout-base', '\t\tblock _headLinks', "\t\tlink(rel='stylesheet' href='/vibeleaf.css?v=0.6.0')\n\t\tblock _headLinks")
replaceOnce('user/login', '\tmain#main-content.content', [
  '\tmain#main-content.content.vl-login',
  '\t\t.vl-frontispiece(aria-hidden="true")',
  '\t\t\timg(src="/pages.svg" alt="")',
].join('\n'))
// Pug's server-side cache in CE is precompiled per entry page, including its layout.
for (const name of ['user/login', 'user/register', 'user/passwordReset', 'project/list-react', 'project/ide-react', 'project/ide-react-detached']) {
  unlinkSync(join(views, name + '.js'))
}
