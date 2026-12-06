const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

test('all visible tasks, including newly created active tasks, are collapsed into the all-tasks modal', () => {
  assert.match(app, /const allTaskCards=visible\.map\(renderTaskCard\)\.join\(''\)/);
  assert.match(app, /查看全部任务（\$\{visible\.length\}）/);
  assert.match(app, /<div id="task-history-content" hidden>\$\{allTaskCards\}<\/div>/);
  assert.doesNotMatch(app, /const activeCards=visible\.filter/);
  assert.match(app, /modal\('全部任务',content/);
});

test('creating a task clears stale filters so the new task is included in the all-tasks modal', () => {
  const createHandler = app.slice(app.indexOf("if(formId==='task-create-form')"), app.indexOf("else if(formId==='notifications-read-all')"));
  for (const setting of [
    "showMine=false",
    "taskStatusFilter='全部状态'",
    "taskPriorityFilter='全部优先级'",
    "taskOwnerFilter='全部成员'",
    "taskDueFilter=''",
    "taskOverdueOnly=false",
    "workQuery=''"
  ]) assert.ok(createHandler.includes(setting), `missing reset: ${setting}`);
});
