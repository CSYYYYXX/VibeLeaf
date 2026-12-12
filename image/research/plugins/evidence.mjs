export default {
  id: 'evidence',
  title: '论据与出处',
  action: '记录论据',
  placeholder: '需要支撑的结论或图表',
  empty: '记录结论所用的文献、实验版本或原始数据，供共同作者复核。',
  fields: [
    { key: 'reference', label: '文献、实验或数据版本', type: 'text' },
    { key: 'link', label: '证据链接', type: 'url', optional: true },
    { key: 'notes', label: '复核说明', type: 'textarea', optional: true },
  ],
}
