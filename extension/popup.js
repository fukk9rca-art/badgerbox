// Collects the assignment from the page you are on: a screenshot, the attached files and the
// teacher's instructions. Then asks the background script to open badgerbox with them.
const $ = (id) => document.getElementById(id);
const MAX_FILES = 3;            // badgerbox takes 3 files per run
const state = { shot: null, items: [], vids: [], busy: 0 };

function payloadContext() {
  return state.vids.filter((v) => v.state === 'ok' && v.use).map((v) => ({
    name: 'video: ' + v.info.title,
    frames: v.info.frames || [],
    text: ('YouTube video "' + v.info.title + '"' + (v.info.channel ? ' by ' + v.info.channel : '') + (v.info.seconds ? ', ' + stamp(v.info.seconds * 1000) + ' long' : '') +
      ' (https://youtu.be/' + v.id + '). ' + (v.info.text ? 'Transcript of what is said' + (v.info.auto ? ' (automatic captions, may have mistakes)' : '') + ', with time marks:\n' + v.info.text : 'It has no captions, so there is no transcript; only the pictures of it are attached.')).slice(0, 30000)
  }));
}
// videos the popup could not open: badgerbox gets their links and tries again itself when it opens
const payloadVideos = () => state.vids.filter((v) => v.state === 'no').map((v) => v.id);

// ---- the popup
function render() {
  const rows = [];
  rows.push({ st: state.shot === null ? '[..]' : state.shot ? '[ok]' : '[no]', nm: 'screenshot of this page' + (state.shot === false ? ' (not allowed on this page)' : '') });
  state.items.forEach((it) => rows.push({ it: it.state === 'ok' ? it : null, st: it.state === 'busy' ? '[..]' : it.state === 'ok' ? (it.use ? '[x]' : '[ ]') : '[no]', nm: (it.file ? it.file.name : it.label || 'attached file') + (it.note ? ' : ' + it.note : '') }));
  if (!state.items.length && state.done) rows.push({ st: '', nm: 'no attached files found on this page', dim: true });
  state.vids.forEach((v) => rows.push({ it: v.state === 'ok' ? v : null, vid: true, st: v.state === 'busy' ? '[..]' : v.state === 'ok' ? (v.use ? '[x]' : '[ ]') : '[no]',
    nm: 'video: ' + (v.info ? v.info.title : v.label || 'YouTube video') + (v.state === 'ok' ? ' (' + [v.info.text ? 'transcript, ' + v.info.text.split(/\s+/).length + ' words' : 'no captions', (v.info.frames || []).length ? 'pictures' : 'no pictures'].join(', ') + ')' : (v.note ? ' : ' + v.note : '') + (v.state === 'no' ? '. the link is still sent: badgerbox tries again when it opens.' : '')) }));
  const list = $('list');
  list.textContent = '';
  rows.forEach((r) => {
    const d = document.createElement(r.it ? 'button' : 'div');
    d.className = 'row' + (r.dim || (r.it && !r.it.use) ? ' dim' : '') + (r.it ? ' pick' : '');
    if (r.it) { d.type = 'button'; d.setAttribute('aria-pressed', r.it.use ? 'true' : 'false'); d.title = r.it.use ? 'click to leave this file out' : 'click to send this file'; d.addEventListener('click', () => (r.vid ? (r.it.use = !r.it.use, render()) : toggle(r.it))); }
    const a = document.createElement('span'); a.className = 'st'; a.textContent = r.st;
    const b = document.createElement('span'); b.className = 'nm'; b.textContent = r.nm;
    d.append(a, b); list.append(d);
  });
  $('send').disabled = state.busy > 0 || !state.done || !payloadFiles().length && !$('text').value.trim() && !payloadContext().length && !payloadVideos().length;
}
// the screenshot always goes first; attached files fill the rest, up to 3 files in all
function payloadFiles() {
  const ok = state.items.filter((it) => it.state === 'ok' && it.use);
  const files = [];
  if (state.shot) files.push({ name: 'assignment overview.png', type: 'image/png', url: state.shot, ref: ok.length > 0 });
  ok.slice(0, room()).forEach((it) => files.push({ name: it.file.name, type: it.file.type, url: it.file.url, pdf: it.file.pdf || null, ref: false }));
  return files;
}
const room = () => MAX_FILES - (state.shot ? 1 : 0);
function toggle(it) {
  if (!it.use && state.items.filter((x) => x.state === 'ok' && x.use).length >= room()) { say('badgerbox takes 3 files per run (the screenshot plus ' + room() + '). untick one first.'); return; }
  it.use = !it.use;
  say('');
  render();
}
const say = (t) => { $('msg').textContent = t; };

