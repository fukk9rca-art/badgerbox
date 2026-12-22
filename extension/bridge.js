// Runs on badgerbox pages served from this computer (localhost) only. It lets the page ask the extension to
// read your Classroom To-do list (bbSync) or get one assignment's files for review (bbFetch).
// Other websites can't use it: it only runs on localhost, and the background checks every address.
document.documentElement.dataset.bbExt = chrome.runtime.getManifest().version;
window.addEventListener('message', (e) => {
  if (!chrome.runtime || !chrome.runtime.id) { if (e.data && e.data.bbAsk) window.postMessage({ bbReply: { id: e.data.bbAsk.id, res: { ok: false, error: 'the extension was reloaded. refresh this page, then sync again.' } } }, location.origin); return; }
  if (e.source !== window || e.origin !== location.origin || !e.data || !e.data.bbAsk) return;
  const id = e.data.bbAsk.id, msg = e.data.bbAsk.msg || {};
  const ask = msg.bbSync ? { bbSync: { au: msg.bbSync.au || '' } } : msg.bbFetch ? { bbFetch: { url: String(msg.bbFetch.url || '') } } : msg.bbVideo ? { bbVideo: { id: String(msg.bbVideo.id || ''), times: (Array.isArray(msg.bbVideo.times) ? msg.bbVideo.times : []).map(Number).filter((t) => t >= 0).slice(0, 3) } } : msg.bbHello ? { bbHello: true } : null;
  if (!ask) return;
  const reply = (res) => window.postMessage({ bbReply: { id: id, res: res } }, location.origin);
  chrome.runtime.sendMessage(ask).then((res) => reply(res || { ok: false, error: 'no reply' }), (err) => reply({ ok: false, error: /context invalidated|receiving end/i.test(String(err && err.message || err)) ? 'the extension was reloaded. refresh this page, then sync again.' : String(err && err.message || err) }));
});
