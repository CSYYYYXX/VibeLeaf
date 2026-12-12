export default {
  id: 'submission',
  title: '投稿日历',
  action: '添加截稿时间',
  placeholder: '会议、期刊或投稿事项',
  empty: '添加摘要、全文或修订截止时间，按会议时区倒计时。',
  scheduled: true,
  fields: [
    { key: 'stage', label: '阶段', type: 'select', options: ['摘要', '全文', '补充材料', '答辩', '修订', '终稿', '其他'] },
    { key: 'link', label: '投稿链接', type: 'url', optional: true },
  ],
}
