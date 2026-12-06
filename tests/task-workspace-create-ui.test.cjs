const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const app = readFileSync(join(__dirname, '..', 'public', 'app.js'), 'utf8');

test('creating a task switches to all member tasks and clears stale filters', () => {
  const createBranch = app.match(/if\(formId==='task-create-form'\)\{([\s\S]*?)\}else if\(formId==='notifications-read-all'/)?.[1];
  assert.ok(createBranch, 'task creation submit handler exists');
  for (const expected of [
    "showMine=false",
    "taskStatusFilter='全部状态'",
    "taskPriorityFilter='全部优先级'",
    "taskOwnerFilter='全部成员'",
    "taskDueFilter=''",
    "taskOverdueOnly=false",
    "workQuery=''",
    "currentView='work'",
    'render()'
  ]) assert.ok(createBranch.includes(expected), `task creation handler should apply ${expected}`);
});

test('task cards show the system creation timestamp down to seconds', () => {
  assert.match(app, /createdTime=Date\.parse\(t\.createdAt\|\|''\)[\s\S]{0,500}second:'2-digit'/);
  assert.match(app, /创建时间 \$\{esc\(createdAtLabel\)\}/);
});
