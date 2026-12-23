// Shared by the popup and the background script: reading Google Classroom pages, downloading the
// attached files and YouTube transcripts. The functions marked "runs inside the page" are injected into a
// Classroom tab with chrome.scripting.executeScript, so each must be self-contained.
const MAX_BYTES = 15 * 1024 * 1024;

// ---- runs inside the assignment page
function collect() {
  const out = { title: document.title || '', text: '', links: [], videos: [], other: [], au: null };
  const seen = {};
  const au = /\/u\/(\d+)\//.exec(location.pathname);
  out.au = au ? au[1] : null;
  const add = (kind, id, label, href) => {
    if (!id || seen[id]) return;
    seen[id] = 1;
    const a = /[?&]authuser=(\d+)/.exec(href || '');
    out.links.push({ kind: kind, id: id, au: a ? a[1] : null, label: String(label || '').replace(/^Attachment:\s*/i, '').replace(/\s+/g, ' ').trim().slice(0, 80) });
  };
  const scan = (href, label) => {
    let m;
    if ((m = /docs\.google\.com\/document\/(?:u\/\d+\/)?d\/([\w-]{20,})/.exec(href))) add('doc', m[1], label, href);
    else if ((m = /docs\.google\.com\/presentation\/(?:u\/\d+\/)?d\/([\w-]{20,})/.exec(href))) add('slides', m[1], label, href);
    else if ((m = /docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/([\w-]{20,})/.exec(href))) add('sheet', m[1], label, href);
    else if ((m = /drive\.google\.com\/(?:u\/\d+\/)?file\/d\/([\w-]{20,})/.exec(href)) || (m = /drive\.google\.com\/(?:u\/\d+\/)?open\?(?:[^#]*&)?id=([\w-]{20,})/.exec(href))) add('file', m[1], label, href);
  };
  // a tab opened in the background can report a zero-size window; then don't judge by position
  const vw = window.innerWidth || 100000, vh = window.innerHeight || 100000;
  // a tab that has never been looked at may not have been laid out at all: every box is then 0 by 0, so
  // sizes and positions say nothing. In that case go by hidden marks only.
  const flat = !window.innerWidth || !window.innerHeight || !document.documentElement.clientWidth || (document.body && document.body.getBoundingClientRect().width < 1);
  // Classroom keeps old screens (the stream, other assignments) in the page: only count what is really showing
  const shown = (el) => {
    if (!el || el.closest('[aria-hidden="true"]')) return false;
    if (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    if (flat) return true;
    const r = el.getBoundingClientRect();
    return r.width >= 1 && r.height >= 1 && r.right > 0 && r.left < vw && r.bottom > -vh * 3 && r.top < vh * 6;
  };
  const allA = document.querySelectorAll('a[href]');
  const att = [];
  document.querySelectorAll('a[href],[role="link"],[aria-label*="ttachment"]').forEach((el) => { if (att.length < 8 && shown(el) && !el.closest('nav,header,[role="navigation"]')) { let h = ''; try { h = new URL(el.href || location.href).hostname.replace(/^www\./, '') + (el.href ? new URL(el.href).pathname.split('/').slice(0, 3).join('/') : ''); } catch (e) {} const l = String(el.getAttribute('aria-label') || el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 40); if (l || h) att.push(h + ' | ' + l); } });
  out.dbg = { at: location.pathname.replace(/(\/[ac]\/)[\w-]+/g, '$1…').slice(0, 40), title: document.title.slice(0, 40), says: (document.body && document.body.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 90), att: att, a: allA.length, shown: Array.prototype.filter.call(allA, shown).length, vis: document.visibilityState, w: window.innerWidth, h: window.innerHeight, flat: flat, chars: (document.body && document.body.innerText || '').length };
  const onClassroom = /(^|\.)classroom\.google\.com$/.test(location.hostname);
  const onAssignment = /\/c\/[^/]+\/(a|m|sa|mc)\/[^/]+/.test(location.pathname);
  // YouTube videos: the page itself, links, and embedded players
  const vseen = {};
  const video = (href, label) => {
    let h = String(href || '');
    // Classroom and Docs often wrap a link (google.com/url?q=...), which hides the YouTube address inside it
    if (/%2F|%3F/i.test(h)) { try { h = h + ' ' + decodeURIComponent(h); } catch (err) {} }
    // a video's thumbnail picture also names the video: i.ytimg.com/vi/<id>/...
    const m = /(?:youtube(?:-nocookie)?\.com\/(?:watch\?(?:[^#\s]*&)?v=|embed\/|shorts\/|live\/|v\/)|youtu\.be\/|ytimg\.com\/vi(?:_webp)?\/)([\w-]{11})(?![\w-])/.exec(h);
    if (!m || vseen[m[1]] || out.videos.length >= 4) return;
    vseen[m[1]] = 1;
    out.videos.push({ id: m[1], label: String(label || '').replace(/^Attachment:\s*/i, '').replace(/\s+/g, ' ').trim().slice(0, 80) });
  };
  video(location.href, document.title);
  scan(location.href, document.title);
  if (!onClassroom || onAssignment) {
    document.querySelectorAll('a[href]').forEach((a) => { if (shown(a)) video(a.href, a.getAttribute('aria-label') || a.title || a.innerText); });
    document.querySelectorAll('iframe[src]').forEach((f) => { if (shown(f)) video(f.src, f.title); });
    // a video card under the instructions is not always a plain link: Classroom can show it as a thumbnail
    // that plays in place. Find it by its picture, or by an address kept on the card.
    const nameOf = (el) => { const c = el.closest('a,[role="link"],[role="button"],[aria-label],li,div'); return (c && (c.getAttribute('aria-label') || c.title || c.innerText)) || el.alt || el.title || ''; };
    document.querySelectorAll('img[src*="ytimg.com/vi"],[style*="ytimg.com/vi"]').forEach((el) => { if (shown(el)) video(el.currentSrc || el.src || el.getAttribute('style'), nameOf(el)); });
    document.querySelectorAll('[data-url*="youtu"],[data-href*="youtu"],[data-src*="youtu"],[data-focus-url*="youtu"]').forEach((el) => { if (shown(el)) video(el.getAttribute('data-url') || el.getAttribute('data-href') || el.getAttribute('data-src') || el.getAttribute('data-focus-url'), nameOf(el)); });
    // and a YouTube address the teacher typed into the instructions as plain words
    String((document.body && document.body.innerText) || '').replace(/(?:https?:\/\/)?(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?[^\s]*|shorts\/[\w-]{11}|live\/[\w-]{11}|embed\/[\w-]{11})|youtu\.be\/[\w-]{11})/g, (u) => { video(u, 'YouTube video'); return u; });
  }
  if (!onClassroom || onAssignment) document.querySelectorAll('a[href]').forEach((a) => { if (shown(a)) scan(a.href, a.getAttribute('aria-label') || a.title || a.innerText); });
  // other links on the assignment (Wordwall, Gimkit, Wayground, a website...): listed so you can see what it asks for
  if (onClassroom && onAssignment) {
    const oseen = {};
    document.querySelectorAll('a[href]').forEach((a) => {
      if (!shown(a) || out.other.length >= 8) return;
      let href = a.href;
      try { const u = new URL(href); if (/(^|\.)google\.com$/.test(u.hostname) && u.pathname === '/url') href = u.searchParams.get('q') || href; } catch (err) { return; }
      let host = '';
      try { host = new URL(href).hostname.replace(/^www\./, ''); } catch (err) { return; }
      if (!/^https?:/.test(href) || /(^|\.)(google\.com|youtube\.com|youtu\.be|gstatic\.com|googleusercontent\.com)$/.test(host) || oseen[href]) return;
      oseen[href] = 1;
      const label = String(a.getAttribute('aria-label') || a.title || a.innerText || '').replace(/^Attachment:\s*/i, '').replace(/\s+/g, ' ').trim().slice(0, 100);
      out.other.push({ url: href.slice(0, 500), host: host.slice(0, 80), label: label });
    });
    // add-on attachments (Edpuzzle, Pear Deck, Nearpod...) aren't plain links to the site: Classroom shows
    // them as a card under the instructions that opens inside Classroom. Catch them by their label or by
    // a Classroom add-on address.
    const SITES = /\b(edpuzzle|wordwall|gimkit|wayground|quizizz|kahoot|blooket|quizlet|ixl|deltamath|desmos|khan ?academy|nearpod|pear ?deck|padlet|flip|canva|newsela|commonlit|brainpop|formative|seesaw|book ?creator)\b/i;
    document.querySelectorAll('a[href],[role="link"],[role="button"],[data-attachment-id],[data-addon-id]').forEach((el) => {
      if (!shown(el) || out.other.length >= 8) return;
      const label = String(el.getAttribute('aria-label') || el.title || el.innerText || '').replace(/^Attachment:\s*/i, '').replace(/\s+/g, ' ').trim();
      const href = el.href || el.getAttribute('data-url') || el.getAttribute('data-href') || '';
      const addon = /\/addon|\/addons|addOn|add-on/i.test(href) || el.hasAttribute('data-addon-id');
      const site = SITES.exec(label + ' ' + href);
      if (!addon && !(site && /attachment/i.test(String(el.getAttribute('aria-label') || '') + ' ' + (el.closest('[aria-label*="ttachment"]') ? 'attachment' : '')))) return;
      if (!label || label.length < 2 || out.other.some((o) => o.label === label.slice(0, 100))) return;
      const host = site ? site[1].toLowerCase().replace(/\s+/g, '') + '.com' : 'classroom add-on';
      out.other.push({ url: (href && /^https?:/.test(href) ? href : location.href).slice(0, 500), host: host, label: label.slice(0, 100), addon: true });
    });
  }

  const picked = String(window.getSelection ? window.getSelection() : '').trim();
  if (picked.length > 20) { out.text = picked.slice(0, 4000); return out; }
  // only an opened Google Classroom assignment has instructions worth reading off the page
  if (!onClassroom) return out;
  if (!onAssignment) { out.note = 'open the assignment itself in Classroom (click it), then press the button again. on this page only the screenshot is taken.'; return out; }
  // Classroom keeps old screens (the stream, other tabs) in the page, so read only what is really showing,
  // and skip buttons, links, menus and icons.
  const skip = 'button,[role="button"],a,nav,header,[role="navigation"],[role="banner"],[role="menu"],[role="tablist"],[role="dialog"],[aria-hidden="true"],textarea,input,select,script,style,i,svg';
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const lines = [];
  let lastBlock = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n.nodeValue.replace(/\s+/g, ' ').trim();
    const el = n.parentElement;
    if (!t || !el || el.closest(skip)) continue;
    if (!shown(el)) continue;
    // text pieces in the same paragraph stay on one line
    const block = el.closest('p,li,div,h1,h2,h3,h4,td,section') || el;
    if (block === lastBlock && lines.length) lines[lines.length - 1] += ' ' + t; else lines.push(t);
    lastBlock = block;
  }
  const stop = lines.findIndex((l) => /^(class comments|\d+ class comments?|your work|private comments|add class comment|add a class comment|add or create|mark as done|turn in|hand in|student work|instructions$)/i.test(l) && !/^instructions$/i.test(l));
  // the header Classroom puts above the instructions (teacher, posted date, points, due date) is not instructions
  const MON = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?\\s+\\d{1,2}';
  const isDate = (l) => new RegExp('^(posted |edited |due |)(' + MON + '|today|yesterday|tomorrow|\\d{1,2}:\\d{2})', 'i').test(l);
  const isMeta = (l) => isDate(l) || /^\d+\s*points?$/i.test(l) || /^(no due date|ungraded|\d+\/\d+)$/i.test(l) || /^due\b/i.test(l);
  let body = (stop === -1 ? lines : lines.slice(0, stop)).filter((l) => !/^(instructions|student work|more options|edit|assigned|missing|turned in)$/i.test(l));
  const firstMeta = body.findIndex(isMeta);
  if (firstMeta >= 0 && firstMeta <= 3) {
    // the teacher's name and the title sit just above the first date line
    let end = firstMeta; while (end < body.length && isMeta(body[end])) end++;
    body = body.slice(end);
  }
  out.meta = lines.filter(isMeta).slice(0, 4);
  out.text = body.join('\n').slice(0, 4000);
  return out;
}

// ---- downloads
const KINDS = {
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'text/plain': 'txt'
};
// works in the popup and in the background service worker (which has no FileReader)
async function toDataUrl(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return 'data:' + (blob.type || 'application/octet-stream').split(';')[0] + ';base64,' + btoa(bin);
}
const urlsFor = (l, au) => {
  const u = au ? '/u/' + au : '';
  const doc = 'https://docs.google.com/document' + u + '/d/' + l.id + '/export?format=docx';
  const slides = 'https://docs.google.com/presentation' + u + '/d/' + l.id + '/export/pptx';
  const sheet = 'https://docs.google.com/spreadsheets' + u + '/d/' + l.id + '/export?format=pdf';
  const list = l.kind === 'doc' ? [doc] : l.kind === 'slides' ? [slides, slides.replace('/export/pptx', '/export?format=pptx')] : l.kind === 'sheet' ? [sheet] : [];
  // if the numbered-account address fails, try again without the account number
  return au ? list.concat(urlsFor(l, null)) : list;
};
// a file uploaded to Drive (a PDF, a Word file, a picture). Drive's download address changed over the years and
// it needs to know which of your Google accounts to use, so try the newer and older addresses, with your account
// first and then the others.
const driveUrls = (l, au) => {
  const accts = [au, l.au, '', '0', '1', '2', '3'].filter((x, i, a) => x != null && a.indexOf(x) === i);
  const out = [];
  accts.forEach((a) => {
    const q = a !== '' ? '&authuser=' + a : '';
    out.push('https://drive.usercontent.google.com/download?id=' + l.id + '&export=download&confirm=t' + q);
    out.push('https://drive.google.com/uc?export=download&confirm=t&id=' + l.id + q);
    if (a !== '') out.push('https://drive.google.com/u/' + a + '/uc?id=' + l.id + '&export=download&confirm=t');
  });
  return out;
};
async function grab(l, pageAu) {
  let last = 'could not download it';
  // a Drive "file" link can also be a Google Doc or Slides opened through Drive, so those come after
  const tries = l.kind === 'file' ? driveUrls(l, l.au || pageAu).concat(urlsFor(Object.assign({}, l, { kind: 'doc' }), l.au || pageAu), urlsFor(Object.assign({}, l, { kind: 'slides' }), l.au || pageAu)) : urlsFor(l, l.au || pageAu);
  let firstErr = '';
  const seen = [];   // what each address answered, for the note when nothing works
  for (const url of tries) {
    try {
      const r = await fetch(url, { credentials: 'include' });
      const type = String(r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (seen.length < 8) { let h = ''; try { const u = new URL(url), fin = new URL(r.url || url); h = u.hostname.split('.')[0] + ((/authuser=(\d)/.exec(url) || /\/u\/(\d)\//.exec(url) || [])[1] || '') + (fin.hostname !== u.hostname ? '>' + fin.hostname.split('.')[0] : ''); } catch (err) {} seen.push(h + ' ' + r.status + ' ' + (type.split('/')[1] || type || '?')); }
      if (!r.ok) { last = r.status === 403 || r.status === 401 ? 'no permission to download it' : 'could not download it (' + r.status + ')'; firstErr = firstErr || last; continue; }
      if (type === 'text/html') { last = 'Google asked to sign in, or the file is too big'; continue; }
      const cd = r.headers.get('content-disposition') || '';
      let ext = KINDS[type], kind = type, blob = await r.blob();
      if (blob.size > MAX_BYTES) { last = 'the file is bigger than 15 MB'; continue; }
      if (!ext) {
        // Drive often sends a file as plain "binary data" without saying what it is. Tell by its first bytes
        // (and its name, for Word and PowerPoint, which both start the same way).
        const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
        const sig = Array.from(head).map((b) => String.fromCharCode(b)).join('');
        const nm = (cd + ' ' + (l.label || '')).toLowerCase();
        kind = sig.startsWith('%PDF') ? 'application/pdf' : sig.slice(1, 4) === 'PNG' ? 'image/png' : (head[0] === 0xFF && head[1] === 0xD8) ? 'image/jpeg' : (sig.startsWith('RIFF') && sig.slice(8, 12) === 'WEBP') ? 'image/webp'
          : sig.startsWith('PK') ? (/\.pptx/.test(nm) ? 'application/vnd.openxmlformats-officedocument.presentationml.presentation' : /\.docx/.test(nm) ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : '') : '';
        ext = KINDS[kind];
        if (!ext) { last = 'badgerbox can\'t read this kind of file'; continue; }
        blob = new Blob([blob], { type: kind });
      }
      const m = /filename\*=UTF-8''([^;]+)/i.exec(cd) || /filename="?([^";]+)"?/i.exec(cd);
      let name = '';
      try { name = m ? decodeURIComponent(m[1]) : ''; } catch (err) { name = m ? m[1] : ''; }
      name = (name || l.label || 'assignment').replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'assignment';
      if (!new RegExp('\\.' + ext + '$', 'i').test(name)) name = name.replace(/\.[A-Za-z0-9]{1,5}$/, '') + '.' + ext;
      const got = { name: name, type: kind, url: await toDataUrl(blob) };
      // a PDF of the same Google file, so badgerbox can show the real slides or pages
      if ((ext === 'pptx' || ext === 'docx') && /^https:\/\/docs\.google\.com\//.test(url)) {
        try {
          const pdfUrl = ext === 'pptx' ? url.replace(/\/export(\/pptx|\?format=pptx)$/, '/export/pdf') : url.replace(/format=docx$/, 'format=pdf');
          const pr = await fetch(pdfUrl, { credentials: 'include' });
          const pb = pr.ok && /application\/pdf/i.test(pr.headers.get('content-type') || '') ? await pr.blob() : null;
          if (pb && pb.size <= MAX_BYTES) got.pdf = await toDataUrl(pb);
        } catch (err) { /* no preview pages; the file itself still goes */ }
      }
      return got;
    } catch (err) { last = 'could not reach Google'; }
  }
  throw new Error((firstErr || last) + '. open it in classroom, download it, then add it here with + add a screenshot or file. [' + seen.join(', ') + ']');
}

// ---- YouTube transcripts
// Pulls a JSON object that a page assigns to a variable ("var name = {...};") out of the page's HTML.
function jsonAfter(html, marker) {
  const at = html.indexOf(marker);
  if (at === -1) return null;
  const start = html.indexOf('{', at);
  if (start === -1) return null;
  let depth = 0, inStr = false, esc = false;
  for (let k = start; k < html.length; k++) {
    const ch = html[k];
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) { try { return JSON.parse(html.slice(start, k + 1)); } catch (err) { return null; } } }
  }
  return null;
}
const stamp = (ms) => { const t = Math.floor(ms / 1000), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0'); };
// lines of { ms, text } -> readable text with a time mark about every 30 seconds
function joinLines(lines) {
  let out = '', last = -1e9;
  lines.forEach((l) => {
    const t = String(l.text || '').replace(/\s+/g, ' ').trim();
    if (!t) return;
    if (l.ms - last >= 30000) { out += (out ? '\n' : '') + '[' + stamp(l.ms) + '] '; last = l.ms; }
    out += t + ' ';
  });
  return out.trim();
}
async function transcript(id) {
  const r = await fetch('https://www.youtube.com/watch?v=' + id + '&hl=en', { credentials: 'include' });
  if (!r.ok) throw new Error('could not open the video (' + r.status + ')');
  const html = await r.text();
  const player = jsonAfter(html, 'ytInitialPlayerResponse = ') || jsonAfter(html, 'ytInitialPlayerResponse=') || {};
  const det = player.videoDetails || {};
  const title = String(det.title || ((/<title>([^<]*)<\/title>/.exec(html) || [])[1] || '').replace(/ - YouTube$/, '') || 'video').slice(0, 120);
  const meta = { title: title, channel: String(det.author || '').slice(0, 80), seconds: Number(det.lengthSeconds) || 0, board: String((((player.storyboards || {}).playerStoryboardSpecRenderer || {}).spec) || '') };
  const tracks = (((player.captions || {}).playerCaptionsTracklistRenderer || {}).captionTracks) || [];
  // captions people wrote beat automatic ones; English first, otherwise whatever there is
  const rank = (t) => (t.kind === 'asr' ? 2 : 0) + (String(t.languageCode || '').indexOf('en') === 0 ? 0 : 1);
  const order = tracks.slice().sort((a, b) => rank(a) - rank(b));
  for (const t of order.slice(0, 3)) {
    try {
      const c = await fetch(t.baseUrl + (/[?&]fmt=/.test(t.baseUrl) ? '' : '&fmt=json3'), { credentials: 'include' });
      const j = c.ok ? await c.json() : null;
      const lines = ((j && j.events) || []).filter((e) => e.segs).map((e) => ({ ms: Number(e.tStartMs) || 0, text: e.segs.map((s) => s.utf8 || '').join('') }));
      const text = joinLines(lines);
      if (text.length > 40) return Object.assign(meta, { text: text, lang: t.languageCode || '', auto: t.kind === 'asr' });
    } catch (err) { /* try the next way */ }
  }
  // second way: the same request YouTube's own "Show transcript" panel makes
  try {
    const key = (/"INNERTUBE_API_KEY":"([^"]+)"/.exec(html) || [])[1], ver = (/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/.exec(html) || [])[1];
    if (key && ver) {
      const inner = [0x12, id.length].concat(Array.from(id).map((ch) => ch.charCodeAt(0)));
      const params = btoa(String.fromCharCode.apply(null, [0x0a, inner.length].concat(inner)));
      const p = await fetch('https://www.youtube.com/youtubei/v1/get_transcript?key=' + encodeURIComponent(key) + '&prettyPrint=false', {
        method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: ver, hl: 'en' } }, params: params })
      });
      const j = p.ok ? await p.json() : null;
      const lines = [];
      (function walk(o) {
        if (!o || typeof o !== 'object') return;
        if (o.transcriptSegmentRenderer) { const s = o.transcriptSegmentRenderer; lines.push({ ms: Number(s.startMs) || 0, text: (((s.snippet || {}).runs) || []).map((x) => x.text || '').join('') }); return; }
        Object.keys(o).forEach((k) => walk(o[k]));
      })(j);
      const text = joinLines(lines);
      if (text.length > 40) return Object.assign(meta, { text: text, lang: '', auto: false });
    }
  } catch (err) { /* fall through */ }
  throw Object.assign(new Error(tracks.length ? 'YouTube would not give the captions' : 'this video has no captions'), { meta: meta });
}
// ---- pictures of a video
// YouTube keeps small preview pictures of every video (the ones you see when you hover over the time bar), packed
// into sheets: grids of frames a few seconds apart. boardPlan picks which sheets to get: sharp ones around any
// times the assignment names, and enough others to cover the whole video. No video is downloaded.
// spec: "base|w#h#count#cols#rows#intervalMs#name#sigh|..." from the player data. times: seconds.
function boardPlan(spec, seconds, times, title) {
  const parts = String(spec || '').split('|');
  const base = parts.shift();
  if (!base || !/^https:\/\/i\d?\.ytimg\.com\//.test(base)) return [];
  const clock = (s) => { s = Math.max(0, Math.round(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  const levels = parts.map((p, L) => {
    const a = p.split('#');
    const w = Number(a[0]) || 0, h = Number(a[1]) || 0, count = Number(a[2]) || 0, cols = Number(a[3]) || 0, rows = Number(a[4]) || 0;
    if (!w || !count || !cols || !rows || !a[6] || !a[7]) return null;
    const per = cols * rows;
    const every = (Number(a[5]) || 0) / 1000 || (seconds ? seconds / count : 0);
    return { L: L, w: w, h: h, count: count, cols: cols, rows: rows, per: per, sheets: Math.ceil(count / per), every: every,
      url: (m) => base.replace('$L', String(L)).replace('$N', a[6]).replace('$M', String(m)) + '&sigh=' + a[7] };
  }).filter((l) => l && l.every > 0);
  if (!levels.length) return [];
  const usable = levels.filter((l) => l.w >= 80);
  const pool = (usable.length ? usable : levels).slice().sort((a, b) => a.w - b.w);
  const top = pool[pool.length - 1];
  const MAX = 6, out = [], taken = {};
  const add = (lv, m) => {
    if (m < 0 || m >= lv.sheets || taken[lv.L + ':' + m] || out.length >= MAX) return;
    taken[lv.L + ':' + m] = 1;
    const first = m * lv.per, n = Math.min(lv.per, lv.count - first);
    out.push({ url: lv.url(m), at: first * lv.every, w: lv.w,
      note: 'Frames from the video "' + title + '": a grid ' + lv.cols + ' across and ' + lv.rows + ' down, ' + n + ' frames in order, read left to right then top to bottom. The first frame is at ' +
        clock(first * lv.every) + ' and each next one is ' + (Math.round(lv.every * 10) / 10) + ' seconds later (the last is at ' + clock((first + n - 1) * lv.every) + ').' });
  };
  // sharp sheets around the times the assignment names
  (times || []).filter((t) => t >= 0 && (!seconds || t <= seconds + 5)).slice(0, 3).forEach((t) => add(top, Math.floor(Math.floor(t / top.every) / top.per)));
  // then the whole video: the sharpest size that fits in what is left, else the next size down, spread evenly
  const left = MAX - out.length;
  if (left > 0) {
    const fits = pool.filter((l) => l.sheets <= left);
    const lv = fits.length ? fits[fits.length - 1] : pool.slice().sort((a, b) => a.sheets - b.sheets)[0];
    const n = Math.min(left, lv.sheets);
    for (let i = 0; i < n; i++) add(lv, n === lv.sheets ? i : Math.round(i * (lv.sheets - 1) / Math.max(1, n - 1)));
  }
  return out.sort((a, b) => a.at - b.at).map((s) => ({ url: s.url, note: s.note }));
}
// Gets the sheets boardPlan picked, as data: URLs. A sheet that will not load is left out.
async function videoFrames(meta, times) {
  const plan = boardPlan(meta && meta.board, meta && meta.seconds, times, (meta && meta.title) || 'video');
  const got = await Promise.all(plan.map(async (s) => {
    try {
      const r = await fetch(s.url);
      if (!r.ok) return null;
      const type = (/^image\/(jpeg|png|webp)/.exec(r.headers.get('content-type') || '') || ['image/jpeg'])[0];
      const bytes = new Uint8Array(await r.arrayBuffer());
      if (bytes.length < 200 || bytes.length > 1500000) return null;
      let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      return { url: 'data:' + type + ';base64,' + btoa(bin), note: s.note };
    } catch (err) { return null; }
  }));
  return got.filter(Boolean);
}
// What is said in a video and what it looks like. Either can be missing; it only fails when both are.
async function watch(id, times) {
  let t = null, why = '';
  try { t = await transcript(id); } catch (err) { why = String(err && err.message || err); t = err && err.meta ? Object.assign({ text: '' }, err.meta) : null; }
  if (!t) throw new Error(why || 'could not open the video');
  const frames = await videoFrames(t, times);
  if (!t.text && !frames.length) throw new Error(why || 'this video has no captions');
  return { title: t.title, channel: t.channel, seconds: t.seconds, auto: !!t.auto, text: String(t.text || '').slice(0, 60000), frames: frames, noWords: t.text ? '' : why };
}

// ---- runs inside a Classroom To-do page (Assigned or Missing): the classes and the work on the list
function readTodo() {
  const au = (/\/u\/(\d+)\//.exec(location.pathname) || [])[1] || '0';
  const status = /\/a\/missing\//.test(location.pathname) ? 'missing' : (/\/a\/not-turned-in\//.test(location.pathname) ? 'assigned' : 'other');
  const signedOut = !/(^|\.)classroom\.google\.com$/.test(location.hostname);
  const texts = (el) => { const out = []; const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) { const t = n.nodeValue.replace(/\s+/g, ' ').trim(); if (t) out.push(t); } return out; };
  const hidden = (el) => !!el.closest('[aria-hidden="true"]') || (el.checkVisibility ? !el.checkVisibility({ checkVisibilityCSS: true }) : false);
  const classes = [], seen = {};
  document.querySelectorAll('a[href]').forEach((a) => {
    const m = /\/c\/([^/?#]+)$/.exec(a.getAttribute('href') || '');
    if (!m || seen[m[1]]) return;
    const name = texts(a).filter((t) => t.length > 2).join(' ');   // skip the one-letter avatar
    if (!name) return;
    seen[m[1]] = 1;
    classes.push({ id: m[1], name: name.slice(0, 120) });
  });
  const heads = Array.from(document.querySelectorAll('h2'));
  const items = [], got = {};
  document.querySelectorAll('a[href]').forEach((a) => {
    const href = a.getAttribute('href') || '';
    const m = /\/c\/([^/?#]+)\/(a|sa|mc|m)\/([^/?#]+)\/details/.exec(href);
    if (!m || got[m[3]] || hidden(a)) return;
    got[m[3]] = 1;
    const li = a.closest('li') || a;
    const parts = texts(li);
    const sec = heads.filter((h) => h.compareDocumentPosition(li) & Node.DOCUMENT_POSITION_FOLLOWING).pop();
    const rest = parts.slice(3);
    items.push({
      id: m[3], cid: m[1], url: new URL(href, location.href).href, status: status,
      kind: String(parts[0] || '').slice(0, 20), title: String(parts[1] || 'assignment').slice(0, 200), cls: String(parts[2] || '').slice(0, 120),
      posted: /^posted/i.test(rest[0] || '') ? rest[0].replace(/^posted\s*/i, '') : '',
      due: (rest[0] && !/^posted/i.test(rest[0])) ? rest[0] : '',
      section: sec ? texts(sec).join(' ').slice(0, 40) : ''
    });
  });
  // how many Classroom says each date group holds ("Last week 4"), to tell when the list has finished loading
  let expected = 0;
  document.querySelectorAll('button[aria-expanded][aria-label]').forEach((b) => {
    const m = /^(.*\S)\s+(\d+)$/.exec(b.getAttribute('aria-label') || '');
    if (m && !b.closest('[aria-hidden="true"]') && (!b.checkVisibility || b.checkVisibility({ checkVisibilityCSS: true }))) expected += Number(m[2]);
  });
  return { au: au, status: status, signedOut: signedOut, classes: classes, items: items, expected: expected };
}
// ---- runs inside a Classroom To-do page: opens the collapsed date groups ("Last week 4") so their work shows
function expandTodo() {
  let n = 0;
  document.querySelectorAll('button[aria-expanded="false"][aria-label]').forEach((b) => {
    const m = /^(.*\S)\s+(\d+)$/.exec(b.getAttribute('aria-label') || '');
    if (m && Number(m[2]) > 0 && !b.closest('[aria-hidden="true"]')) { b.click(); n++; }
  });
  return n;
}
// ---- runs inside a Classroom To-do page: the date groups and how many each has. Classroom only lets one
// group be open at a time (opening one folds the others), so the background opens them one by one.
function todoGroups() {
  const out = [];
  document.querySelectorAll('button[aria-expanded][aria-label]').forEach((b) => {
    const m = /^(.*\S)\s+(\d+)$/.exec(b.getAttribute('aria-label') || '');
    if (m && !b.closest('[aria-hidden="true"]') && (!b.checkVisibility || b.checkVisibility({ checkVisibilityCSS: true })) && !out.some((g) => g.name === m[1])) out.push({ name: m[1], count: Number(m[2]), open: b.getAttribute('aria-expanded') === 'true' });
  });
  return out;
}
function openTodoGroup(name) {
  let did = false;
  document.querySelectorAll('button[aria-expanded][aria-label]').forEach((b) => {
    if (did || b.closest('[aria-hidden="true"]') || (b.checkVisibility && !b.checkVisibility({ checkVisibilityCSS: true }))) return;
    const m = /^(.*\S)\s+(\d+)$/.exec(b.getAttribute('aria-label') || '');
    if (m && m[1] === name) { if (b.getAttribute('aria-expanded') === 'false') b.click(); did = true; }
  });
  return did;
}
// ---- runs inside a Classroom To-do page: scrolls to the bottom, in case the list loads more as you scroll
function scrollTodo() {
  // a long group only shows its first few until you press its "View all" button
  document.querySelectorAll('button').forEach((b) => {
    if (/^\s*view all\s*$/i.test(b.textContent || '') && !b.closest('[aria-hidden="true"]') && (!b.checkVisibility || b.checkVisibility({ checkVisibilityCSS: true }))) b.click();
  });
  window.scrollTo(0, document.documentElement.scrollHeight);
  document.querySelectorAll('main, [role="main"], [role="list"], ol, ul').forEach((el) => { if (el.scrollHeight > el.clientHeight + 20) el.scrollTop = el.scrollHeight; });
  return true;
}
