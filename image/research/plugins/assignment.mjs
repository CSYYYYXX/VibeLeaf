export default {
  id: 'assignment',
  title: '作者分工',
  action: '分配任务',
  placeholder: '例如，复核表 2 的实验数字',
  empty: '把写作、实验复核和排版工作分配给项目成员。',
  scheduled: true,
  assigned: true,
  fields: [
    { key: 'section', label: '相关章节', type: 'text', optional: true },
    { key: 'details', label: '验收要求', type: 'textarea', optional: true },
  ],
}
