import { readdirSync } from 'node:fs'
import { z } from 'zod'

const key = z.string().regex(/^[a-z][a-zA-Z0-9_-]{0,38}$/)
const descriptor = z.object({
  id: key,
  title: z.string().trim().min(1).max(32),
  action: z.string().min(1),
  placeholder: z.string(),
  empty: z.string(),
  scheduled: z.boolean().default(false),
  assigned: z.boolean().default(false),
  fields: z.array(z.object({
    key,
    label: z.string().min(1),
    type: z.enum(['text', 'url', 'textarea', 'select']),
    options: z.array(z.string().min(1)).min(1).optional(),
    optional: z.boolean().default(false),
  }).strict()).max(12),
}).strict()

function fieldSchema(field) {
  const { type, options, optional } = field
  let schema = z.string().trim().min(1).max(type === 'textarea' ? 2000 : 240)
  if (type === 'url') {
    schema = z.string().trim().max(1500).url().refine(value => {
      try {
        const url = new URL(value)
        return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
      } catch {
        return false
      }
    })
  }
  if (type === 'select') {
    if (!options) throw new Error('Select fields require options')
    schema = z.enum(options)
  }
  return optional ? schema.or(z.literal('')).optional() : schema
}

// Only the administrator can install trusted server modules into this directory.
const root = new URL('./plugins/', import.meta.url)
export const registry = new Map()
for (const name of readdirSync(root).filter(name => name.endsWith('.mjs')).sort()) {
  const plugin = descriptor.parse((await import(new URL(name, root).href)).default)
  if (registry.has(plugin.id)) throw new Error('Duplicate research plugin: ' + plugin.id)
  const fields = Object.fromEntries(plugin.fields.map(field => [field.key, fieldSchema(field)]))
  if (Object.keys(fields).length !== plugin.fields.length) throw new Error('Duplicate field: ' + plugin.id)
  registry.set(plugin.id, { plugin, schema: z.object(fields).strict() })
}

export const plugins = [...registry.values()].map(item => item.plugin)
  .sort((left, right) => Number(right.id === 'submission') - Number(left.id === 'submission'))
