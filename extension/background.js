// The background script: work that has to outlive the popup.
//  - bbSend: opens badgerbox in a new tab and hands it the files and instructions the popup collected.
//  - bbSync: reads your Classroom To-do list (Assigned and Missing) in background tabs, for the inbox.
//  - bbFetch: opens one Classroom assignment in a background tab and gets its files, instructions and
//    video transcripts, so the inbox can show them for review. Nothing is ever turned in or changed.
// The badgerbox page reaches bbSync and bbFetch through bridge.js (only on localhost).
importScripts('grab.js');

function whenLoaded(tabId) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { chrome.tabs.onUpdated.removeListener(on); reject(new Error('the page did not load')); }, 25000);
    function on(id, info) { if (id === tabId && info.status === 'complete') { clearTimeout(timer); chrome.tabs.onUpdated.removeListener(on); resolve(); } }
    chrome.tabs.onUpdated.addListener(on);
  });
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function run(tabId, func, args) {
  // while a page is still on its way somewhere (a blank page, a redirect, Google's sign-in), the browser refuses
  // to let us read it. That's not a failure yet: say "nothing yet" and let the caller look again.
  try {
    const out = await chrome.scripting.executeScript({ target: { tabId: tabId }, func: func, args: args || [] });
    return out && out[0] ? out[0].result : null;
  } catch (err) {
    if (/cannot access|must request permission|cannot be scripted|frame with id|no tab with id|error page/i.test(String(err && err.message || err))) return null;
    throw err;
  }
}

// Runs inside the badgerbox page: waits until the page is ready, then passes the payload to it.
function handOver(payload) {
  return new Promise((resolve) => {
    let tries = 0;
    (function waitReady() {
      if (document.documentElement.dataset.bbReady === '1') { window.postMessage({ bbExt: payload }, location.origin); resolve('sent'); return; }
      if (++tries > 100) { resolve('not badgerbox'); return; }
      setTimeout(waitReady, 150);
    })();
  });
}
async function deliver(home, payload, hash) {
  const tab = await chrome.tabs.create({ url: home + '/app.html' + (hash || '') });
  await whenLoaded(tab.id).catch(() => { throw new Error('badgerbox did not open. is it running?'); });
  const out = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: handOver, args: [payload] });
  if (!out || !out[0] || out[0].result !== 'sent') throw new Error('that page is not badgerbox');
}

// Runs inside a page we opened to read, before the page's own code where possible. A browser pauses drawing in
// a tab nobody is looking at (Brave more than Chrome), so Classroom never finishes putting the assignment or the
// list on the page. This tells the page it is being looked at and keeps its drawing clock ticking.
function keepAwake() {
  if (window.__bbAwake) return; window.__bbAwake = true;
  try { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }); Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); } catch (err) {}
  document.addEventListener('visibilitychange', (e) => e.stopImmediatePropagation(), true);
  try { document.hasFocus = () => true; } catch (err) {}
  // requestAnimationFrame stops in a hidden tab, and timers slow to one a second. A message channel doesn't.
  const queue = new Map(); let id = 0, due = false, last = 0;
  const ch = new MessageChannel();
  ch.port1.onmessage = () => {
    if (performance.now() - last < 12) { ch.port2.postMessage(0); return; }
    last = performance.now(); due = false;
    const run = Array.from(queue.values()); queue.clear();
    run.forEach((cb) => { try { cb(last); } catch (err) { setTimeout(() => { throw err; }, 0); } });
  };
  window.requestAnimationFrame = (cb) => { const i = ++id; queue.set(i, cb); if (!due) { due = true; ch.port2.postMessage(0); } return i; };
  window.cancelAnimationFrame = (i) => { queue.delete(i); };
  // things that wait to be scrolled into view: say they're in view
  if (window.IntersectionObserver) {
    window.IntersectionObserver = class {
      constructor(cb) { this.cb = cb; }
      observe(el) { Promise.resolve().then(() => { const r = el.getBoundingClientRect(); try { this.cb([{ target: el, isIntersecting: true, intersectionRatio: 1, boundingClientRect: r, intersectionRect: r, rootBounds: null, time: performance.now() }], this); } catch (err) {} }); }
      unobserve() {} disconnect() {} takeRecords() { return []; }
    };
  }
}
// keep every page we open awake, from as early as the browser lets us, and again after each redirect
const awakeTabs = new Set();
chrome.tabs.onUpdated.addListener((id, info) => {
  if (!awakeTabs.has(id) || !(info.status === 'loading' || info.url)) return;
  chrome.scripting.executeScript({ target: { tabId: id }, world: 'MAIN', injectImmediately: true, func: keepAwake }).catch(() => {});
});
chrome.tabs.onRemoved.addListener((id) => awakeTabs.delete(id));
const awake = (tabId) => { awakeTabs.add(tabId); return chrome.scripting.executeScript({ target: { tabId: tabId }, world: 'MAIN', injectImmediately: true, func: keepAwake }).catch(() => {}); };

