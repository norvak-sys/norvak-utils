const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../userscripts/instagram-image-saver/instagram-image-saver.user.js'), 'utf8');
test('initializes once and exposes cache controls', () => {
  const window = { fetch: async () => {}, addEventListener(type, callback) { if (type === 'keydown') this.onKeydown = callback; } };
  class XHR { send() {} }
  const context = vm.createContext({window, XMLHttpRequest: XHR, document: {addEventListener() {}}, URL, console});
  vm.runInContext(source, context);
  assert.equal(typeof window.onKeydown, 'function');
  const hook = window.fetch;
  vm.runInContext(source, context);
  assert.equal(window.fetch, hook);
  assert.equal(window.NorvakImageSaver.stats().cacheKeys, 0);
  assert.equal(window.NorvakImageSaver.stats().maxKeys, 3000);
  assert.equal(window.NorvakImageSaver.enable(false), false);
  assert.equal(window.NorvakImageSaver.enable(true), true);
  window.NorvakImageSaver.clear();
});
