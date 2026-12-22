// The words of a YouTube video, for a link pasted into the box. This is the server's copy of what the browser
// extension does (extension/grab.js): the extension is tried first because it has the browser's YouTube sign-in;
// this one works without the extension, for videos YouTube shows to anyone.
const HEAD = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'accept-language': 'en-US,en;q=0.9', cookie: 'CONSENT=YES+1; SOCS=CAI' };
export const videoId = (s) => { const m = /(?:youtube\.com\/(?:watch\?(?:[^#\s]*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([\w-]{11})/.exec(String(s || '')); return m ? m[1] : (/^[\w-]{11}$/.test(String(s || '')) ? String(s) : ''); };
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
export async function transcript(id) {
  const r = await fetch('https://www.youtube.com/watch?v=' + id + '&hl=en', { headers: HEAD });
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
      const c = await fetch(t.baseUrl + (/[?&]fmt=/.test(t.baseUrl) ? '' : '&fmt=json3'), { headers: HEAD });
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
      const params = Buffer.from([0x0a, inner.length].concat(inner)).toString('base64');
      const p = await fetch('https://www.youtube.com/youtubei/v1/get_transcript?key=' + encodeURIComponent(key) + '&prettyPrint=false', {
        method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, HEAD),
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
export function boardPlan(spec, seconds, times, title) {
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
      const r = await fetch(s.url, { headers: HEAD });
      if (!r.ok) return null;
      const type = (/^image\/(jpeg|png|webp)/.exec(r.headers.get('content-type') || '') || ['image/jpeg'])[0];
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length < 200 || buf.length > 1500000) return null;
      return { url: 'data:' + type + ';base64,' + buf.toString('base64'), note: s.note };
    } catch (err) { return null; }
  }));
  return got.filter(Boolean);
}
// What is said in a video and what it looks like. Either can be missing; it only fails when both are.
export async function watch(id, times) {
  let t = null, why = '';
  try { t = await transcript(id); } catch (err) { why = String((err && err.message) || err); t = err && err.meta ? Object.assign({ text: '' }, err.meta) : null; }
  if (!t) throw new Error(why || 'could not open the video');
  const frames = await videoFrames(t, times);
  if (!t.text && !frames.length) throw new Error(why || 'this video has no captions');
  return { title: t.title, channel: t.channel, seconds: t.seconds, auto: !!t.auto, text: String(t.text || '').slice(0, 60000), frames: frames, noWords: t.text ? '' : why };
}
