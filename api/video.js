// POST /api/video: the transcript of a YouTube video, so a link pasted into the box can be read.
// Body: { id }  (a video id or a YouTube link)   Reply: { ok, title, channel, seconds, text, auto } or { ok: false, error }
// It needs a valid access key but does not use a run.
import { keyInfo, keyOf } from './_lib/keys.js';
import { readBody } from './_lib/claude.js';
import { transcript, videoId } from './_lib/video.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') { res.status(405).json({ ok: false, error: 'use POST' }); return; }
  if (!keyInfo(keyOf(req), req)) { res.status(200).json({ ok: false, error: 'that access key is not valid.' }); return; }
  const id = videoId(readBody(req).id);
  if (!id) { res.status(200).json({ ok: false, error: 'that is not a YouTube link' }); return; }
  if (process.env.BADGERBOX_FAKE) { res.status(200).json({ ok: true, title: 'test video ' + id, channel: 'test', seconds: 60, auto: false, text: '[0:00] these are the words of the test video ' + id }); return; }
  try {
    const t = await transcript(id);
    res.status(200).json({ ok: true, title: t.title, channel: t.channel, seconds: t.seconds, auto: !!t.auto, text: String(t.text).slice(0, 60000) });
  } catch (err) {
    res.status(200).json({ ok: false, error: String((err && err.message) || err).slice(0, 200) });
  }
}
