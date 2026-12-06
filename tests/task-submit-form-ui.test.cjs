const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
const server = fs.readFileSync(path.join(__dirname, '..', 'server.mjs'), 'utf8');

test('提交验收仍要求任务日志并保留成果链接与文件/文件夹交付方式', () => {
  const form = app.slice(app.indexOf("if(action==='submit'){"), app.indexOf("}else if(action==='return')", app.indexOf("if(action==='submit'){")));
  assert.match(form, /关联工作日志 \*/);
  assert.match(form, /name="logIds" multiple required/);
  assert.match(form, /成果链接/);
  assert.match(form, /http:\/\/ 或 https:\/\//);
  assert.match(form, /name="artifactFiles"/);
  assert.match(form, /name="artifactFolders"[^>]*webkitdirectory/);
  assert.match(app, /upload\.append\('relativePath',file\.webkitRelativePath\)/);
  assert.match(server, /requestedRelativePath=String\(field\('relativePath'\)\|\|''\)/);
  assert.match(server, /if\(!logIds\.length\|\|logIds\.some/);
});
