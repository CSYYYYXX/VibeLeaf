import { t } from './image/language.mjs'
import { safeEdit } from './tasks.mjs'

// “自己改” never invokes a model. Validate again in taskApi just before the OT write.
export async function replaceFromPhone({ api, task, read, signal }) {
  if (!task.manual || !task.mobile || task.intent !== 'edit') throw new Error(t('需要作者指定替换原文。', 'The author must specify the replacement.'))
  signal.throwIfAborted()
  const file = task.locations?.[0]?.file
  const patch = file?.endsWith('.tex') && safeEdit(await read(file), file, task.selectedText, task.instruction, task.locations)
  signal.throwIfAborted()
  if (!patch) {
    return api.progress({ op: 'reply', reply: t('没有写入。请选中能唯一对应源码的纯文本，或打开源码编辑。', 'No changes were made. Select a unique plain-text passage or edit the source directly.') })
  }
  await api.replace(patch)
  const result = await api.compile(true)
  if (!result.taskCompleted) {
    await api.progress({ op: 'reply', reply: t('修改已经写入，编译未通过。请查看错误或在电脑阅读器撤回。', 'The edit was saved, but compilation failed. Check the errors or undo the edit in the desktop reader.') })
  }
}