async function start() {
  const store = await chrome.storage.local.get({ home: 'http://localhost:3000' });
  $('homeIn').value = store.home;
  const q = new URLSearchParams(location.search);
  let tab;
  if (q.get('tab')) tab = await chrome.tabs.get(Number(q.get('tab')));         // used by the tests
  else tab = (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!tab || !/^https?:/.test(tab.url || '')) { state.shot = false; state.done = true; render(); say('open your assignment page first, then press the badgerbox button.'); return; }
  try { $('where').textContent = new URL(tab.url).hostname; } catch (err) {}
  if (/^https:\/\/classroom\.google\.com\//.test(tab.url || '')) { $('syncBox').hidden = false; state.au = (/\/u\/(\d+)\//.exec(tab.url) || [])[1] || '0'; }
  render();

  chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' }).then((url) => { state.shot = url || false; if (url) { $('shot').src = url; $('shot').hidden = false; } render(); }, (err) => { state.shot = false; console.warn('badgerbox: no screenshot: ' + (err && err.message)); render(); });

  let info = { text: '', links: [], au: null };
  try { const res = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: collect }); if (res && res[0] && res[0].result) info = res[0].result; }
  catch (err) { say('badgerbox can\'t read this page, so only the screenshot is sent.'); }
  $('text').value = info.text || '';
  $('useText').checked = !!info.text;
  if (info.note) say(info.note);

  state.items = info.links.slice(0, 6).map((l) => ({ label: l.label, state: 'busy', link: l }));
  state.vids = (info.videos || []).slice(0, 4).map((v) => ({ id: v.id, label: v.label, state: 'busy', use: true }));
  state.done = true;
  state.busy = state.items.length + state.vids.length;
  render();
  // times the instructions name ("at 2:35"), so the pictures around them come through sharp
  const times = []; String(info.text || '').replace(/\b(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\b/g, (m, h, mm, ss) => { times.push((Number(h) || 0) * 3600 + Number(mm) * 60 + Number(ss)); return m; });
  state.vids.forEach((v) => watch(v.id, times.slice(0, 3)).then((t) => { v.info = t; v.state = 'ok'; }, (err) => { v.state = 'no'; v.note = err.message; }).then(() => { state.busy--; render(); }));
  await Promise.all(state.items.map((it) => grab(it.link, info.au).then((f) => { it.file = f; it.state = 'ok'; }, (err) => { it.state = 'no'; it.note = err.message; }).then(() => { state.busy--; render(); })));
  const ok = state.items.filter((it) => it.state === 'ok');
  ok.forEach((it, i) => { it.use = i < room(); });
  render();
  if (ok.length > room()) say('more files than badgerbox takes at once. click a file to tick or untick it.');
  else if (state.items.some((it) => it.state === 'no')) say('some files could not be downloaded. open the file and press the button there, or screenshot it.');
}

$('send').addEventListener('click', async () => {
  const home = $('homeIn').value.trim().replace(/\/+$/, '') || 'http://localhost:3000';
  if (!/^(http:\/\/(localhost|127\.0\.0\.1)(:\d+)?|https:\/\/[a-z0-9-]+\.trycloudflare\.com)$/i.test(home)) { $('home').hidden = false; say('that address is not a badgerbox address. use http://localhost:3000 or your share link.'); return; }
  await chrome.storage.local.set({ home: home });
  $('send').disabled = true;
  say('opening badgerbox...');
  const res = await chrome.runtime.sendMessage({ bbSend: { home: home, files: payloadFiles(), context: payloadContext(), videos: payloadVideos(), text: $('useText').checked ? $('text').value.trim().slice(0, 6000) : '' } });
  if (res && res.ok) window.close();
  else { say('could not send: ' + ((res && res.error) || 'no reply') + '. start badgerbox first.'); $('send').disabled = false; }
});
$('sync').addEventListener('click', async () => {
  const home = $('homeIn').value.trim().replace(/\/+$/, '') || 'http://localhost:3000';
  $('sync').disabled = true;
  say('reading your to-do list (assigned and missing)... badgerbox opens when it is done, about 20 seconds. you can close this.');
  const res = await chrome.runtime.sendMessage({ bbSync: { au: state.au || '0', home: home, open: true } });
  if (res && res.ok) window.close();
  else { say('could not sync: ' + ((res && res.error) || 'no reply')); $('sync').disabled = false; }
});
$('set').addEventListener('click', () => { $('home').hidden = !$('home').hidden; });
$('text').addEventListener('input', () => { $('useText').checked = !!$('text').value.trim(); render(); });
start();
