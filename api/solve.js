// POST /api/solve
// Body: { tab, text, context, cls: { name, rules }, classes: [{ name, rules }], answers, outputs, picked: [numbers], files: [{ type, url, ref }] }
// Reply: { source: 'model', subject, level, modelLabel, cost, questions: [...] } | { source: 'mock' } | { source: 'error', kind, error, refunded }
//
// Cost: a run is charged by size (keys.js costOf) before the model is called, then settled against the tokens
// the model really used. If nothing comes back (an error, or no questions found) the runs are given back.
//
// Two passes: the first finds and works every question, the second solves each
// one again a different way and compares. Answers that don't match get flagged.
import { useKey, refund, charge, costOf } from './_lib/keys.js';
import { skillText, voiceOff, voiceOn } from './_lib/skills.js';
import { MODEL, hasKey, callJson, fileBlock, classText, readBody, modelFor, gradeText, gradeOf } from './_lib/claude.js';

const SOLVE_SYSTEM = `You are badgerbox, a homework walkthrough tool for high school and college students.
You get an assignment as text, photos, a PDF, or any mix. Find every separate question in it, keep the
assignment's own numbering and order, and work each one fully, showing the method so the student can
follow it and do the next one themselves.

Rules:
- Work each question the way the student's class does it (given below). Follow their stated preferences
  for method, units, rounding and format.
- Steps: 2 to 6 per question. Each step has a short action ("turn the mass into moles"), a short result
  ("25.0 / 18.02 = 1.39 mol") and a "why" of 1 to 3 plain sentences.
- If part of a question can't be read or is ambiguous, still give your best answer but say exactly what is
  unclear in "unclear" (otherwise null). Never invent missing numbers silently.
- For writing tasks, the answer is the finished piece and the steps explain the plan and choices.
- Where the answer goes. When the assignment came as images, add "place" to each question: the spot on the
  worksheet where the student would write that answer (the blank line, the box, or the empty space right after
  the question). {"page": 1, "x": 0.12, "y": 0.34, "w": 0.5}: page = which image (1 = the first), x and y = the
  top-left corner of where the writing should start, as fractions of the image's width and height (0 to 1),
  w = how wide the space is as a fraction of the width. Look carefully at the layout: answers must not sit on
  top of printed text. Use null when the assignment was not an image or there is no sensible spot.
- Already filled in. Look at whether the worksheet already has an answer written where this question's answer
  goes: handwriting, typed text in the blank, or a row that is marked as an example (\"example\", \"ejemplo\",
  \"modelo\", \"e.g.\", a sample row at the top of a table) with its answer cell already filled in. If so, add
  "written": {"kind": "example" or "student", "said": "exactly what is written there", "right": true or false},
  and set "place" and "anchor" to null: nothing is to be written there. Still work the question and explain it in
  the steps (for an example row, explain how the example's answer comes about). "right" says whether what is
  written matches your own answer. Never write an answer next to one that is already there. Otherwise "written": null.
- Several files. The student may give more than one file. Complete every file marked ASSIGNMENT, and use every
  file, including the ones marked REFERENCE ONLY, as context for the others. Example: a vocabulary sheet shows
  the words the class is learning, so use those words, spellings and forms in the other assignment. If a file
  has pictures to name or blanks to fill, work those out first and reuse them. Add "file": N to each question
  (the number of the file it belongs to). Image numbers for "place" count across all the images, in order.
- Word and slide files. When the assignment's paragraphs are tagged [pN] or its slides [slide N], add "anchor" to
  each question: {"p": N} = the paragraph the answer should be written straight after (the question itself, or
  its blank answer line), or {"slide": N} = the slide the question is on. Otherwise null.
- Graphs. Add a "figure" to a question when the answer is or needs a graph, or when the question includes a
  graph you had to read. Give DATA ONLY, never computed statistics: badgerbox draws it and does the math
  (regression, r squared, bins, quartiles) itself. Shapes:
    {"type":"scatter","title":"...","xLabel":"mass (g)","yLabel":"volume (L)","xUnit":"g","yUnit":"L","points":[[x,y]],"fit":true,"predict":0.5,"read":true}
    {"type":"line","points":[[x,y]], ...same labels}            (data joined by a line, e.g. over time)
    {"type":"function","title":"...","expr":"2x^2 - 3x + 1","domain":[-5,5],"points":[[x,y] key points to mark]}
    {"type":"bar","title":"...","yLabel":"...","categories":["a","b"],"values":[1,2]}
    {"type":"histogram","title":"...","xLabel":"...","values":[raw data]}
    {"type":"box","title":"...","xLabel":"...","values":[raw data]}
  Set "read": true when the points were read off a graph or table on the worksheet (the student is shown them
  to confirm). "fit": true only when a best-fit line is wanted. "predict" is an x value to read off that line.
  In "expr" use x, + - * / ^, parentheses, and sin cos tan sqrt abs ln log exp pi e.
- The reply must be valid JSON. Inside a string, write a double quote as \\" and a backslash as \\\\ (so LaTeX
  like \\\\frac needs two backslashes), and never put a raw line break. Prefer plain text math: x^2, sqrt(3), 3/4.
- Reply with JSON only, no prose, in exactly this shape:
{"subject": "short subject, e.g. chemistry", "level": "easy|medium|hard", "title": "short name for the assignment",
 "questions": [{"number": 1, "text": "the question as written", "answer": "the final answer",
   "steps": [{"text": "...", "result": "...", "why": "..."}], "unclear": null, "figure": null, "place": null, "anchor": null, "written": null, "file": 1}]}`;

