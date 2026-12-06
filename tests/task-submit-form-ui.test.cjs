const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

test('task submission makes work logs optional and supports selected files or folders', () => {
  const submitSection = app.slice(app.indexOf("}else if(action==='submit'){"), app.indexOf("}else if(action==='return')"));
  assert.match(submitSection, /关联工作日志（选填）/);
  assert.match(submitSection, /<select name="logIds" multiple>/);
  assert.doesNotMatch(submitSection, /name="logIds" multiple required/);
  assert.doesNotMatch(submitSection, /成果链接/);
  assert.match(submitSection, /name="artifactFiles"/);
  assert.match(submitSection, /name="artifactFolders"[^>]*webkitdirectory/);
  assert.match(app, /upload\.append\('relativePath',file\.webkitRelativePath\)/);
});
