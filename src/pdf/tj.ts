// Workaround for two MuPDF 1.28.6 redaction bugs (NOTES.md, "TJ shift"). When glyphs
// are removed from a TJ array, MuPDF puts a spacing number in their place that is
// (1) short by the width of the last removed glyph when more glyphs follow in the same
// string, and (2) scaled by the square of the horizontal scaling (Tz). Either way the
// rest of the line moves, and check E (rightly) refuses the file. Glyphs shown with Tj
// are removed correctly. So before redacting, every TJ is rewritten as one Tj per
// character code, with each spacing number as its own `[n] TJ` (no glyphs, so MuPDF
// leaves it alone): `[(ab) -20 (c)] TJ` becomes `<61> Tj <62> Tj [-20] TJ <63> Tj`.
// Tj and TJ advance the text position the same way, so the page renders identically.

import type { Op } from './content';

/** The bytes of a PDF string operand, as a latin1 string (one char per byte). */
export function decodeString(raw: string): string {
  if (raw.startsWith('<')) {
    let hex = raw.slice(1, -1).replace(/[^0-9a-fA-F]/g, '');
    if (hex.length % 2) hex += '0';
    let out = '';
    for (let i = 0; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
    return out;
  }
  const s = raw.slice(1, -1);
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\r') { // an unescaped end of line in a literal string is one \n
      out += '\n';
      if (s[i + 1] === '\n') i++;
      continue;
    }
    if (c !== '\\') { out += c; continue; }
    const n = s[++i];
    if (n === undefined) break;
    if (n >= '0' && n <= '7') {
      let oct = n;
      while (oct.length < 3 && s[i + 1] >= '0' && s[i + 1] <= '7') oct += s[++i];
      out += String.fromCharCode(parseInt(oct, 8) & 0xff);
    } else if (n === '\r') { if (s[i + 1] === '\n') i++; } // line continuation
    else if (n === '\n') { /* line continuation */ }
    else out += ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' } as Record<string, string>)[n] ?? n;
  }
  return out;
}

const hex = (bytes: string) => '<' + [...bytes].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('') + '>';

/**
 * Rewrite every TJ as one Tj per character code (see above). `codeLength(font)` gives the
 * code length in bytes for the current font resource name, or null when it isn't fixed
 * (then that TJ is left as it is). Returns the new ops and how many TJ were rewritten.
 */
export function splitTJ(ops: Op[], codeLength: (font: string) => 1 | 2 | null): { ops: Op[]; changed: number } {
  let font = '';
  const stack: string[] = [];
  let changed = 0;
  const out: Op[] = [];
  for (const o of ops) {
    if (o.op === 'q') stack.push(font);
    else if (o.op === 'Q') font = stack.pop() ?? font;
    else if (o.op === 'Tf' && o.operands[0]?.t === 'name') font = o.operands[0].value;
    const n = o.op === 'TJ' && o.operands[0]?.t === 'arr' ? codeLength(font) : null;
    if (!n || o.operands[0]?.t !== 'arr') { out.push(o); continue; }
    changed++;
    for (const it of o.operands[0].items) {
      if (it.t === 'num') {
        out.push({ op: 'TJ', operands: [{ t: 'arr', raw: `[${it.raw}]`, items: [it] }] });
      } else if (it.t === 'str') {
        const bytes = decodeString(it.raw);
        for (let i = 0; i < bytes.length; i += n) out.push({ op: 'Tj', operands: [{ t: 'str', raw: hex(bytes.slice(i, i + n)) }] });
      }
    }
  }
  return { ops: out, changed };
}
