// The cookie is shared across reader ports on loopback. No document or
// account data is stored in it. The site and desktop keep separate settings.
export function language(cookie, preferred) {
  const saved = /(?:^|;\s*)vibeleaf-lang=(en|zh-CN)(?:;|$)/.exec(cookie || '')
  if (saved) return saved[1]
  return /^zh(?:[-_,;]|$)/i.test(preferred || '') ? 'zh-CN' : 'en'
}

function browserLanguage() {
  let cookie = ''
  // An MCP Apps host can give its iframe an opaque origin without cookies.
  try { cookie = document.cookie } catch { /* use the browser language */ }
  return language(cookie, navigator.language)
}

export const locale = typeof document === 'undefined' ? 'en' : browserLanguage()
export const en = locale === 'en'
export const t = (zh, english) => en ? english : zh

// Run once on the static shell, before inserting paper titles, user text or PDFs.
export function translatePage(messages) {
  document.documentElement.lang = locale
  if (!en) return
  const translate = text => {
    const key = text.trim()
    return Object.hasOwn(messages, key) ? text.replace(key, () => messages[key]) : text
  }
  const nodes = document.createTreeWalker(document, NodeFilter.SHOW_TEXT)
  while (nodes.nextNode()) {
    const node = nodes.currentNode
    if (!node.parentElement?.closest('script, style, textarea, [translate="no"]')) {
      const translated = translate(node.data)
      if (translated !== node.data) node.data = translated
    }
  }
  for (const name of ['title', 'placeholder', 'aria-label', 'alt', 'aria-description']) {
    for (const el of document.querySelectorAll('[' + name + ']')) {
      if (!el.closest('[translate="no"]')) el.setAttribute(name, translate(el.getAttribute(name)))
    }
  }
}

export function bindLanguage() {
  const target = en ? 'zh-CN' : 'en'
  for (const button of document.querySelectorAll('[data-vl-language]')) {
    button.textContent = en ? '中文' : 'EN'
    button.lang = target
    button.title = en ? '切换到简体中文' : 'Switch to English'
    button.setAttribute('aria-label', button.title)
    button.addEventListener('click', event => {
      if (event.defaultPrevented) return
      document.cookie = 'vibeleaf-lang=' + target + '; Path=/; Max-Age=31536000; SameSite=Lax'
      if (browserLanguage() !== target) {
        window.alert(t('请允许本站使用 Cookie 后再切换语言。', 'Allow cookies on this site to switch languages.'))
        return
      }
      location.reload()
    })
  }
}
