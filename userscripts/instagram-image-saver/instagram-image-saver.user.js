// ==UserScript==
// @name         NORVAK Instagram Media Manager (DEV)
// @namespace    https://github.com/norvak-sys
// @version      3.0.0-beta.3
// @description  Restore image right-click access and select the highest available Instagram image resolution.
// @match        https://www.instagram.com/*
// @run-at       document-start
// @grant        none
// @noframes
// @license      MIT
// @updateURL    none
// @downloadURL  none
// ==/UserScript==
(function () {
    'use strict';
    const VERSION = '3.0.0-beta.3';
    const SLOT = Symbol.for('norvak.instagram.image-saver');
    if (window[SLOT]) return;
    const MAX_KEYS = 3000, TTL = 15 * 60 * 1000, MAX_JSON = 8 * 1024 * 1024;
    const reelCache = new Map();
    const cache = new Map(), scanned = new WeakSet(), overlays = new Map();
    let debug = false, enabled = true, restoreTimer, reelImage;
    const log = (...args) => { if (debug) console.debug('[NORVAK Image Saver]', ...args); };
    function cdn(raw) {
        try {
            const u = new URL(raw);
            if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
            if (!['cdninstagram.com', 'fbcdn.net'].some(h => u.hostname === h || u.hostname.endsWith('.' + h))) return null;
            return u;
        } catch { return null; }
    }
    function key(raw) {
        const u = cdn(raw);
        if (!u) return null;
        const name = u.pathname.split('/').pop();
        return name && /\.(jpe?g|webp|png|heic|avif)$/i.test(name) ? name.replace(/\.[^.]+$/, '') : null;
    }
    function candidate(raw, w, h) {
        const u = cdn(raw);
        if (!u) return null;
        w = Number(w); h = Number(h);
        return { url: u.href, width: Number.isFinite(w) && w > 0 ? w : 0, height: Number.isFinite(h) && h > 0 ? h : 0 };
    }
    function rank(items, ratio = 0) {
        const score = c => c.width * (c.height || (ratio > 0 ? c.width / ratio : c.width));
        return items.filter(Boolean).reduce((a, b) => !a || score(b) > score(a) ? b : a, null);
    }
    function remember(items) {
        items = items.filter(Boolean);
        const best = rank(items);
        if (!best) return;
        const now = Date.now();
        for (const k of new Set(items.map(c => key(c.url)).filter(Boolean))) {
            const old = cache.get(k);
            const selected = old && now - old.time < TTL ? rank([best, old.best]) : best;
            cache.delete(k); cache.set(k, { best: selected, time: now });
        }
        while (cache.size > MAX_KEYS) cache.delete(cache.keys().next().value);
    }
    function lookup(raw) {
        const k = key(raw), entry = cache.get(k);
        if (!entry) return null;
        cache.delete(k);
        if (Date.now() - entry.time >= TTL) return null;
        cache.set(k, entry);
        return entry.best;
    }
    function reelCode(link) {
        return link?.getAttribute('href')?.match(/\/reel\/([A-Za-z0-9_-]+)(?:\/|$|\?)/)?.[1] || null;
    }
    function rememberReel(o, items) {
        const code = o.shortcode ?? o.code;
        if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{5,32}$/.test(code)) return;
        if (!(o.media_type === 2 || o.__typename === 'GraphVideo' || o.is_video === true || o.product_type === 'clips')) return;
        const valid = items.filter(c => c && c.width > 0 && c.height > 0);
        if (!valid.length) return;
        const old = reelCache.get(code), now = Date.now();
        const all = [...valid, ...(old && now - old.time < TTL ? old.items : [])];
        const unique = [...new Map([...all].reverse().map(c => [`${c.width}x${c.height}`, c])).values()]
            .sort((a,b) => b.width*b.height - a.width*a.height).slice(0, 12);
        reelCache.delete(code);
        reelCache.set(code, {time: now, items: unique});
        while (reelCache.size > MAX_KEYS) reelCache.delete(reelCache.keys().next().value);
    }
    function reelCandidates(link) {
        const code = reelCode(link), entry = reelCache.get(code);
        if (!entry || Date.now() - entry.time >= TTL) {
            if (entry) reelCache.delete(code);
            log('Reel identity cache miss');
            return [];
        }
        log('Reel identity candidates', entry.items.map(c => [c.width,c.height]));
        return entry.items;
    }
    function scanJson(root) {
        const stack = [[root, 0]];
        let count = 0;
        while (stack.length && count++ < 100000) {
            const [o, depth] = stack.pop();
            if (!o || typeof o !== 'object' || depth > 30) continue;
            const items = [];
            if (Array.isArray(o.image_versions2?.candidates)) {
                for (const c of o.image_versions2.candidates) if (c) items.push(candidate(c.url, c.width, c.height));
            }
            if (Array.isArray(o.display_resources)) {
                for (const c of o.display_resources) if (c) items.push(candidate(c.src, c.config_width, c.config_height));
            }
            if (typeof o.display_url === 'string') items.push(candidate(o.display_url, o.dimensions?.width, o.dimensions?.height));
            remember(items);
            rememberReel(o, items);
            for (const v of Object.values(o)) if (v && typeof v === 'object') stack.push([v, depth + 1]);
        }
    }
    function parse(raw, source = 'unknown') {
        if (typeof raw !== 'string' || raw.length > MAX_JSON) return;
        if (!raw.trim()) return;
        let parsed;
        try { parsed = JSON.parse(raw.replace(/^for\s*\(\s*;\s*;\s*\)\s*;\s*/, '')); }
        catch (e) { log('JSON parsing failed', {source, error:e.name, characters:raw.length}); return; }
        scanJson(parsed);
    }
    function relevant(raw) {
        try { const u = new URL(raw, location.href); return u.protocol === 'https:' && (u.hostname === 'instagram.com' || u.hostname.endsWith('.instagram.com')); }
        catch { return false; }
    }
    const originalFetch = window.fetch;
    window.fetch = function (...args) {
        const promise = Reflect.apply(originalFetch, this, args);
        promise.then(res => {
            if (!enabled || !relevant(res.url) || !/json/i.test(res.headers.get('content-type') || '')) return;
            const length = Number(res.headers.get('content-length'));
            if (length > MAX_JSON) return;
            const reader = res.clone().body?.getReader();
            if (!reader) return;
            (async () => {
                let size = 0, raw = ''; const decoder = new TextDecoder();
                try {
                    while (true) {
                        const {done, value} = await reader.read();
                        if (done) break;
                        size += value.byteLength;
                        if (size > MAX_JSON) { void reader.cancel().catch(() => {}); return; }
                        raw += decoder.decode(value, {stream:true});
                    }
                    parse(raw + decoder.decode(), 'fetch');
                } finally { reader.releaseLock(); }
            })().catch(e => log('Fetch inspection failed', e.name));
        }).catch(e => log('Fetch observation failed', e.name));
        return promise;
    };
    const originalSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (...args) {
        const inspect = () => {
            if (!enabled || !relevant(this.responseURL)) return;
            try {
                if (this.responseType === 'json') scanJson(this.response);
                else if (!this.responseType || this.responseType === 'text') parse(this.responseText, 'xhr');
            } catch (e) { log('XHR inspection failed', e.name); }
        };
        this.addEventListener('loadend', inspect, {once:true});
        try { return Reflect.apply(originalSend, this, args); }
        catch (e) { this.removeEventListener('loadend', inspect); throw e; }
    };
    function scanEmbedded() {
        for (const script of document.querySelectorAll('script[type="application/json"]')) {
            if (scanned.has(script)) continue;
            const raw = script.textContent;
            if (!raw) continue;
            scanned.add(script);
            if (/cdninstagram\.com|fbcdn\.net/.test(raw)) parse(raw, 'embedded');
        }
    }
    function compatible(base, next) {
        return Boolean(base && next && base.width > 0 && base.height > 0 &&
            next.width >= base.width && next.height >= base.height &&
            Math.abs((next.width / next.height) / (base.width / base.height) - 1) <= 0.02);
    }
    function chooseReel(img, link) {
        const base = candidate(img.currentSrc || img.src, img.naturalWidth, img.naturalHeight);
        return rank([base, ...reelCandidates(link).filter(c => compatible(base, c))]);
    }
    function choose(img) {
        const ratio = img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 0;
        const current = img.currentSrc || img.src;
        const items = [candidate(current, img.naturalWidth, img.naturalHeight), lookup(current), lookup(img.src)];
        for (const entry of (img.srcset || '').split(',')) {
            const [url, descriptor] = entry.trim().split(/\s+/);
            if (!url) continue;
            let width = 0;
            if (/^\d+w$/.test(descriptor || '')) width = parseInt(descriptor, 10);
            else if (/^\d+(\.\d+)?x$/.test(descriptor || '')) width = img.clientWidth * parseFloat(descriptor);
            items.push(candidate(url, width, ratio ? width / ratio : 0), lookup(url));
        }
        return rank(items, ratio);
    }
    function exposeReelCover(elements, x, y) {
        const link = elements.map(el => el.closest('a[href*="/reel/"]')).find(Boolean);
        if (!link) return;
        for (const el of elements) {
            if (el.tagName !== 'DIV' || !link.contains(el)) continue;
            const style = getComputedStyle(el);
            if (style.backgroundSize !== 'cover') continue;
            const match = /^url\((?:"([^"]+)"|'([^']+)'|([^()]+))\)$/.exec(style.backgroundImage);
            const raw = match && (match[1] || match[2] || match[3]);
            if (!raw || !key(raw)) continue;
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0 ||
                x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom) continue;
            const best = rank([lookup(raw), ...reelCandidates(link)]);
            const img = document.createElement('img');
            img.alt = '';
            img.draggable = false;
            img.addEventListener('load', () => log('Reel image loaded', { source: img.src === raw ? 'css' : 'cache', width: img.naturalWidth, height: img.naturalHeight }));
            img.addEventListener('error', () => log('Reel image load failed'));
            img.src = raw;
            Object.assign(img.style, {
                position: 'fixed', left: x + 'px', top: y + 'px',
                width: '1px', height: '1px', opacity: '0',
                zIndex: '2147483647', pointerEvents: 'auto'
            });
            // Keep the already loaded cover as fallback until a better candidate loads.
            if (best && best.url !== raw) {
                const probe = new Image();
                probe.onload = () => {
                    log('Reel cache probe loaded', probe.naturalWidth, probe.naturalHeight, 'temporary image active:', reelImage === img);
                    const base = {width:img.naturalWidth, height:img.naturalHeight};
                    const next = {width:probe.naturalWidth, height:probe.naturalHeight};
                    const apply = () => {
                        if (reelImage === img && compatible({width:img.naturalWidth,height:img.naturalHeight}, next)) img.src = best.url;
                    };
                    if (base.width > 0 && base.height > 0) apply();
                    else img.addEventListener('load', apply, {once:true});
                };
                probe.onerror = () => log('Reel fallback: cache probe failed');
                probe.src = best.url;
            }
            reelImage = img;
            document.body.appendChild(img);
            log('Reel cover exposed', { source: 'css-background', host: cdn(raw).hostname, cacheWidth: best?.width || 0, cacheHeight: best?.height || 0, fallback: !best ? 'cache miss' : best.url === raw ? 'same URL' : 'cache probe pending' });
            clearTimeout(restoreTimer);
            restoreTimer = setTimeout(restore, 500);
            return true;
        }
        return false;
    }
    function restore() {
        if (reelImage) { reelImage.remove(); reelImage = null; }
        for (const [el, old] of overlays) {
            if (el.style.getPropertyValue('pointer-events') !== 'none') continue;
            if (old.value) el.style.setProperty('pointer-events', old.value, old.priority);
            else el.style.removeProperty('pointer-events');
        }
        overlays.clear();
    }
    document.addEventListener('mousedown', e => {
        if (reelImage) restore();
        if (!enabled || e.button !== 2) return;
        scanEmbedded();
        const elements = document.elementsFromPoint(e.clientX, e.clientY);
        if (exposeReelCover(elements, e.clientX, e.clientY)) return;
        const index = elements.findIndex(el => el.tagName === 'IMG' && cdn(el.currentSrc || el.src));
        if (index < 0) return;
        if (elements.some(el => el.closest('a[href*="/reel/"]'))) log('Reel fallback: no eligible CSS cover; using IMG');
        const img = elements[index];
        const link = img.closest('a[href*="/reel/"]');
        const best = link ? chooseReel(img, link) : choose(img);
        if (!best) return;
        log('Selected resolution', best.width, best.height, 'cache keys:', cache.size);
        if ((img.currentSrc || img.src) !== best.url) {
            if (link) {
                const original = img.currentSrc || img.src;
                const originalCode = reelCode(link);
                const probe = new Image();
                probe.onload = () => {
                    if (!enabled || !img.isConnected || (img.currentSrc || img.src) !== original ||
                        reelCode(img.closest('a[href*="/reel/"]')) !== originalCode) return;
                    if (!compatible({width:img.naturalWidth,height:img.naturalHeight},
                        {width:probe.naturalWidth,height:probe.naturalHeight})) return;
                    img.removeAttribute('srcset');
                    img.src = best.url;
                };
                probe.onerror = () => log('Reel fallback: IMG probe failed');
                probe.src = best.url;
            } else {
                img.removeAttribute('srcset');
                img.src = best.url;
            }
        }
        for (const el of elements.slice(0, index)) {
            if (el.contains(img) || overlays.has(el)) continue;
            overlays.set(el, {value:el.style.getPropertyValue('pointer-events'), priority:el.style.getPropertyPriority('pointer-events')});
            el.style.setProperty('pointer-events', 'none', 'important');
        }
        clearTimeout(restoreTimer);
        restoreTimer = setTimeout(restore, 500);
    }, true);
    // Discovery is explicit and bounded; no scrolling or network requests.
    const mediaRegistry = new Map();
    const MAX_MEDIA = 3000, MAX_SCAN_NODES = 20000;
    function registerMedia(code, items) {
        if (!code || !/^[A-Za-z0-9_-]{5,32}$/.test(code)) return;
        const old = mediaRegistry.get(code);
        const variants = new Map();
        for (const c of [...(old?.variants || []), ...items]) {
            if (!c || !key(c.url)) continue;
            const previous = variants.get(c.url);
            if (!previous || c.width*c.height >= previous.width*previous.height) variants.set(c.url, c);
        }
        const sorted = [...variants.values()].sort((a,b) => b.width*b.height-a.width*a.height).slice(0,12);
        if (!sorted.length) return;
        mediaRegistry.delete(code);
        mediaRegistry.set(code,{code, type:'reel-cover', lastSeen:Date.now(), variants:sorted});
        while (mediaRegistry.size > MAX_MEDIA) mediaRegistry.delete(mediaRegistry.keys().next().value);
    }
    function scanMedia() {
        if (!/\/reels\/?$/.test(location.pathname) || (registryPath && registryPath!==location.pathname)) return {scanned:0,registered:mediaRegistry.size,truncated:false};
        registryPath=location.pathname;
        if (!enabled) return {scanned:0, registered:mediaRegistry.size, truncated:false};
        scanEmbedded();
        let scannedCount=0, nodes=0, truncated=false;
        for (const link of document.querySelectorAll('a[href*="/reel/"]')) {
            if (nodes >= MAX_SCAN_NODES) {truncated=true; break;}
            nodes++;
            const code=reelCode(link);
            if (!code) continue;
            scannedCount++;
            const items=[...reelCandidates(link)];
            for (const el of link.querySelectorAll('img, div')) {
                if (nodes >= MAX_SCAN_NODES) {truncated=true; break;}
                nodes++;
                if (el.tagName==='IMG') {
                    items.push(candidate(el.currentSrc || el.src,el.naturalWidth,el.naturalHeight));
                } else {
                    const style=getComputedStyle(el);
                    if (style.backgroundSize!=='cover') continue;
                    const match=/^url\((?:"([^"]+)"|'([^']+)'|([^()]+))\)$/.exec(style.backgroundImage);
                    const raw=match && (match[1] || match[2] || match[3]);
                    if (!raw || !key(raw)) continue;
                    const rect=el.getBoundingClientRect();
                    if (rect.width<=0 || rect.height<=0) continue;
                    items.push(candidate(raw,0,0));
                }
            }
            registerMedia(code,items);
            if (truncated) break;
        }
        return {scanned:scannedCount,registered:mediaRegistry.size,truncated};
    }
    function listMedia() {
        return [...mediaRegistry.values()].map(entry=>({
            ...entry, variants:entry.variants.map(c=>({...c})),
            best:entry.variants[0] ? {...entry.variants[0]} : null
        })).sort((a,b)=>b.best.width*b.best.height-a.best.width*a.best.height || a.code.localeCompare(b.code));
    }
    const scanner={state:'idle',reason:null,steps:0,started:0,elapsed:0};
    let scanTimer,observer,generation=0,scanPath='',registryPath='';
    function scannerStatus(){
        return {...scanner,registered:mediaRegistry.size,elapsed:scanner.elapsed+(scanner.state==='running'?Date.now()-scanner.started:0)};
    }
    function finishScanner(reason,state='stopped'){
        generation++;clearTimeout(scanTimer);scanTimer=null;observer?.disconnect();observer=null;
        if(scanner.state==='running')scanner.elapsed+=Date.now()-scanner.started;
        scanner.state=state;scanner.reason=reason;return scannerStatus();
    }
    function tickScanner(token){
        if(token!==generation||scanner.state!=='running')return;
        scanTimer=null;
        try{
            if(!enabled)return finishScanner('disabled');
            if(location.pathname!==scanPath)return finishScanner('navigation');
            const result=scanMedia();scanner.steps++;
            if(result.truncated)return finishScanner('dom-limit');
            if(mediaRegistry.size>=MAX_MEDIA)return finishScanner('registry-limit');
        }catch(e){finishScanner('scan-error');}
    }
    function activateScanner(){
        scanner.state='running';scanner.reason=null;scanner.started=Date.now();
        const token=++generation;
        observer=new MutationObserver(records=>{
            if(token!==generation||scanner.state!=='running')return;
            if(location.pathname!==scanPath){finishScanner('navigation');return;}
            if(!records.some(r=>r.type==='childList'||r.type==='attributes'))return;
            if(scanTimer==null)scanTimer=setTimeout(()=>tickScanner(token),250);
        });
        observer.observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['src','srcset','href','style']});
        tickScanner(token);return scannerStatus();
    }
    function startScanner(){
        if(['running','paused'].includes(scanner.state))return scannerStatus();
        if(!enabled||!document.documentElement||!/\/reels\/?$/.test(location.pathname))return {...scannerStatus(),reason:'open-reel-overview'};
        if(registryPath&&registryPath!==location.pathname)return {...scannerStatus(),reason:'clear-registry-before-changing-profile'};
        registryPath=scanPath=location.pathname;
        return activateScanner();
    }
    function pauseScanner(){return scanner.state==='running'?finishScanner('user-pause','paused'):scannerStatus();}
    function resumeScanner(){
        if(scanner.state!=='paused')return scannerStatus();
        if(!enabled||location.pathname!==scanPath)return finishScanner('navigation-or-disabled');
        return activateScanner();
    }
    function stopScanner(){return ['running','paused'].includes(scanner.state)?finishScanner('user-stop'):scannerStatus();}
    const controls = Object.freeze({
        debug(value = true) { debug = Boolean(value); return debug; },
        enable(value = true) { enabled = Boolean(value); if (!enabled) { restore(); stopScanner(); } return enabled; },
        clear() { stopScanner(); cache.clear(); reelCache.clear(); mediaRegistry.clear(); registryPath=''; },
        scanMedia, listMedia, startScanner, pauseScanner, resumeScanner, stopScanner, scannerStatus,
        clearMedia() { stopScanner(); mediaRegistry.clear(); registryPath=''; },
        stats() { for (const [k,v] of cache) if (Date.now() - v.time >= TTL) cache.delete(k); for (const [k,v] of reelCache) if (Date.now() - v.time >= TTL) reelCache.delete(k); return {version:VERSION, enabled, debug, cacheKeys:cache.size, reelCacheKeys:reelCache.size, maxKeys:MAX_KEYS}; }
    });
    Object.defineProperty(window, SLOT, {value:controls});
    Object.defineProperty(window, 'NorvakMediaManager', {value:controls, configurable:true});
    Object.defineProperty(window, 'NorvakImageSaver', {value:controls, configurable:true});


    const DOWNLOAD_LIMIT=128*1024*1024, FILE_LIMIT=32*1024*1024;
    const crcTable=Uint32Array.from({length:256},(_,i)=>{for(let j=0;j<8;j++)i=i&1?0xedb88320^(i>>>1):i>>>1;return i>>>0;});
    function crc32(bytes){let c=0xffffffff;for(const b of bytes)c=crcTable[(c^b)&255]^(c>>>8);return (c^0xffffffff)>>>0;}
    function zipStored(files){
        const chunks=[],central=[];let offset=0,centralSize=0;
        for(const f of files){
            const name=new TextEncoder().encode(f.name),size=f.bytes.length,crc=crc32(f.bytes);
            const local=new Uint8Array(30+name.length),l=new DataView(local.buffer);
            l.setUint32(0,0x04034b50,true);l.setUint16(4,20,true);l.setUint16(6,0x800,true);l.setUint16(12,33,true);l.setUint32(14,crc,true);l.setUint32(18,size,true);l.setUint32(22,size,true);l.setUint16(26,name.length,true);local.set(name,30);
            const entry=new Uint8Array(46+name.length),e=new DataView(entry.buffer);
            e.setUint32(0,0x02014b50,true);e.setUint16(4,20,true);e.setUint16(6,20,true);e.setUint16(8,0x800,true);e.setUint16(14,33,true);e.setUint32(16,crc,true);e.setUint32(20,size,true);e.setUint32(24,size,true);e.setUint16(28,name.length,true);e.setUint32(42,offset,true);entry.set(name,46);
            chunks.push(local,f.bytes);central.push(entry);offset+=local.length+size;centralSize+=entry.length;
        }
        const end=new Uint8Array(22),v=new DataView(end.buffer);v.setUint32(0,0x06054b50,true);v.setUint16(8,files.length,true);v.setUint16(10,files.length,true);v.setUint32(12,centralSize,true);v.setUint32(16,offset,true);
        return new Blob([...chunks,...central,end],{type:'application/zip'});
    }
    function saveBlob(blob,name){
        const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
    }
    async function fetchMedia(m,signal){
        if(!cdn(m.best.url))throw Error('invalid-cdn');
        const response=await Reflect.apply(originalFetch,window,[m.best.url,{signal,credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'}]);
        if(!response.ok)throw Error('HTTP '+response.status);
        const type=(response.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
        const ext=({'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/avif':'avif'})[type];
        if(!ext)throw Error('unsupported-image-type');
        if(Number(response.headers.get('content-length'))>FILE_LIMIT)throw Error('file-limit');
        const reader=response.body.getReader(),parts=[];let size=0;
        try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>FILE_LIMIT)throw Error('file-limit');parts.push(value);}}finally{await reader.cancel().catch(()=>{});}
        const blob=new Blob(parts,{type}),bitmap=await createImageBitmap(blob);
        const width=bitmap.width,height=bitmap.height;bitmap.close();
        if(width<m.best.width||height<m.best.height)throw Error('resolution-mismatch');
        if(signal.aborted)throw Error('cancelled');
        return {name:m.code+'_'+width+'x'+height+'.'+ext,bytes:new Uint8Array(await blob.arrayBuffer()),width,height,code:m.code,type};
    }
    async function downloadMedia(items,mode,signal,progress){
        const files=[],errors=[];let total=0,done=0;
        for(const m of items){
            if(signal.aborted)break;
            try{
                const f=await fetchMedia(m,signal);
                if(signal.aborted)break;
                if(mode==='zip'){if(total+f.bytes.length>DOWNLOAD_LIMIT)throw Error('archive-limit');total+=f.bytes.length;files.push(f);}
                else saveBlob(new Blob([f.bytes],{type:f.type}),f.name);
            }catch(e){if(signal.aborted)break;errors.push({code:m.code,error:String(e.message||e)});if(/^HTTP (401|403|429)$/.test(e.message)||e.message==='archive-limit'){done++;progress(done,items.length,errors.length);break;}}
            done++;progress(done,items.length,errors.length);
        }
        if(!signal.aborted&&mode==='zip'&&files.length){
            const manifest={version:VERSION,requested:items.length,files:files.map(({code,name,width,height})=>({code,name,width,height})),errors};
            files.push({name:'manifest.json',bytes:new TextEncoder().encode(JSON.stringify(manifest,null,2))});
            saveBlob(zipStored(files),'NORVAK-media-'+Date.now()+'.zip');
        }
        return {done,errors,cancelled:signal.aborted};
    }

    let uiClose=null;
    const uiState={selected:new Set(),page:0,previews:false,quality:'0',shape:'all',order:'desc'};
    function mountManager() {
        if (!document.body || document.getElementById('norvak-media-manager')) return;
        const host=document.createElement('div');
        host.id='norvak-media-manager';
        const shadow=host.attachShadow({mode:'open'});
        const style=document.createElement('style');
        style.textContent=':host{all:initial;position:fixed;right:18px;bottom:18px;z-index:2147483646;color:#eaf5ff;font:14px system-ui} *{box-sizing:border-box} button,select{font:inherit;color:#eaf5ff;background:#111827;border:1px solid #334155;border-radius:6px;padding:8px;cursor:pointer} button:disabled{opacity:.45;cursor:default} button.primary{background:#00d9ff;color:#050b14;font-weight:700} button:focus-visible,select:focus-visible,input:focus-visible{outline:2px solid #00d9ff} section{width:min(820px,calc(100vw - 36px));max-height:85vh;overflow:auto;background:#050b14;border:1px solid #334155;border-radius:12px;padding:16px;box-shadow:0 12px 40px #0009} header,.bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px} header strong{color:#00d9ff;letter-spacing:2px} .spacer{flex:1} .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:10px} article{background:#111827;border:1px solid #334155;border-radius:8px;padding:8px;min-width:0} article img{width:100%;height:160px;object-fit:contain;background:#050b14;border-radius:4px} article label{display:flex;gap:5px;align-items:center;margin-top:6px} small{color:#94a3b8} [hidden]{display:none!important}';
        shadow.appendChild(style);
        const make=(tag,text,parent)=>{const el=document.createElement(tag);if(text)el.textContent=text;if(parent)parent.appendChild(el);return el;};
        const panel=make('section','',shadow);panel.setAttribute('aria-label','NORVAK Instagram Media Manager');
        const header=make('header','',panel);make('strong','NORVAK',header);make('span','Instagram Media Manager',header);make('small',VERSION,header);make('span','',header).className='spacer';
        const close=make('button','Close',header);
        const bar=make('div','',panel);bar.className='bar';
        const button=(label,fn)=>{const b=make('button',label,bar);b.addEventListener('click',fn);return b;};
        const selected=uiState.selected;let page=uiState.page,refreshTimer,signature='',previews=uiState.previews;
        const start=button('Start discovery',()=>{const result=startScanner();render(true);if(result.state!=='running'&&result.reason)status.textContent=result.reason;});start.className='primary';
        const pause=button('Pause',()=>{pauseScanner();render(true);});
        const resume=button('Resume',()=>{resumeScanner();render(true);});
        const stop=button('Stop',()=>{stopScanner();render(true);});
        button('Scan loaded',()=>{if(!registryPath||registryPath===location.pathname){registryPath=location.pathname;scanMedia();}render(true);});
        button('Clear registry',()=>{stopScanner();mediaRegistry.clear();registryPath='';selected.clear();page=0;render(true);});
        button('Toggle previews',()=>{previews=!previews;render(true);});
        const status=make('p','',panel);status.setAttribute('role','status');
        const filters=make('div','',panel);filters.className='bar';
        function select(label,options){const el=make('select','',filters);el.setAttribute('aria-label',label);for(const [v,t] of options){const o=make('option',t,el);o.value=v;}el.addEventListener('change',()=>{page=0;render(true);});return el;}
        const quality=select('Minimum resolution',[['0','All resolutions'],['1','≥ 1 MP'],['2','≥ 2 MP'],['5','≥ 5 MP'],['10','≥ 10 MP']]);
        const shape=select('Aspect ratio',[['all','All formats'],['portrait','Portrait'],['square','Square'],['landscape','Landscape']]);
        const order=select('Sort order',[['desc','Highest first'],['asc','Lowest first']]);
        quality.value=uiState.quality;shape.value=uiState.shape;order.value=uiState.order;
        const all=make('button','Select filtered',filters),none=make('button','Clear selection',filters);
        const gallery=make('div','',panel);gallery.className='grid';
        const footer=make('div','',panel);footer.className='bar';
        const prev=make('button','Previous',footer),pageLabel=make('span','',footer),next=make('button','Next',footer);
        const selection=make('p','',panel);
        const downloads=make('div','',panel);downloads.className='bar';
        const individual=make('button','Download selected',downloads),zip=make('button','Export ZIP',downloads),cancel=make('button','Cancel download',downloads);
        const downloadStatus=make('p','',panel);downloadStatus.setAttribute('role','status');
        let controller=null;
        cancel.disabled=true;
        async function runDownload(mode){
            if(controller)return;
            const items=listMedia().filter(m=>selected.has(m.code));
            if(!items.length){downloadStatus.textContent='Select media first';return;}
            controller=new AbortController();individual.disabled=zip.disabled=true;cancel.disabled=false;
            try{
                downloadStatus.textContent='Downloading…';
                const result=await downloadMedia(items,mode,controller.signal,(n,total,errors)=>{downloadStatus.textContent=n+' / '+total+' processed · '+errors+' errors';});
                downloadStatus.textContent=(result.cancelled?'Cancelled':'Finished')+' · '+result.done+' processed · '+result.errors.length+' errors'+(result.errors.length?' · '+result.errors.slice(0,3).map(e=>e.code+': '+e.error).join('; '):'');
            }catch(e){downloadStatus.textContent='Export failed: '+String(e.message||e);}
            finally{controller=null;individual.disabled=zip.disabled=false;cancel.disabled=true;}
        }
        individual.addEventListener('click',()=>runDownload('files'));
        zip.addEventListener('click',()=>runDownload('zip'));
        cancel.addEventListener('click',()=>controller?.abort());

        function filtered(){const items=listMedia().filter(m=>{const {width:w,height:h}=m.best;return w*h>=Number(quality.value)*1e6&&(shape.value==='all'||(w>0&&h>0&&(shape.value==='square'?w===h:shape.value==='portrait'?h>w:w>h)));});return order.value==='asc'?items.reverse():items;}
        function render(force=false){
            if(panel.hidden)return;
            const st=scannerStatus(),items=filtered(),pages=Math.max(1,Math.ceil(items.length/24));
            page=Math.min(page,pages-1);
            status.textContent=st.state+' · '+st.registered+' media · '+st.steps+' steps · '+Math.round(st.elapsed/1000)+' s'+(st.reason?' · '+st.reason:'');
            start.disabled=['running','paused'].includes(st.state);pause.disabled=st.state!=='running';resume.disabled=st.state!=='paused';stop.disabled=!['running','paused'].includes(st.state);
            const visible=items.slice(page*24,page*24+24);
            const sig=JSON.stringify(visible.map(m=>[m.code,m.best.url,m.best.width,m.best.height,selected.has(m.code)]));
            if(force||sig!==signature){signature=sig;gallery.replaceChildren();for(const m of visible){
                const card=make('article','',gallery),img=make('img','',card);
                img.loading='lazy';img.referrerPolicy='no-referrer';img.alt='Reel '+m.code;if(previews)img.src=m.best.url;else img.hidden=true;
                const label=make('label','',card),check=make('input','',label);check.type='checkbox';check.checked=selected.has(m.code);
                make('span',m.best.width&&m.best.height?m.best.width+' × '+m.best.height:'Unknown resolution',label);
                check.addEventListener('change',()=>{if(check.checked)selected.add(m.code);else selected.delete(m.code);selection.textContent=selected.size+' selected';});
                make('small',m.code,card);
            }}
            pageLabel.textContent='Page '+(page+1)+' / '+pages+' · '+items.length+' results';
            prev.disabled=page===0;next.disabled=page>=pages-1;
            selection.textContent=selected.size+' selected';
        }
        all.addEventListener('click',()=>{for(const m of filtered())selected.add(m.code);render(true);});
        none.addEventListener('click',()=>{selected.clear();render(true);});
        prev.addEventListener('click',()=>{page--;render(true);});next.addEventListener('click',()=>{page++;render(true);});
        function hide(){if(controller){downloadStatus.textContent='Finish or cancel the download before closing.';return;}Object.assign(uiState,{page,previews,quality:quality.value,shape:shape.value,order:order.value});clearInterval(refreshTimer);host.remove();uiClose=null;}
        close.addEventListener('click',hide);
        uiClose=hide;
        document.body.appendChild(host);render(true);refreshTimer=setInterval(()=>render(),1000);
    }
    window.addEventListener('keydown',e=>{
        if(e.repeat||e.isComposing||e.defaultPrevented||!e.altKey||!e.shiftKey||e.ctrlKey||e.metaKey||e.code!=='KeyM')return;
        if(e.target?.closest?.('input,textarea,select,[contenteditable=true]'))return;
        if(!document.body)return;
        e.preventDefault();if(uiClose)uiClose();else mountManager();
    });

})();
