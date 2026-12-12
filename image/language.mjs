import { AsyncLocalStorage } from 'node:async_hooks'
import { language } from './locale.mjs'

// Scope language to one HTTP request, MCP call or background task. Existing
// jobs created before language support keep their original Chinese receipts.
const scope = new AsyncLocalStorage()
export const currentLanguage = () => scope.getStore() ?? 'zh-CN'
export const inLanguage = (locale, fn) => scope.run(locale ?? currentLanguage(), fn)
export const t = (zh, english) => currentLanguage() === 'en' ? english : zh

export function requestLanguage(req) {
  const override = req.query?.lang ?? req.headers['x-vibeleaf-lang']
  if (override === 'en' || override === 'zh-CN') return override
  return language(req.headers.cookie, req.headers['accept-language'])
}
