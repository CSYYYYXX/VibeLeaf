import { currentLanguage, t } from '../language.mjs'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { registry } from './registry.mjs'

const id = z.string().regex(/^[a-f0-9]{24}$/)
const line = z.string().trim().min(1).max(140).regex(/^[^\x00-\x1f\x7f]+$/)
const entryInput = z.object({
  id,
  type: z.string(),
  title: line,
  assignee: id.nullable(),
  fields: z.record(z.string(), z.string()),
  date: z.string().regex(/^20\d\d-\d\d-\d\dT\d\d:\d\d$/).optional(),
  zone: z.string().min(1).max(80).optional(),
  lead: z.number().int().min(0).max(60 * 24 * 90).default(0),
  channels: z.array(z.enum(['email', 'feishu'])).max(2).default([]),
}).strict()
const version = z.number().int().nonnegative()
export const command = z.discriminatedUnion('action', [
  z.object({ action: z.literal('save'), version, entry: entryInput }).strict(),
  z.object({ action: z.literal('preview'), version, entry: entryInput }).strict(),
  z.object({ action: z.literal('delete'), version, id }).strict(),
  z.object({ action: z.literal('complete'), version, id, done: z.boolean() }).strict(),
  z.object({ action: z.literal('toggle'), version, type: z.string(), enabled: z.boolean() }).strict(),
])

export class InputError extends Error {}

// Collect the offsets on both sides of a potential clock change. A skipped or
// twice-occurring wall time must be resolved by the author before scheduling.
export function utcTime(date, zone) {
  const wall = Date.parse(date + ':00Z')
  if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0, 16) !== date) {
    throw new InputError(t('请检查日期和时间。', 'Check the date and time.'))
  }
  if (zone === 'AoE') return wall + 12 * 3600000
  let fmt
  try {
    fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit',
      day: '2-digit', hour: '2-digit', minute: '2-digit',
    })
  } catch {
    throw new InputError(t('请选择有效时区。', 'Select a valid time zone.'))
  }
  function localTime(time) {
    const parts = Object.fromEntries(fmt.formatToParts(time).map(part => [part.type, part.value]))
    return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute)
  }
  const offsets = new Set([wall - 86400000, wall, wall + 86400000].map(t => localTime(t) - t))
  const matches = [...offsets].map(offset => wall - offset).filter(time => localTime(time) === wall)
  if (matches.length !== 1) throw new InputError(t('该时间遇到夏令时切换，请换一个时间或选择 UTC。', 'This time is missing or ambiguous due to daylight saving time. Choose another time or UTC.'))
  return matches[0]
}

function normalize(entry, context) {
  const registration = registry.get(entry.type)
  if (!registration) throw new InputError(t('找不到这个插件。', 'Plugin not found.'))
  const { plugin, schema } = registration
  const fields = schema.safeParse(entry.fields)
  if (!fields.success) throw new InputError(t('请检查插件字段和链接格式。', 'Check the plugin fields and URLs.'))
  if (plugin.assigned && !entry.assignee) throw new InputError(t('请选择负责人。', 'Select an assignee.'))
  if (entry.assignee && !context.members.some(member => member.id === entry.assignee)) {
    throw new InputError(t('负责人已不在项目中，请重新选择。', 'The assignee left the project. Select another member.'))
  }
  const channels = [...new Set(entry.channels)]
  if (channels.length) {
    if (!context.owner) throw new InputError(t('只有项目所有者可开启外部提醒。', 'Only the project owner can enable external reminders.'))
    if (!entry.lead) throw new InputError(t('请设置提前提醒时间。', 'Choose how far in advance to send the reminder.'))
    if (channels.includes('email') && !entry.assignee) throw new InputError(t('邮件需要指定一位负责人。', 'Select an assignee to receive the email.'))
    if (channels.some(channel => !context.channels[channel])) throw new InputError(t('所选提醒通道未配置。', 'The selected reminder channel is not configured.'))
  }
  if (!plugin.scheduled) {
    if (channels.length || entry.lead || entry.zone || entry.date) throw new InputError(t('此插件不支持日程。', 'This plugin does not support scheduling.'))
    return { ...entry, fields: fields.data }
  }
  if (!entry.date || !entry.zone) throw new InputError(t('请填写截止时间和时区。', 'Enter the deadline and time zone.'))
  const due = utcTime(entry.date, entry.zone)
  return { ...entry, fields: fields.data, channels, due, remindAt: entry.lead ? due - entry.lead * 60000 : null }
}

export function applyCommand(workspace, input, context) {
  const { entries, disabled } = workspace
  if (input.action === 'toggle') {
    if (!context.owner || !registry.has(input.type)) throw new InputError(t('只有所有者可管理项目插件。', 'Only the project owner can manage plugins.'))
    const next = new Set(disabled)
    if (input.enabled) next.delete(input.type)
    else next.add(input.type)
    return { entries, disabled: [...next] }
  }
  const key = input.entry?.id ?? input.id
  const previous = entries.find(entry => entry.id === key)
  if (disabled.includes(previous?.type ?? input.entry?.type)) throw new InputError(t('该插件已经关闭。', 'This plugin is disabled.'))
  if (previous?.channels.length && !context.owner &&
      !(input.action === 'complete' && input.done && previous.assignee === context.me)) {
    throw new InputError(t('仅所有者可修改已开启外部提醒的事项。', 'Only the owner can edit items with external reminders.'))
  }
  if (input.entry) {
    if (previous && previous.type !== input.entry.type) throw new InputError(t('不能改变事项所属的插件。', 'An item cannot be moved to another plugin.'))
    if (!previous && entries.length >= 200) throw new InputError(t('项目已有 200 个事项，请先清理已完成的记录。', 'This project has 200 items. Remove completed items to make room.'))
    const entry = normalize(input.entry, context)
    entry.done = previous?.done ?? false
    if (entry.channels.length) {
      entry.approvedBy = context.me
      entry.language = currentLanguage()
    }
    if (input.action === 'preview') return { preview: reminderText(entry, context) }
    return { entries: [...entries.filter(e => e.id !== key), entry], disabled }
  }
  if (!previous) throw new InputError(t('该事项已被删除。', 'This item has been deleted.'))
  if (input.action === 'delete') return { entries: entries.filter(e => e.id !== key), disabled }
  return { entries: entries.map(e => e.id === key ? { ...e, done: input.done } : e), disabled }
}

export function reminderText(entry, context) {
  const who = context.members.find(member => member.id === entry.assignee)?.label || t('全体作者', 'All authors')
  const scheduled = entry.date ? t('\n截止时间  ', '\nDue  ') + entry.date.replace('T', ' ') + ' ' + entry.zone : ''
  return t('【论文协作】', '[VibeLeaf] ') + context.project.title + '\n' + entry.title + scheduled + t('\n负责人  ', '\nAssigned to  ') + who
}

export function jobsFor(workspace) {
  const jobs = []
  for (const entry of workspace.entries) {
    if (entry.done || !entry.remindAt || !registry.has(entry.type) || workspace.disabled.includes(entry.type)) continue
    for (const channel of entry.channels) {
      const key = [workspace._id, entry.id, entry.due, entry.remindAt, entry.assignee, channel]
      const id = createHash('sha256').update(JSON.stringify(key)).digest('hex')
      jobs.push({ id, entryId: entry.id, channel, at: entry.remindAt, until: entry.due })
    }
  }
  return jobs
}
