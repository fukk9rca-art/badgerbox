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
  const meta = { title: title, channel: String(det.author || '').slice(0, 80), seconds: Number(det.lengthSeconds) || 0 };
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
  throw new Error(tracks.length ? 'YouTube would not give the captions' : 'this video has no captions');
}
