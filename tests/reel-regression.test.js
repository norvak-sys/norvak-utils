const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const source = fs.readFileSync(require('node:path').join(__dirname, '../userscripts/instagram-image-saver/instagram-image-saver.user.js'), 'utf8');
const url = name => 'https://scontent.cdninstagram.com/' + name + '.jpg';
function boot() {
  let now = 1000, handler;
  const probes = [], timers = new Map(), exposed = [];
  let hits, cssStyle;
  let timer = 0;
  const window = {fetch: async () => {}, addEventListener() {}};
  class XHR { send() {} }
  class Probe { constructor() { probes.push(this); } }
  const link = {getAttribute: () => '/reel/ABCDE/', contains: () => true};
  const img = {
    tagName: 'IMG', src: url('base'), currentSrc: '', naturalWidth: 720,
    naturalHeight: 1280, isConnected: true, srcset: '',
    closest: () => link, removeAttribute() {}
  };
  const document = {
    addEventListener(type, cb) { if (type === 'mousedown') handler = cb; },
    querySelectorAll: () => [], elementsFromPoint: () => hits || [img],
    body: {appendChild(el) {exposed.push(el);}},
    createElement() {return {style:{}, naturalWidth:0,naturalHeight:0, listeners:{}, addEventListener(type,fn) {this.listeners[type]=fn;}, remove() {this.removed=true;}};}
  };
  const context = vm.createContext({window, XMLHttpRequest: XHR, document, URL, console,
    Image: Probe, getComputedStyle: () => cssStyle, Date: {now: () => now}, setTimeout(fn) {timers.set(++timer, fn); return timer;},
    clearTimeout(id) {timers.delete(id);}
  });
  const marker = '    const controls = Object.freeze({';
  assert.ok(source.includes(marker));
  vm.runInContext(source.replace(marker, '    window.testHooks = {compatible, rememberReel, reelCandidates, candidate, choose, chooseReel, parse, lookup};\n' + marker), context);
  const h = window.testHooks;
  const add = (name, w, height, code = 'ABCDE') => h.rememberReel({code, media_type:2}, [h.candidate(url(name), w, height)]);
  return {h, img, link, probes, add, controls:window.NorvakImageSaver,
    exposed, css() {cssStyle={backgroundSize:'cover',backgroundImage:'url("'+url('base')+'")'}; hits=[{tagName:'DIV',closest:()=>link,getBoundingClientRect:()=>({width:100,height:100,left:0,top:0,right:100,bottom:100})}];}, expire() {for(const fn of timers.values()) fn(); timers.clear();}, advance(ms) {now += ms;}, click() {handler({button:2,clientX:0,clientY:0});}};
}
test('rejects downgrade, crop and unknown dimensions', () => {
  const {h} = boot(), base = {width:720,height:1280};
  assert.equal(h.compatible(base,{width:640,height:1138}),false);
  assert.equal(h.compatible(base,{width:2160,height:2160}),false);
  assert.equal(h.compatible({width:0,height:0},base),false);
  assert.equal(h.compatible(base,{width:1216,height:2160}),true);
});
test('deduplicates dimensions, prefers fresh URL, expires cache', () => {
  const b = boot();
  b.add('old',720,1280); b.add('new',720,1280);
  assert.equal(b.h.reelCandidates(b.link).length,1);
  assert.equal(b.h.reelCandidates(b.link)[0].url,url('new'));
  b.advance(15*60*1000);
  assert.equal(b.h.reelCandidates(b.link).length,0);
});
test('cache size bounded and clear removes entries', () => {
  const b = boot();
  for(let i=0;i<3001;i++) b.add('x',720,1280,'code'+i);
  assert.equal(b.controls.stats().reelCacheKeys,3000);
  b.controls.clear();
  assert.equal(b.controls.stats().reelCacheKeys,0);
});
test('normal image selection retains srcset support', () => {
  const b = boot();
  b.img.srcset = url('large')+' 1440w';
  assert.equal(b.h.choose(b.img).url,url('large'));
});
test('IMG upgrade waits for verified probe', () => {
  const b = boot(); b.add('large',1440,2560); b.click();
  assert.equal(b.img.src,url('base'));
  assert.equal(b.probes.length,1);
  Object.assign(b.probes[0],{naturalWidth:1440,naturalHeight:2560});
  b.probes[0].onload();
  assert.equal(b.img.src,url('large'));
});
test('IMG probe error and actual downgrade retain original', () => {
  const b = boot(); b.add('large',1440,2560); b.click();
  b.probes[0].onerror();
  assert.equal(b.img.src,url('base'));
  b.click();
  Object.assign(b.probes[1],{naturalWidth:640,naturalHeight:1138});
  b.probes[1].onload();
  assert.equal(b.img.src,url('base'));
});
test('stale IMG probe cannot replace changed source', () => {
  const b = boot(); b.add('large',1440,2560); b.click();
  b.img.src=url('other');
  Object.assign(b.probes[0],{naturalWidth:1440,naturalHeight:2560});
  b.probes[0].onload();
  assert.equal(b.img.src,url('other'));
});
test('JSON parse handles invalid input and rejects foreign CDN', () => {
  const b = boot();
  assert.doesNotThrow(()=>b.h.parse('{'));
  assert.equal(b.h.candidate('https://cdninstagram.com.example.org/x.jpg',720,1280),null);
  b.h.parse(JSON.stringify({code:'ABCDE',media_type:2,image_versions2:{candidates:[{url:url('valid'),width:720,height:1280}]}}));
  assert.equal(b.h.reelCandidates(b.link)[0].url,url('valid'));
});

test('CSS upgrade waits for base dimensions even if probe loads first', () => {
  const b=boot(); b.css(); b.add('large',1440,2560); b.click();
  const img=b.exposed[0], probe=b.probes[0];
  Object.assign(probe,{naturalWidth:1440,naturalHeight:2560}); probe.onload();
  assert.equal(img.src,url('base'));
  Object.assign(img,{naturalWidth:720,naturalHeight:1280}); img.listeners.load();
  assert.equal(img.src,url('large'));
});
test('CSS probe failure and expired overlay retain original', () => {
  const b=boot(); b.css(); b.add('large',1440,2560); b.click();
  const img=b.exposed[0]; b.probes[0].onerror();
  assert.equal(img.src,url('base'));
  b.click(); const second=b.exposed[1];
  Object.assign(second,{naturalWidth:720,naturalHeight:1280});
  b.expire();
  Object.assign(b.probes[1],{naturalWidth:1440,naturalHeight:2560}); b.probes[1].onload();
  assert.equal(second.src,url('base')); assert.equal(second.removed,true);
});
