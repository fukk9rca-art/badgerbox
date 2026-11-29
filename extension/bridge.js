// Runs on badgerbox pages served from this computer (localhost) only. It lets the page ask the extension to
// read your Classroom To-do list (bbSync) or get one assignment's files for review (bbFetch).
// Other websites can't use it: it only runs on localhost, and the background checks every address.
document.documentElement.dataset.bbExt = chrome.runtime.getManifest().version;
window.addEventListener('message', (e) => {
  if (e.source !== window || e.origin !== location.origin || !e.data || !e.data.bbAsk) return;
  const id = e.data.bbAsk.id, msg = e.data.bbAsk.msg || {};
  const ask = msg.bbSync ? { bbSync: { au: msg.bbSync.au || '' } } : msg.bbFetch ? { bbFetch: { url: String(msg.bbFetch.url || '') } } : msg.bbHello ? { bbHello: true } : null;
  if (!ask) return;
  const reply = (res) => window.postMessage({ bbReply: { id: id, res: res } }, location.origin);
  chrome.runtime.sendMessage(ask).then((res) => reply(res || { ok: false, error: 'no reply' }), (err) => reply({ ok: false, error: String(err && err.message || err) }));
});
