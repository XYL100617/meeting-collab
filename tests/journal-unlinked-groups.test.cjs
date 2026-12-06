const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

test('未关联主任务日志整体默认收起，关联分工显示具体名称，独立日志标题取正文介绍', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  const line = source.split('\n').find(item => item.startsWith('function renderUnlinkedJournalGroups('));
  assert.ok(line, 'renderUnlinkedJournalGroups should exist');
  const context = {
    state: { assignments: [{ id: 'a-1', content: '整理第二轮访谈录音与主题编码' }] },
    esc: value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char])),
    logCard: log => `<article class="log-card">${log.id}</article>`
  };
  vm.createContext(context);
  vm.runInContext(line, context);
  const html = vm.runInContext(`renderUnlinkedJournalGroups([
    {id:'l-1', linkAssignmentId:'a-1', link:'整理第二轮访谈录音与主题编码', text:'已完成访谈录音整理'},
    {id:'l-2', text:'补充社区走访的现场观察与问题记录', date:'2026-11-02', author:'李娜'}
  ])`, context);
  assert.match(html, /<details class="journal-unlinked">/);
  assert.match(html, /关联工作分工：整理第二轮访谈录音与主题编码/);
  assert.match(html, /<details class="journal-independent-log"/);
  assert.match(html, /补充社区走访的现场观察与问题记录/);
  assert.doesNotMatch(html, /查看更多/);
  assert.doesNotMatch(html, /<details class="journal-unlinked" open/);
  assert.doesNotMatch(html, /<details class="journal-independent-log"[^>]* open/);
});
