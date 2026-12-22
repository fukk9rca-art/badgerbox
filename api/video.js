// POST /api/video: the transcript of a YouTube video, so a link pasted into the box can be read.
// Body: { id, times }  (a video id or a YouTube link; times = seconds the assignment asks about)
// Reply: { ok, title, channel, seconds, text, auto, frames: [{ url, note }], noWords } or { ok: false, error }
// frames are sheets of small pictures from the video, so the model can see what is on screen.
// It needs a valid access key but does not use a run.
import { keyInfo, keyOf } from './_lib/keys.js';
import { readBody } from './_lib/claude.js';
import { watch, videoId } from './_lib/video.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') { res.status(405).json({ ok: false, error: 'use POST' }); return; }
  if (!keyInfo(keyOf(req), req)) { res.status(200).json({ ok: false, error: 'that access key is not valid.' }); return; }
  const id = videoId(readBody(req).id);
  if (!id) { res.status(200).json({ ok: false, error: 'that is not a YouTube link' }); return; }
  const body = readBody(req);
  const times = (Array.isArray(body.times) ? body.times : []).map(Number).filter((t) => t >= 0 && t < 86400).slice(0, 3);
  if (process.env.BADGERBOX_FAKE) { res.status(200).json({ ok: true, title: 'test video ' + id, channel: 'test', seconds: 60, auto: false, text: '[0:00] these are the words of the test video ' + id, noWords: '', frames: [{ url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', note: 'Frames from the video "test video ' + id + '", times asked: ' + times.join(',') }] }); return; }
  try {
    res.status(200).json(Object.assign({ ok: true }, await watch(id, times)));
  } catch (err) {
    res.status(200).json({ ok: false, error: String((err && err.message) || err).slice(0, 200) });
  }
}
