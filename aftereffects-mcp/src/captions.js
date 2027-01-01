// Subtitle parsing for add_captions: SRT or WebVTT text in, [{ start, end, text }] out.

const TIME = /(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/;

function seconds(stamp) {
  const m = TIME.exec(stamp);
  if (!m) throw new Error(`Bad caption time "${stamp}"`);
  const [, h = '0', min, s, frac] = m;
  return Number(h) * 3600 + Number(min) * 60 + Number(s) + Number(frac.padEnd(3, '0')) / 1000;
}

// Parses SRT or VTT. Cue numbers, the WEBVTT header, NOTE/STYLE blocks, cue settings
// and simple markup tags (<i>, <b>, <v Speaker>, {\an8}) are dropped.
export function parseSubtitles(text) {
  const blocks = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n{2,}/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l.trim() !== '');
    const at = lines.findIndex((l) => l.includes('-->'));
    if (at < 0) continue;
    const [from, to] = lines[at].split('-->');
    const body = lines.slice(at + 1)
      .map((l) => l.replace(/<[^>]+>/g, '').replace(/\{\\[^}]*\}/g, '').trim())
      .filter(Boolean)
      .join('\n');
    if (!body) continue;
    cues.push({ start: seconds(from.trim()), end: seconds(to.trim().split(/\s+/)[0]), text: body });
  }
  if (!cues.length) throw new Error('No captions found. Pass SRT or WebVTT text (cues like "00:00:01,000 --> 00:00:03,000").');
  return cues.sort((a, b) => a.start - b.start);
}

// Re-wraps a caption greedily so no line is longer than maxChars (words are never split).
export function wrapCaption(text, maxChars) {
  if (!maxChars) return text;
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > maxChars) { lines.push(line); line = word; } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines.join('\n');
}
