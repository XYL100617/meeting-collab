const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
const server = fs.readFileSync(path.join(__dirname, '..', 'server.mjs'), 'utf8');

test('提交验收移除日志关联和成果链接，保留文件/文件夹交付及必填说明', () => {
  const form = app.slice(app.indexOf("if(action==='submit'){"), app.indexOf("}else if(action==='return')", app.indexOf("if(action==='submit'){")));
  assert.doesNotMatch(form, /关联工作日志|name="logIds"|按住 Ctrl/);
  assert.doesNotMatch(form, /成果链接|name="artifacts"/);
  assert.match(form, /name="artifactFiles"/);
  assert.match(form, /name="artifactFolders"[^>]*webkitdirectory/);
  assert.match(app, /upload\.append\('relativePath',file\.webkitRelativePath\)/);
  assert.match(server, /requestedRelativePath=String\(field\('relativePath'\)\|\|''\)/);
  assert.match(form, /name="note" required/);
});