// Open a page in a tab you don't see, let it finish drawing, read it, close it.
async function inBackground(url, work) {
  const tab = await chrome.tabs.create({ url: url, active: false });
  awake(tab.id);
  try {
    await whenLoaded(tab.id);
    await awake(tab.id);
    return await work(tab.id);
  } finally {
    chrome.tabs.remove(tab.id).catch(() => {});
  }
}
// The same, in a small window brought to the front for a moment. Last resort when a hidden tab stays empty.
async function inFront(url, work) {
  const back = await chrome.windows.getLastFocused().catch(() => null);
  const win = await chrome.windows.create({ url: url, focused: true, type: 'popup', width: 900, height: 700 });
  try {
    const tabId = win.tabs && win.tabs[0] && win.tabs[0].id;
    awake(tabId);
    await whenLoaded(tabId).catch(() => {});
    return await work(tabId);
  } finally {
    chrome.windows.remove(win.id).catch(() => {});
    if (back && back.id != null) chrome.windows.update(back.id, { focused: true }).catch(() => {});
  }
}

// One To-do list (Assigned or Missing). Classroom draws the list a while after the page loads, and the
// date groups ("Last week 4") start folded. So: wait until the list has really loaded, open every folded
// group (opening one can show more), and keep reading until the count stops growing.
async function readList(url, front) {
  // a hidden tab first; if the list never showed up there, once more in a window in front
  const r = await readListIn(inBackground, url).catch((err) => { if (/sign into/.test(err.message)) throw err; return null; });
  if (!front || (r && r.classes.length && (r.items.length >= r.expected || r.items.length > 0))) { if (r) return r; throw new Error('could not read the To-do page'); }
  const again = await readListIn(inFront, url).catch((err) => { if (r) return null; throw err; });
  return again && (again.classes.length || !r) ? again : r;
}
async function readListIn(open, url) {
  return open(url, async (tabId) => {
    const sigOf = (r) => r.classes.length + ':' + r.expected + ':' + r.items.map((x) => x.id).join(',');
    const settle = async (maxMs, minMs) => {
      const t0 = Date.now(); let last = '', same = 0, r = null;
      while (Date.now() - t0 < maxMs) {
        await wait(800);
        await run(tabId, scrollTodo);
        const got = await run(tabId, readTodo);
        if (!got) continue;
        if (got.signedOut) throw new Error('sign into Google Classroom in this browser first');
        r = got;
        const sig = sigOf(got);
        same = sig === last ? same + 1 : 0; last = sig;
        const full = got.items.length > 0 && got.items.length >= got.expected;
        if (got.classes.length && Date.now() - t0 > (minMs || 0) && ((full && same >= 1) || same >= 6)) break;
      }
      return r;
    };
    let r = await settle(30000, 2500);
    if (!r) throw new Error('could not read the To-do page');
    // Classroom folds every other group when you open one, so open each group in turn and keep
    // everything seen along the way.
    const all = {};
    const keep = (got) => { if (got) got.items.forEach((x) => { all[x.id] = x; }); };
    keep(r);
    const groups = (await run(tabId, todoGroups)) || [];
    for (const g of groups) {
      if (!g.count) continue;
      await run(tabId, openTodoGroup, [g.name]);
      const got = await settle(25000, 2500);
      keep(got);
      if (got) r = got;
    }
    return Object.assign({}, r, { items: Object.keys(all).map((k) => all[k]) });
  });
}

async function syncTodo(au, front) {
  const base = 'https://classroom.google.com/u/' + au + '/a/';
  const assigned = await readList(base + 'not-turned-in/all', front);
  if (!assigned.classes.length && !assigned.items.length) return { au: au, at: Date.now(), classes: [], items: [], counts: { assigned: 0, assignedSays: 0, missing: 0, missingSays: 0 } };
  const missing = await readList(base + 'missing/all', front);
  const items = {};
  assigned.items.forEach((x) => { items[x.id] = Object.assign({}, x, { status: 'assigned' }); });
  missing.items.forEach((x) => { items[x.id] = Object.assign({}, items[x.id] || {}, x, { status: 'missing' }); });
  const classes = assigned.classes.length ? assigned.classes : missing.classes;
  return { au: au, at: Date.now(), classes: classes, items: Object.keys(items).map((k) => items[k]),
    counts: { assigned: assigned.items.length, assignedSays: assigned.expected || 0, missing: missing.items.length, missingSays: missing.expected || 0 } };
}

