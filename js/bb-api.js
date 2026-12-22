/* bb-api: the screens' link to the badgerbox backend (api/solve, api/ask).
 *
 * Without a model key the backend answers { source: 'mock' } and the screens
 * keep showing their built-in sample run. If the backend can't be reached at
 * all (for example the pages were opened straight from disk), the same happens.
 */
(function () {
  'use strict';
  var RUN_KEY = 'bb-run';
  var FILES_KEY = 'bb-run-files';
  var ORIG_KEY = 'bb-run-orig';
  var PAYLOAD_KEY = 'bb-run-payload';
  var CTX_KEY = 'bb-run-ctx';
  var HIST_KEY = 'bb-history';
  function loadLocal(key, fallback) { try { var raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; } catch (err) { return fallback; } }
  function saveLocal(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); return true; } catch (err) { return false; } }
  var KEY_KEY = 'bb-key';
  function accessKey() { try { return localStorage.getItem(KEY_KEY) || ''; } catch (err) { return ''; } }
  var status = { live: false, model: '', checked: false, stale: false };
  var NEED_V = 27;

  function post(path, body, signal) {
    return fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-bb-key': accessKey() },
      body: JSON.stringify(body || {}),
      signal: signal || undefined
    }).then(function (r) {
      return r.json().catch(function () { return { source: 'error', error: 'bad reply (' + r.status + ')' }; });
    }).catch(function (err) {
      if (err && err.name === 'AbortError') return { source: 'cancelled' };
      return { source: 'offline', error: String(err && err.message || err) };
    });
  }

  /* What a run costs, from what will be sent. The same sum as costOf in api/_lib/keys.js: keep them the same.
   * About 2 pages make 1 run; reference files and extra context count half. */
  function costOf(body) {
    var pages = 0;
    ((body && body.files) || []).forEach(function (f) {
      var url = String((f && f.url) || ''), share = f && f.ref ? 0.5 : 1;
      if (/^data:image\//.test(url)) pages += share;
      else if (/^data:application\/pdf/.test(url)) pages += share * Math.max(1, Math.round(url.length * 0.75 / 150000));
      else if (/^data:text\//.test(url)) pages += share * Math.max(1, Math.ceil(url.length * 0.75 / 2000));
    });
    pages += Math.min(8, ((body && body.frames) || []).length) * 0.5;
    pages += String((body && body.text) || '').length / 2000;
    pages += String((body && body.context) || '').length / 4000;
    return Math.max(1, Math.ceil(pages / 2));
  }

  function store(key, val) {
    try { sessionStorage.setItem(key, JSON.stringify(val)); } catch (err) {}
  }
  function load(key) {
    try { var raw = sessionStorage.getItem(key); return raw ? JSON.parse(raw) : null; } catch (err) { return null; }
  }

  /* Small key-value store in IndexedDB for things too big for sessionStorage (worksheet page images). */
  function idb() {
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open('badgerbox', 1);
      req.onupgradeneeded = function () { req.result.createObjectStore('kv'); };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }
  function idbSet(key, val) {
    return idb().then(function (db) {
      return new Promise(function (resolve) {
        var tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(val, key);
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = tx.onabort = function () { resolve(false); };
      });
    }).catch(function () { return false; });
  }
  /* Each finished run keeps its own copy of the worksheet pictures, original files and what was sent,
   * so opening it again from past runs gives the same completed worksheet in the same format. */
  var KEEP = 'bb-keep:';
  function snap(id) {
    if (!id) return Promise.resolve();
    return Promise.all([idbGet(FILES_KEY), idbGet(ORIG_KEY), idbGet(PAYLOAD_KEY)]).then(function (v) {
      return idbSet(KEEP + id, { files: v[0] || [], orig: v[1] || [], payload: v[2] || null });
    }).then(function () {
      // drop the copies of runs that are no longer in past runs
      var live = loadLocal(HIST_KEY, []).map(function (x) { return x.id; }), all = loadLocal('bb-keep-ids', []).concat([id]);
      all.filter(function (x) { return live.indexOf(x) === -1 && x !== id; }).forEach(function (x) { idbSet(KEEP + x, null); });
      saveLocal('bb-keep-ids', all.filter(function (x, i) { return (live.indexOf(x) !== -1 || x === id) && all.indexOf(x) === i; }));
    }).catch(function () {});
  }
  /* A copy of a worksheet picture with a ruler grid over it, so the model can read exact positions off it. */
  function gridImage(url) {
    return new Promise(function (resolve) {
      var im = new Image();
      im.onload = function () {
        try {
          var W = Math.min(1500, im.naturalWidth), H = Math.round(W * im.naturalHeight / im.naturalWidth);
          var c = document.createElement('canvas'); c.width = W; c.height = H;
          var g = c.getContext('2d');
          g.drawImage(im, 0, 0, W, H);
          var fs = Math.max(11, Math.round(W * 0.012));
          g.font = 'bold ' + fs + 'px Arial, sans-serif'; g.textBaseline = 'top';
          for (var k = 0; k <= 20; k++) {
            var major = k % 2 === 0, x = Math.round(W * k / 20), y = Math.round(H * k / 20);
            g.strokeStyle = major ? 'rgba(220,0,0,0.55)' : 'rgba(220,0,0,0.22)'; g.lineWidth = major ? 1.5 : 1;
            g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke();
            g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke();
            if (!major) continue;
            var label = (k / 20).toFixed(1), tw = g.measureText(label).width + 4;
            [[Math.min(W - tw, Math.max(0, x - tw / 2)), 0], [Math.min(W - tw, Math.max(0, x - tw / 2)), H - fs - 2], [0, Math.min(H - fs - 2, Math.max(0, y - fs / 2))], [W - tw, Math.min(H - fs - 2, Math.max(0, y - fs / 2))]].forEach(function (pt) {
              g.fillStyle = 'rgba(255,255,255,0.9)'; g.fillRect(pt[0], pt[1], tw, fs + 2);
              g.fillStyle = '#C00000'; g.fillText(label, pt[0] + 2, pt[1] + 1);
            });
          }
          resolve(c.toDataURL('image/jpeg', 0.8));
        } catch (err) { resolve(null); }
      };
      im.onerror = function () { resolve(null); };
      im.src = url;
    });
  }
  /* A second look, only at where the answers go. The blanks on each page are found by code (bb-blanks.js)
   * and labelled; the model gets the labelled pages and says which blank each answer belongs in. For an
   * answer with no blank it reads a spot off the ruler grid. If anything fails the first guess is kept. */
  function placeAnswers(res, imgs) {
    var shown = [];
    (imgs || []).forEach(function (f, gi) { if (f && !f.ref) shown.push({ n: gi + 1, url: f.url }); });
    shown = shown.slice(0, 8);
    var qs = res.questions || [];
    if (!shown.length || !qs.length) return Promise.resolve();
    var B = window.bbBlanks;
    var timeout = new Promise(function (r) { setTimeout(function () { r(null); }, 90000); });
    var found = {};
    var job = Promise.all(shown.map(function (p) {
      return (B ? B.detect(p.url) : Promise.resolve([])).then(function (blanks) {
        found[p.n] = blanks || [];
        return (B ? B.tagged(p.url, blanks) : gridImage(p.url)).then(function (u) { return u ? { n: p.n, type: 'image/jpeg', url: u, blanks: (blanks || []).length } : null; });
      });
    })).then(function (pages) {
      pages = pages.filter(Boolean);
      if (!pages.length) return null;
      return post('api/place', { pages: pages, items: qs.map(function (q, i) { return { i: i, number: q.number, text: q.text, answer: q.ans, page: q.place && q.place.page }; }) });
    }).then(function (out) {
      if (!out || out.source !== 'model' || !Array.isArray(out.places)) return;
      var n = 0, used = {};
      out.places.forEach(function (p) {
        if (!qs[p.i]) return;
        var blank = p.tag ? (found[p.page] || []).filter(function (b) { return b.tag === p.tag; })[0] : null;
        if (blank && !used[p.page + ':' + p.tag]) {
          used[p.page + ':' + p.tag] = 1;
          qs[p.i].place = { page: p.page, x: blank.x, y: blank.y, w: blank.w, h: blank.h, box: !!blank.box, blank: p.tag };
          n++;
        } else if (isFinite(p.x) && isFinite(p.y) && p.x != null && p.y != null) {
          qs[p.i].place = { page: p.page, x: p.x, y: p.y, w: p.w || 0.4 };
          n++;
        }
      });
      res.placed = n;
      res.blanks = found;
    }).catch(function () {});
    return Promise.race([job, timeout]);
  }
  function idbGet(key) {
    return idb().then(function (db) {
      return new Promise(function (resolve) {
        var req = db.transaction('kv', 'readonly').objectStore('kv').get(key);
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { resolve(undefined); };
      });
    }).catch(function () { return undefined; });
  }

  /* Turn each page of a PDF into a JPEG, so answers can be written back onto the pages. */
  var MAX_PDF_PAGES = 10;
  var pdfLib = null;
  function loadPdfLib() {
    if (!pdfLib) {
      pdfLib = import(new URL('vendor/pdfjs/pdf.min.mjs', document.baseURI).href).then(function (lib) {
        lib.GlobalWorkerOptions.workerSrc = new URL('vendor/pdfjs/pdf.worker.min.mjs', document.baseURI).href;
        return lib;
      });
    }
    return pdfLib;
  }
  function pdfPages(dataUrl) {
    return fetch(dataUrl).then(function (r) { return r.arrayBuffer(); }).then(function (buf) {
      return loadPdfLib().then(function (lib) { return lib.getDocument({ data: buf }).promise; });
    }).then(function (doc) {
      if (doc.numPages > MAX_PDF_PAGES) return null;
      var out = [], chain = Promise.resolve();
      for (var n = 1; n <= doc.numPages; n++) {
        (function (n) {
          chain = chain.then(function () { return doc.getPage(n); }).then(function (page) {
            var base = page.getViewport({ scale: 1 });
            var vp = page.getViewport({ scale: Math.min(1500 / base.width, 1900 / base.height) });
            var c = document.createElement('canvas');
            c.width = Math.round(vp.width); c.height = Math.round(vp.height);
            var g = c.getContext('2d');
            g.fillStyle = '#FFFFFF'; g.fillRect(0, 0, c.width, c.height);
            return page.render({ canvasContext: g, viewport: vp }).promise.then(function () {
              out.push({ type: 'image/jpeg', url: c.toDataURL('image/jpeg', 0.85) });
            });
          });
        })(n);
      }
      return chain.then(function () { return out; });
    }).catch(function () { return null; });
  }

  /* Shrink big screenshots to a JPEG no wider/taller than 1800px so uploads stay small. */
  function readFile(file) {
    return new Promise(function (resolve) {
      var fr = new FileReader();
      fr.onerror = function () { resolve(null); };
      fr.onload = function () {
        var url = String(fr.result || '');
        var type = file.type || '';
        var office = window.bbOffice ? window.bbOffice.kindOf(file.name, type) : '';
        if (office) {
          window.bbOffice.read(url, office)
            .then(function (info) { resolve({ type: office, url: url, name: file.name || ('assignment.' + office), text: window.bbOffice.tagged(info, file.name || 'assignment'), images: info.images || [] }); })
            .catch(function () { resolve(null); });
          return;
        }
        if (type === 'application/pdf' || /\.pdf$/i.test(file.name || '')) {
          pdfPages(url).then(function (pages) { resolve({ type: 'application/pdf', url: url, pages: (pages && pages.length) ? pages : null }); });
          return;
        }
        if (!/^image\/(png|jpeg|webp)$/.test(type)) { resolve(url ? { type: type || 'application/octet-stream', url: url } : null); return; }
        var img = new Image();
        img.onerror = function () { resolve({ type: type, url: url }); };
        img.onload = function () {
          var max = 1800;
          var scale = Math.min(1, max / Math.max(img.width, img.height));
          if (scale === 1 && url.length < 3000000) { resolve({ type: type, url: url }); return; }
          var c = document.createElement('canvas');
          c.width = Math.round(img.width * scale);
          c.height = Math.round(img.height * scale);
          var g = c.getContext('2d');
          g.fillStyle = '#FFFFFF';
          g.fillRect(0, 0, c.width, c.height);
          g.drawImage(img, 0, 0, c.width, c.height);
          resolve({ type: 'image/jpeg', url: c.toDataURL('image/jpeg', 0.88) });
        };
        img.src = url;
      };
      fr.readAsDataURL(file);
    });
  }

  function isImg(f) { return !!f && /^image\//.test(f.type || ''); }

  /* Turn a list of read files into what gets sent to the backend.
   * items: [{ name, data (from readFile), ref (reference only), no (file number) }]
   * startImg: how many images come before these in the same request. */
  function flatten(items, startImg) {
    var files = [], text = [], keep = [], info = [], imgs = startImg || 0;
    (items || []).forEach(function (it) {
      var d = it.data;
      if (!d) return;
      var role = it.ref ? 'reference' : 'assignment';
      if (d.type === 'docx' || d.type === 'pptx') {
        // pictures inside the file (a worksheet pasted in as an image) go along as images the model can look at
        var pics = d.images || [], from = imgs + 1, pgs = (d.pages && d.pages.length) ? d.pages : null;
        if (pgs) {
          // real pictures of every slide/page (from the browser extension): shown as the worksheet, and the model reads them
          pgs.forEach(function (pg) { files.push({ type: pg.type, url: pg.url, file: it.no, name: it.name, ref: !!it.ref }); imgs++; });
          text.push('File ' + it.no + (it.ref ? ' (reference only)' : '') + '. ' + d.text + '\nPictures of this file are attached too: image' + (pgs.length === 1 ? ' ' + from + ' is' : 's ' + from + ' to ' + imgs + ' are') +
            (d.type === 'pptx' ? ' its slides in order (image ' + from + ' = slide 1)' : ' its pages in order') + '. Read them, the questions may only be visible there. For every question give BOTH "anchor" and "place" (place.page = the image number, at the blank spot where the answer belongs).');
          if (!it.ref) keep.push({ kind: d.type, name: it.name, url: d.url, file: it.no });
          info.push({ n: it.no, name: it.name, role: role, origin: d.type, pages: [from, imgs] });
          return;
        }
        pics.forEach(function (pc) { files.push({ type: pc.type, url: pc.url, file: it.no, name: it.name, ref: true }); imgs++; });
        var picNote = pics.length ? '\nThis file also has ' + pics.length + ' picture' + (pics.length === 1 ? '' : 's') + ' in it, attached as image' + (pics.length === 1 ? ' ' + from : 's ' + from + ' to ' + imgs) +
          (d.type === 'pptx' ? ' (from slide' + (pics.length === 1 ? ' ' : 's ') + pics.map(function (pc) { return pc.at; }).join(', ') + ')' : '') +
          '. Read them: the questions may be in the pictures. Still give "anchor" for where each answer goes; do not give "place" for these images.' : '';
        text.push('File ' + it.no + (it.ref ? ' (reference only)' : '') + '. ' + d.text + picNote);
        if (!it.ref) keep.push({ kind: d.type, name: it.name, url: d.url, file: it.no });
        info.push({ n: it.no, name: it.name, role: role, origin: d.type });
        return;
      }
      var list = (d.pages && d.pages.length) ? d.pages : [{ type: d.type, url: d.url }];
      var first = imgs + 1;
      list.forEach(function (pg) { files.push({ type: pg.type, url: pg.url, file: it.no, name: it.name, ref: !!it.ref }); if (isImg(pg)) imgs++; });
      info.push({ n: it.no, name: it.name, role: role, origin: (d.pages && d.pages.length) || d.type === 'application/pdf' ? 'pdf' : (isImg(d) ? 'image' : 'text'), pages: imgs >= first ? [first, imgs] : null });
    });
    return { files: files, text: text.join('\n\n'), keep: keep, fileInfo: info };
  }
  function maxNo(list) { var m = 0; (list || []).forEach(function (f) { if (Number(f.n) > m) m = Number(f.n); }); return m; }
  function withFile(qs, fallback, allowed) {
    return (qs || []).map(function (q) { var n = Number(q.file) || 0; q.file = (allowed ? allowed.indexOf(n) !== -1 : n > 0) ? n : fallback; return q; });
  }

  window.bbApi = {
    flatten: flatten,
    costOf: costOf,
    /* small key-value store in IndexedDB for big things (the inbox keeps each assignment's files here) */
    kvGet: idbGet,
    kvSet: idbSet,
    status: status,
    isLive: function () { return status.live; },
    serverStale: function () { return !!status.stale; },
    voiceTabs: function () { return status.voiceTabs || null; },
    readFile: readFile,
    /* Ask the backend whether an access key is valid. Offline (no backend), only the test key works. */
    checkKey: function (key) {
      return post('api/key', { key: key }).then(function (res) {
        if (res && res.source === 'offline') res = { ok: key === '8008', offline: true };
        if (res && res.ok) { try { localStorage.setItem(KEY_KEY, key); } catch (err) {} }
        return res || { ok: false };
      });
    },
    accessKey: accessKey,
    /* hooks (optional): { signal: an AbortSignal to cancel, onStage: called with 'place' when the answers are back
     * and are being placed on the worksheet } */
    solve: function (payload, hooks) {
      hooks = hooks || {};
      var started = Date.now();
      var originals = (payload && payload.keep) || [];
      var body = Object.assign({}, payload); delete body.keep; delete body.meta;
      return post('api/solve', body, hooks.signal).then(function (res) {
        if (res && res.source === 'model' && hooks.onStage) { try { hooks.onStage('place'); } catch (err) {} }
        res = res || { source: 'error', error: 'no reply' };
        res.seconds = Math.max(1, Math.round((Date.now() - started) / 1000));
        res.meta = (payload && payload.meta) || {};
        res.request = { tab: payload && payload.tab, cls: payload && payload.cls, myVoice: !!(payload && payload.myVoice) };
        var keep = Promise.resolve();
        if (res.source === 'model') {
          res.id = 'r' + Date.now();
          res.files = (payload && payload.fileInfo) || [];
          res.questions = withFile(res.questions, 1);
          store(RUN_KEY, res);
          // keep the worksheet images for this tab only, so answers can be put back on them
          var imgs = ((payload && payload.files) || []).filter(function (f) { return f && /^image\//.test(f.type || ''); });
          keep = placeAnswers(res, imgs).then(function () { window.bbApi.saveRun(res); return idbSet(FILES_KEY, imgs); }).then(function () { return idbSet(ORIG_KEY, originals); }).then(function () { return idbSet(PAYLOAD_KEY, payload); }).then(function () { return idbSet(CTX_KEY, []); })
            .then(function () { return snap(res.id); });
          var qs = res.questions || [];
          var hist = loadLocal(HIST_KEY, []);
          hist.unshift({ id: res.id, at: new Date().toISOString(), tab: (res.meta || {}).tab || '', title: res.title || res.subject || 'assignment',
            n: qs.length, flags: qs.filter(function (q) { return !q.sure; }).length, run: res });
          hist = hist.slice(0, 12);
          while (hist.length && !saveLocal(HIST_KEY, hist)) hist.pop();
        } else { try { sessionStorage.removeItem(RUN_KEY); } catch (err) {} }
        return keep.then(function () { return res; });
      });
    },
    solveOne: function (payload) { return post('api/solve', payload); },
    /* The assignment as it was first sent (files and text), for follow-ups that need to see it again. */
    loadPayload: function () { return idbGet(PAYLOAD_KEY).then(function (p) { return p || null; }, function () { return null; }); },
    /* Work one question again, with the whole assignment attached as context.
     * one: { number, text, answer, note (what the student typed), chat } ; ctxItems: files added in the chat. */
    solveAgain: function (one, ctxItems) {
      return idbGet(PAYLOAD_KEY).then(function (p0) { return p0 || {}; }, function () { return {}; }).then(function (p0) {
        var base = (p0.files || []).slice(0, 12).map(function (f) { return { type: f.type, url: f.url, file: f.file, name: f.name, ref: true }; });
        var cx = flatten((ctxItems || []).map(function (c, i) { return { name: c.name, data: c.data, ref: true, no: maxNo(p0.fileInfo) + i + 1 }; }), base.filter(isImg).length);
        var run = load(RUN_KEY) || {}, req = run.request || {};
        return post('api/solve', {
          tab: p0.tab || req.tab, cls: p0.cls || req.cls, answers: p0.answers, outputs: p0.outputs, options: p0.options, voice: p0.voice, myVoice: req.myVoice != null ? !!req.myVoice : !!p0.myVoice,
          files: base.concat(cx.files).slice(0, 18),
          text: [p0.text || '', cx.text || ''].filter(Boolean).join('\n\n'),
          fileInfo: (p0.fileInfo || []).map(function (f) { return { n: f.n, name: f.name, role: 'reference', origin: f.origin, pages: f.pages }; }).concat(cx.fileInfo),
          one: one
        });
      });
    },

    /* Files added in the walkthrough chat as context (a Promise). */
    loadCtx: function () { return idbGet(CTX_KEY).then(function (v) { return Array.isArray(v) ? v : []; }); },
    saveCtx: function (list) { return idbSet(CTX_KEY, list || []); },

    /* Do another assignment and add it to the current run. The files already in the run, and any
     * chat context files, are sent along as reference so they inform the new answers. */
    solveMore: function (newItems, ctxItems) {
      return Promise.all([idbGet(FILES_KEY), idbGet(ORIG_KEY), idbGet(PAYLOAD_KEY)]).then(function (v) {
        var imgs0 = v[0] || [], orig0 = v[1] || [], p0 = v[2] || {};
        var run = load(RUN_KEY);
        if (!run) return { source: 'error', error: 'there is no run to add to' };
        if (!run.files || !run.files.length) run.files = [{ n: 1, name: 'typed assignment', role: 'assignment', origin: 'text' }];
        var next = maxNo(run.files) + 1, sent0 = p0.files || [], start = sent0.filter(isImg).length;
        var fresh = flatten((newItems || []).map(function (it, i) { return { name: it.name, data: it.data, ref: false, no: next + i }; }), start);
        var ctx = flatten((ctxItems || []).map(function (it, i) { return { name: it.name, data: it.data, ref: true, no: next + newItems.length + i }; }), start + fresh.files.filter(isImg).length);
        var body = {
          tab: p0.tab, cls: p0.cls, answers: {}, more: true,
          text: [p0.text ? 'Already done, for reference only:\n' + p0.text : '', fresh.text, ctx.text].filter(Boolean).join('\n\n'),
          files: sent0.map(function (f) { return Object.assign({}, f, { ref: true }); }).concat(fresh.files, ctx.files),
          fileInfo: run.files.map(function (f) { return Object.assign({}, f, { role: 'reference' }); }).concat(fresh.fileInfo, ctx.fileInfo)
        };
        return post('api/solve', body).then(function (res) {
          if (!res || res.source !== 'model') return res || { source: 'error', error: 'no reply' };
          var nos = fresh.fileInfo.map(function (f) { return f.n; });
          run.questions = run.questions.concat(withFile(res.questions, nos[0], nos));
          run.files = run.files.concat(fresh.fileInfo);
          run.tldr = null;
          window.bbApi.saveRun(run);
          p0.files = sent0.concat(fresh.files);
          p0.fileInfo = (p0.fileInfo && p0.fileInfo.length ? p0.fileInfo : run.files.slice(0, run.files.length - fresh.fileInfo.length)).concat(fresh.fileInfo);
          p0.keep = (p0.keep || []).concat(fresh.keep);
          p0.text = [p0.text, fresh.text].filter(Boolean).join('\n\n');
          return idbSet(FILES_KEY, imgs0.concat(fresh.files.filter(isImg)))
            .then(function () { return idbSet(ORIG_KEY, orig0.concat(fresh.keep)); })
            .then(function () { return idbSet(PAYLOAD_KEY, p0); })
            .then(function () { return snap(run.id); })
            .then(function () { res.added = res.questions.length; return res; });
        });
      });
    },

    /* Work the whole run again, this time with the chat context files as reference. */
    /* tab (optional): work it again as this subject instead. */
    redo: function (ctxItems, tab) {
      return idbGet(PAYLOAD_KEY).then(function (p0) {
        if (p0 && tab) { p0 = Object.assign({}, p0, { tab: tab }); idbSet(PAYLOAD_KEY, p0); }
        if (!p0) return { source: 'error', error: 'this run can no longer be redone. start it again from the main screen.' };
        var run = load(RUN_KEY) || {};
        var ctx = flatten((ctxItems || []).map(function (it, i) { return { name: it.name, data: it.data, ref: true, no: maxNo(p0.fileInfo || run.files) + 1 + i }; }), (p0.files || []).filter(isImg).length);
        var body = Object.assign({}, p0, {
          files: (p0.files || []).concat(ctx.files),
          fileInfo: (p0.fileInfo || []).concat(ctx.fileInfo),
          text: [p0.text, ctx.text].filter(Boolean).join('\n\n')
        });
        delete body.keep;
        return post('api/solve', body).then(function (res) {
          if (!res || res.source !== 'model') return res || { source: 'error', error: 'no reply' };
          var nos = (run.files || []).map(function (f) { return f.n; });
          run.questions = withFile(res.questions, nos[0] || 1, nos.length ? nos : null);
          if (tab) run.request = Object.assign({}, run.request || {}, { tab: tab });
          run.subject = res.subject || run.subject; run.level = res.level || run.level; run.title = res.title || run.title;
          run.tldr = null;
          run.ui = null;
          window.bbApi.saveRun(run);
          return res;
        });
      });
    },
    ask: function (payload) { return post('api/ask', payload); },
    tldr: function (payload) { return post('api/tldr', payload); },
    /* tl;dr summaries kept per class on this device, to become a study guide. */
    notes: function (cls) {
      try { return (JSON.parse(localStorage.getItem('bb-notes') || '{}')[cls]) || []; } catch (err) { return []; }
    },
    saveNote: function (cls, note) {
      try {
        var all = JSON.parse(localStorage.getItem('bb-notes') || '{}');
        var list = all[cls] || [];
        if (!list.some(function (n) { return n.topic === note.topic && n.title === note.title; })) {
          list.push(Object.assign({ at: new Date().toISOString() }, note));
          all[cls] = list.slice(-50);
          localStorage.setItem('bb-notes', JSON.stringify(all));
        }
      } catch (err) {}
    },
    lastRun: function () { return load(RUN_KEY); },
    /* the worksheet page images for the current run (a Promise) */
    /* the Word or PowerPoint files the student gave, so answers can go back into them (a Promise) */
    loadRunOrig: function () { return idbGet(ORIG_KEY).then(function (v) { return Array.isArray(v) ? v : []; }); },
    loadRunFiles: function () { return idbGet(FILES_KEY).then(function (v) { return Array.isArray(v) ? v : []; }); },
    /* finished runs kept on this device (without the worksheet images) */
    history: function () { return loadLocal(HIST_KEY, []); },
    /* Reopens a past run with its worksheet pictures and original files. Resolves true when it is ready to show. */
    openRun: function (id) {
      var h = loadLocal(HIST_KEY, []).filter(function (x) { return x.id === id; })[0];
      if (!h || !h.run) return Promise.resolve(false);
      return idbGet(KEEP + id).then(function (k) { return k || {}; }, function () { return {}; }).then(function (k) {
        return idbSet(FILES_KEY, k.files || []).then(function () { return idbSet(ORIG_KEY, k.orig || []); })
          .then(function () { return idbSet(PAYLOAD_KEY, k.payload || null); }).then(function () { return idbSet(CTX_KEY, []); });
      }).then(function () { store(RUN_KEY, h.run); return true; }, function () { store(RUN_KEY, h.run); return true; });
    },
    clearHistory: function () { loadLocal(HIST_KEY, []).forEach(function (x) { idbSet(KEEP + x.id, null); }); try { localStorage.removeItem(HIST_KEY); } catch (err) {} },
    removeRun: function (id) { idbSet(KEEP + id, null); saveLocal(HIST_KEY, loadLocal(HIST_KEY, []).filter(function (x) { return x.id !== id; })); },
    /* Saves the open run, and the same run in past runs, so fixes made in the walkthrough are still there later. */
    saveRun: function (run) {
      store(RUN_KEY, run);
      if (!run || !run.id) return;
      var hist = loadLocal(HIST_KEY, []), qs = run.questions || [], okd = (run.ui && run.ui.okd) || {};
      var changed = false;
      hist.forEach(function (h) {
        if (h.id !== run.id) return;
        h.run = run; h.n = qs.length; h.title = run.title || h.title;
        h.flags = qs.filter(function (q, i) { return !q.sure && !okd[i]; }).length;
        changed = true;
      });
      if (changed) saveLocal(HIST_KEY, hist);
    },
    /* the to-do list on the main screen */
    todos: function () { var t = loadLocal('bb-todo', []); return Array.isArray(t) ? t : []; },
    saveTodos: function (list) { saveLocal('bb-todo', (list || []).slice(0, 60)); }
  };

  fetch('api/status').then(function (r) { return r.json(); }).then(function (j) {
    status.live = !!(j && j.live);
    status.model = (j && j.model) || '';
    status.voiceTabs = (j && Array.isArray(j.voiceTabs)) ? j.voiceTabs : null;
    status.checked = true;
    // the pages are always the newest files, but a server started before an update still runs old code
    status.stale = !!j && !(Number(j.v) >= NEED_V);
    try { window.dispatchEvent(new Event('bb-status')); } catch (err) {}
  }).catch(function () { status.checked = true; });
})();