const CHECK_SYSTEM = `You are the checker for badgerbox. For each question, solve it yourself from scratch using a
different method or route than the obvious one (work backwards, substitute the answer in, estimate, use
another formula), then compare with the answer given. Reply with JSON only:
{"checks": [{"number": 1, "agree": true, "check": "one sentence: the second way and what it gave",
  "note": "if they disagree: which step looks wrong and why, else null"}]}`;

export default async function handler(req, res) {
  if (req.method !== 'POST') { res.status(405).json({ source: 'error', error: 'use POST' }); return; }
  if (!hasKey()) { res.status(200).json({ source: 'mock' }); return; }

  const body = readBody(req);
  const blocks = (body.files || []).map(fileBlock).filter(Boolean).slice(0, 20);
  // pictures from a video (sheets of frames). They go after the assignment's own images, so image numbers for
  // "place" still count the assignment's pages only.
  const frameBlocks = [];
  (Array.isArray(body.frames) ? body.frames : []).slice(0, 8).forEach((f) => {
    const b = /^data:image\/(png|jpeg|webp);base64,/.test(String((f && f.url) || '')) ? fileBlock({ url: f.url }) : null;
    if (b && b.type === 'image') { frameBlocks.push({ type: 'text', text: String(f.note || 'Frames from the video.').slice(0, 600) }); frameBlocks.push(b); }
  });
  if (frameBlocks.length) frameBlocks.unshift({ type: 'text', text: 'PICTURES FROM THE VIDEO. These are not pages of the assignment: never use them for "place", and do not count them as images. Each picture is a sheet of small frames from the video with the time of each frame given, so you can see what is on screen at a time a question asks about. The frames are small and a few seconds apart: if a question depends on something too small to see or that falls between frames, say so in that answer and flag it as unsure.' });
  const text = String(body.text || '').slice(0, 90000);
  const one = (body.one && typeof body.one === 'object') ? body.one : null;
  if (!blocks.length && !text.trim() && !one) { res.status(400).json({ source: 'error', error: 'nothing to solve' }); return; }
  const cost = one ? 1 : costOf(body);
  const gate = useKey(req, 'run', cost);
  if (!gate.ok) { res.status(200).json({ source: 'error', kind: gate.out ? 'limit' : 'cost', error: gate.error }); return; }
  const meter = { tokens: 0 };
  const giveBack = () => { refund(req, 'run', cost); };

  const answers = body.answers || {};
  const extra = Object.keys(answers)
    .filter((k) => answers[k] && k !== 'classSaved')
    .map((k) => k + ': ' + String(answers[k]).slice(0, 6000));
  const options = (body.options && typeof body.options === 'object') ? Object.keys(body.options).slice(0, 8).map((k) => String(k).slice(0, 30) + ': ' + String(body.options[k]).slice(0, 60)) : [];
  const voice = String(body.voice || '').trim().slice(0, 6000);
  const picked = Array.isArray(body.picked) && body.picked.length ? body.picked : null;

  const info = Array.isArray(body.fileInfo) ? body.fileInfo : [];
  const fileLines = info.map((f) => 'File ' + f.n + ': "' + String(f.name || '').slice(0, 120) + '"' +
    (f.pages ? ' (image' + (f.pages[1] > f.pages[0] ? 's ' + f.pages[0] + ' to ' + f.pages[1] : ' ' + f.pages[0]) + ')' : ' (given as text)') +
    (f.role === 'reference' ? ' : REFERENCE ONLY. Read it and use what it says, but do not list or answer its questions.' : ' : ASSIGNMENT. Complete it.'));
  const brief = [
    'Subject tab the student picked: ' + (body.tab || 'auto') + '.',
    fileLines.length ? 'The files:\n' + fileLines.join('\n') : '',
    body.more ? 'Other work from this student was already completed. Only answer the questions in the files marked ASSIGNMENT.' : '',
    classText(body.cls),
    gradeText(body.grade),
    (!body.cls && Array.isArray(body.classes) && body.classes.length) ? 'The student\'s saved classes. If this assignment belongs to one of them, work it the way that class wants:\n' + body.classes.slice(0, 12).map((c) => '- ' + String((c && c.name) || '').slice(0, 80) + ((c && Array.isArray(c.rules) && c.rules.filter(Boolean).length) ? ': ' + c.rules.filter(Boolean).map((r) => String(r).slice(0, 300)).join('; ') : '')).join('\n') : '',
    one ? [
      'ONE QUESTION IS BEING DONE AGAIN. The whole assignment is attached above only so you can understand it. Do not answer the other questions.',
      'The question (number ' + String(one.number || '').slice(0, 12) + '), as badgerbox read it: ' + String(one.text || '').slice(0, 3000),
      one.answer ? 'The answer given before (it may be wrong): ' + String(one.answer).slice(0, 2000) : '',
      one.note ? 'The student now says: "' + String(one.note).slice(0, 3000) + '". This may be the question typed out in full, a correction to how it was read, a missing detail, or how they want it done. Work out which from the assignment and the conversation, and use it. If it is short or vague, read it against the assignment. Never reply that nothing was attached.' : 'Work it out again from scratch, reading the assignment carefully. If the earlier answer was right, you may reach it again.',
      one.chat ? 'The conversation about this assignment so far:\n' + String(one.chat).slice(0, 6000) : '',
      'Return exactly one question in "questions": this one, with "text" as the question should read, and the same "number".'
    ].filter(Boolean).join('\n') : (picked ? 'Only do these question numbers: ' + picked.join(', ') + '.' : 'Do every question.'),
    options.length ? 'What the student picked for this run: ' + options.join('; ') + '.' : '',
    extra.length ? 'Extra context the student gave:\n' + extra.join('\n') : '',
    voice ? 'A sample of the student\'s own writing (for their voice only, never copy from it):\n' + voice : '',
    text ? 'The student typed:\n' + text : '',
    body.context ? 'Context that came with the assignment (a teacher\'s instructions, a video transcript). Use it; the questions may be about it:\n' + String(body.context).slice(0, 60000) : ''
  ].filter(Boolean).join('\n\n');

  const runModel = modelFor(body.grade);
  try {
    const solved = await callJson({
      system: SOLVE_SYSTEM + skillText(body.tab, voiceOff(body), voiceOn(body)),
      content: blocks.concat(frameBlocks, [{ type: 'text', text: brief }]),
      maxTokens: 16000,
      meter, model: runModel
    });
    const qs = (Array.isArray(solved.questions) ? solved.questions : []).slice(0, one ? 1 : 200);
    if (!qs.length) { giveBack(); res.status(200).json({ source: 'error', kind: 'empty', refunded: true, error: 'I couldn\'t find any questions in that. try a closer screenshot of the questions, or type them out.' }); return; }

    let checks = [];
    try {
      const list = qs.map((q) => '#' + q.number + ': ' + q.text + '\nanswer given: ' + q.answer).join('\n\n');
      const checked = await callJson({
        system: CHECK_SYSTEM,
        content: [{ type: 'text', text: classText(body.cls) + '\n\n' + list }],
        maxTokens: 6000, model: runModel,
        meter
      });
      checks = Array.isArray(checked.checks) ? checked.checks : [];
    } catch (err) {
      checks = [];
    }

    const questions = qs.map((q, i) => {
      const c = checks.find((x) => String(x.number) === String(q.number)) || checks[i] || null;
      const agree = !!(c && c.agree);
      const flag = q.unclear || (c && !c.agree ? (c.note || 'the second way gave a different answer') : (!c ? 'the check pass did not finish, so this answer is unchecked' : null));
      const wr = (q.written && typeof q.written === 'object' && String(q.written.said || '').trim()) ? { kind: q.written.kind === 'example' ? 'example' : 'student', said: String(q.written.said).slice(0, 300), right: q.written.kind === 'example' ? true : !!q.written.right } : null;
      if (wr) { q.place = null; q.anchor = null; }
      return {
        number: q.number || i + 1,
        written: wr,
        text: String(q.text || ''),
        ans: String(q.answer || ''),
        steps: (q.steps || []).slice(0, 6).map((s) => ({ text: String(s.text || ''), result: String(s.result || ''), why: String(s.why || '') })),
        check: c ? String(c.check || '') : '',
        file: Number(q.file) || null,
        figure: (q.figure && typeof q.figure === 'object' && q.figure.type) ? q.figure : null,
        anchor: (q.anchor && typeof q.anchor === 'object') ? { p: Number(q.anchor.p) || null, slide: Number(q.anchor.slide) || null } : null,
        place: (q.place && isFinite(Number(q.place.x)) && isFinite(Number(q.place.y))) ? { page: Number(q.place.page) || 1, x: Math.min(1, Math.max(0, Number(q.place.x))), y: Math.min(1, Math.max(0, Number(q.place.y))), w: Math.min(1, Math.max(0.1, Number(q.place.w) || 0.5)) } : null,
        sure: agree && !q.unclear,
        flag: flag ? String(flag) : null
      };
    });

    // settle up: a run is worth about RUN_TOKENS tokens. Charge more only when the work was clearly bigger.
    const RUN_TOKENS = Number(process.env.BADGERBOX_RUN_TOKENS) || 20000;
    const real = meter.tokens ? Math.ceil(meter.tokens / RUN_TOKENS) : cost;
    const extra = real > cost ? charge(req, 'run', real - cost) : 0;
    if (req.socket && req.socket.destroyed) { giveBack(); return; }
    res.status(200).json({
      source: 'model',
      cost: cost + extra,
      subject: solved.subject || body.tab || 'homework',
      level: solved.level || 'medium',
      title: solved.title || '',
      modelLabel: runModel, grade: gradeOf(body.grade),
      limit: { used: gate.limit.used + extra, limit: gate.limit.limit, kind: 'run' },
      questions
    });
  } catch (err) {
    giveBack();
    res.status(200).json({ source: 'error', kind: 'failed', refunded: true, error: String(err && err.message || err) });
  }
}