// One assignment: its instructions, attached files and video transcripts, the same things the popup gets.
async function fetchOne(url) {
  if (!/^https:\/\/classroom\.google\.com\/(u\/\d+\/)?c\/[\w-]+\/(a|sa|mc|m)\/[\w-]+/.test(String(url || ''))) throw new Error('that is not a Classroom assignment');
  // read the page until it stops changing (attachments show up a moment after the text does)
  const read = async (tabId) => {
    let got = null, last = '', same = 0;
    for (let k = 0; k < 18; k++) {
      await wait(700);
      const r = await run(tabId, collect);
      if (!r) continue;
      got = r;
      const has = r.links.length || r.videos.length || (r.other || []).length || (r.text || '').length > 30;
      const sig = r.links.length + ':' + r.videos.length + ':' + (r.other || []).length + ':' + (r.text || '').length;
      same = sig === last ? same + 1 : 0; last = sig;
      // attachments and add-on cards show up after the text, so give them a few seconds before stopping
      if (has && same >= 2 && (k >= 7 || r.links.length || r.videos.length || (r.other || []).length)) break;
    }
    if (!got) {
      // never got to read it: say where the tab ended up
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      const host = tab && tab.url ? (() => { try { return new URL(tab.url).hostname; } catch (err) { return ''; } })() : '';
      if (/accounts\.google\./.test(host)) throw new Error('Google asked you to sign in. open Google Classroom in this browser, sign into your school account, then try again.');
      if (host && !/(^|\.)classroom\.google\.com$/.test(host)) throw new Error('classroom sent this assignment to ' + host + ', which badgerbox can\'t read. open it in classroom.');
    }
    return got || { title: '', text: '', links: [], videos: [], other: [], au: null };
  };
  const empty = (r) => !r.links.length && !r.videos.length && !(r.other || []).length;
  // a page that came back with next to nothing on it didn't load the assignment at all
  const blank = (r) => empty(r) && !(r.text || '').trim() && (!r.dbg || r.dbg.chars < 250);
  const tries = [];
  const note = (how, r) => { if (r && r.dbg) tries.push(Object.assign({ how: how }, r.dbg)); };
  let info = await inBackground(url, read);
  note('tab', info);
  // the address may be missing which Google account to use (/u/1/...), which shows an empty page when your
  // school account isn't the first one. Try again with the account the last sync used.
  let best = url;
  if (blank(info)) {
    const au = (await chrome.storage.local.get({ au: '' })).au;
    const m = /^https:\/\/classroom\.google\.com\/(?:u\/(\d+)\/)?(.*)$/.exec(url);
    const order = [au, '0', '1', '2', '3'].filter((x, i, a) => x !== '' && x != null && a.indexOf(x) === i && (!m || x !== m[1]));
    for (const n of order) {
      const alt = 'https://classroom.google.com/u/' + n + '/' + (m ? m[2] : '');
      const r = await inBackground(alt, read).catch(() => null);
      note('tab u' + n, r);
      if (r && !blank(r)) { info = r; best = alt; break; }
    }
  }
  // Classroom sometimes doesn't draw an assignment in a tab nobody is looking at. Then read it in a small
  // window of its own: first without taking focus, and if that still shows nothing, in front for a moment.
  for (const focused of [false, true]) {
    if (!(focused ? blank(info) : empty(info))) break;
    let win = null, back = null;
    try {
      if (focused) back = await chrome.windows.getLastFocused().catch(() => null);
      win = await chrome.windows.create({ url: best, focused: focused, type: 'popup', width: 900, height: 700 });
      const tabId = win.tabs && win.tabs[0] && win.tabs[0].id;
      awake(tabId);
      await whenLoaded(tabId).catch(() => {});
      const again = await read(tabId);
      note(focused ? 'window in front' : 'window', again);
      if (again && (!blank(again) || blank(info))) info = again;
    } catch (err) {} finally {
      if (win) chrome.windows.remove(win.id).catch(() => {});
      if (back && back.id != null) chrome.windows.update(back.id, { focused: true }).catch(() => {});
    }
  }
  if (info) info.dbg = { tries: tries };
  const files = [], failed = [], context = [];
  await Promise.all((info.links || []).slice(0, 6).map((l) => grab(l, info.au).then((f) => files.push(f), (err) => failed.push({ name: l.label || 'attached file', note: err.message }))));
  // times the teacher's instructions name ("at 2:35"), so the pictures around them come through sharp
  const times = []; String(info.text || '').replace(/\b(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\b/g, (m, h, mm, ss) => { times.push((Number(h) || 0) * 3600 + Number(mm) * 60 + Number(ss)); return m; });
  await Promise.all((info.videos || []).slice(0, 4).map((v) => watch(v.id, times.slice(0, 3)).then((t) => context.push({
    name: 'video: ' + t.title,
    frames: t.frames,
    text: ('YouTube video "' + t.title + '"' + (t.channel ? ' by ' + t.channel : '') + ' (https://youtu.be/' + v.id + '). ' + (t.text ? 'Transcript of what is said' + (t.auto ? ' (automatic captions, may have mistakes)' : '') + ', with time marks:\n' + t.text : 'It has no captions, so there is no transcript; only the pictures of it are attached.')).slice(0, 30000)
  }), (err) => failed.push({ name: 'video: ' + (v.label || v.id), note: err.message }))));
  return { title: String(info.title || '').replace(/\s*[-|]\s*Google Classroom\s*$/i, ''), text: info.text || '', files: files, failed: failed, context: context, links: (info.other || []).slice(0, 8), dbg: info.dbg || null };
}

const homeOf = async () => (await chrome.storage.local.get({ home: 'http://localhost:3000' })).home;

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (!msg) return;
  if (msg.bbSend) {
    const p = msg.bbSend;
    deliver(p.home, { files: p.files, text: p.text, context: p.context || [], videos: (Array.isArray(p.videos) ? p.videos : []).filter((v) => /^[\w-]{11}$/.test(String(v))).slice(0, 4) }).then(() => respond({ ok: true }), (err) => respond({ ok: false, error: String(err && err.message || err) }));
    return true;
  }
  // the words and pictures of one YouTube video, for a link pasted into the badgerbox box
  if (msg.bbVideo) {
    const vid = String(msg.bbVideo.id || '');
    if (!/^[\w-]{11}$/.test(vid)) { respond({ ok: false, error: 'that is not a YouTube link' }); return; }
    watch(vid, msg.bbVideo.times || []).then((t) => respond(Object.assign({ ok: true }, t)), (err) => respond({ ok: false, error: String(err && err.message || err) }));
    return true;
  }
  if (msg.bbHello) { respond({ ok: true, version: chrome.runtime.getManifest().version }); return; }
  if (msg.bbSync) {
    (async () => {
      const store = await chrome.storage.local.get({ au: '' });
      // which Google account Classroom is on (/u/1/ ...): what was asked, else an open Classroom tab, else last time
      let tabAu = '';
      try { const tabs = await chrome.tabs.query({ url: 'https://classroom.google.com/*' }); for (const t of tabs) { const m = /\/u\/(\d{1,2})\//.exec(t.url || ''); if (m) { tabAu = m[1]; break; } } } catch (err) {}
      // try the likeliest Google account first; if it has no classes, it's the wrong account, so try the next
      const asked = /^\d{1,2}$/.test(String(msg.bbSync.au || '')) ? String(msg.bbSync.au) : '';
      const tries = [asked, tabAu, store.au, '0', '1', '2', '3'].filter((x, i, a) => x && a.indexOf(x) === i);
      let data = null;
      // hidden tabs first for every account; only if none of them shows classes, windows in front
      for (const front of [false, true]) {
        for (const au of tries) {
          let got = null;
          try { got = await syncTodo(au, front); } catch (err) { if (/sign into|could not read/.test(err.message)) continue; throw err; }
          if (!data) data = got;
          if (got.classes.length || got.items.length) { data = got; break; }
        }
        if (data && data.classes.length) break;
      }
      if (!data || !data.classes.length) throw new Error("couldn't find your classes. open Google Classroom in this browser (signed into your school account), then sync again.");
      await chrome.storage.local.set({ au: data.au });
      // started from the popup on Classroom: open badgerbox on the inbox with it
      if (msg.bbSync.open) await deliver(msg.bbSync.home || await homeOf(), { inbox: data }, '#inbox');
      return { ok: true, inbox: data };
    })().then(respond, (err) => respond({ ok: false, error: String(err && err.message || err) }));
    return true;
  }
  if (msg.bbFetch) {
    fetchOne(msg.bbFetch.url).then((r) => respond(Object.assign({ ok: true }, r)), (err) => respond({ ok: false, error: String(err && err.message || err) }));
    return true;
  }
});
