// PDF content-stream lexer, rewriter and resource-use analysis.
//
// Works on bytes as a latin1 string so binary data (inline images, strings) round-trips.

export type Operand =
  | { t: 'num'; raw: string }
  | { t: 'name'; raw: string; value: string }
  | { t: 'str'; raw: string }
  | { t: 'kw'; raw: string } // true/false/null
  | { t: 'arr'; raw: string; items: Operand[] }
  | { t: 'dict'; raw: string; entries: Map<string, Operand> };

export type Op = { op: string; operands: Operand[]; raw?: string };

const WS = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);
const DELIM = new Set('()<>[]{}/%'.split('').map((c) => c.charCodeAt(0)));

export function bytesToLatin1(b: Uint8Array): string {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < b.length; i += CH) s += String.fromCharCode.apply(null, Array.from(b.subarray(i, i + CH)));
  return s;
}

export function latin1ToBytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

export class ContentSyntaxError extends Error {}

class Lexer {
  i = 0;
  constructor(readonly s: string) {}

  skipWs(): void {
    const s = this.s;
    while (this.i < s.length) {
      const c = s.charCodeAt(this.i);
      if (WS.has(c)) this.i++;
      else if (c === 0x25 /* % */) {
        while (this.i < s.length && s[this.i] !== '\n' && s[this.i] !== '\r') this.i++;
      } else break;
    }
  }

  /** Returns an operand, an operator name (string), or null at end. */
  next(): Operand | { t: 'op'; raw: string } | { t: 'close'; raw: string } | null {
    this.skipWs();
    const s = this.s;
    if (this.i >= s.length) return null;
    const start = this.i;
    const c = s[this.i];
    if (c === '/') {
      this.i++;
      while (this.i < s.length && !WS.has(s.charCodeAt(this.i)) && !DELIM.has(s.charCodeAt(this.i))) this.i++;
      const raw = s.slice(start, this.i);
      const value = raw.slice(1).replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
      return { t: 'name', raw, value };
    }
    if (c === '(') {
      let depth = 0;
      while (this.i < s.length) {
        const ch = s[this.i];
        if (ch === '\\') { this.i += 2; continue; }
        if (ch === '(') depth++;
        else if (ch === ')') { depth--; if (depth === 0) { this.i++; break; } }
        this.i++;
      }
      if (depth !== 0) throw new ContentSyntaxError('unterminated string');
      return { t: 'str', raw: s.slice(start, this.i) };
    }
    if (c === '<' && s[this.i + 1] === '<') {
      this.i += 2;
      const entries = new Map<string, Operand>();
      for (;;) {
        this.skipWs();
        if (s.startsWith('>>', this.i)) { this.i += 2; break; }
        const k = this.next();
        if (!k || k.t !== 'name') throw new ContentSyntaxError('bad dict key');
        const v = this.next();
        if (!v || v.t === 'op' || v.t === 'close') throw new ContentSyntaxError('bad dict value');
        entries.set(k.value, v);
      }
      return { t: 'dict', raw: s.slice(start, this.i), entries };
    }
    if (c === '<') {
      const end = s.indexOf('>', this.i);
      if (end < 0) throw new ContentSyntaxError('unterminated hex string');
      this.i = end + 1;
      return { t: 'str', raw: s.slice(start, this.i) };
    }
    if (c === '[') {
      this.i++;
      const items: Operand[] = [];
      for (;;) {
        const tok = this.next();
        if (!tok) throw new ContentSyntaxError('unterminated array');
        if (tok.t === 'close' && tok.raw === ']') break;
        if (tok.t === 'op' || tok.t === 'close') throw new ContentSyntaxError('operator in array');
        items.push(tok);
      }
      return { t: 'arr', raw: s.slice(start, this.i), items };
    }
    if (c === ']' || c === '>' || c === '}' || c === ')' || c === '{') {
      this.i++;
      if (c === ']') return { t: 'close', raw: c };
      throw new ContentSyntaxError(`unexpected '${c}'`);
    }
    while (this.i < s.length && !WS.has(s.charCodeAt(this.i)) && !DELIM.has(s.charCodeAt(this.i))) this.i++;
    const raw = s.slice(start, this.i);
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(raw)) return { t: 'num', raw };
    if (raw === 'true' || raw === 'false' || raw === 'null') return { t: 'kw', raw };
    return { t: 'op', raw };
  }

  /** After the `ID` operator: read inline image data up to `EI`. Returns end index after EI. */
  readInlineImageData(dict: Map<string, Operand>): number {
    const s = this.s;
    let p = this.i + 1; // single whitespace after ID
    const lenOp = dict.get('L') ?? dict.get('Length');
    if (lenOp && lenOp.t === 'num') {
      p += Number(lenOp.raw);
      const m = /^\s*EI(?=[\s]|$)/.exec(s.slice(p, p + 64));
      if (m) return p + m[0].length;
    }
    // Scan for whitespace + EI + (whitespace | end), followed by something that looks like content.
    for (let q = this.i + 1; q < s.length - 1; q++) {
      if (s[q] === 'E' && s[q + 1] === 'I' && WS.has(s.charCodeAt(q - 1)) && (q + 2 >= s.length || WS.has(s.charCodeAt(q + 2)))) {
        const after = s.slice(q + 2, q + 40);
        // Reject if the following bytes are clearly binary (non-printable), as pdf.js does.
        if (/^[\s]*([\x20-\x7e\s]*)$/.test(after) || after.length === 0) return q + 2;
      }
    }
    throw new ContentSyntaxError('unterminated inline image');
  }
}

export function parseContent(src: Uint8Array | string): Op[] {
  const s = typeof src === 'string' ? src : bytesToLatin1(src);
  const lx = new Lexer(s);
  const ops: Op[] = [];
  let operands: Operand[] = [];
  for (;;) {
    const tok = lx.next();
    if (!tok) break;
    if (tok.t === 'close') throw new ContentSyntaxError('unexpected ]');
    if (tok.t !== 'op') { operands.push(tok); continue; }
    if (tok.raw === 'BI') {
      const start = lx.i - 2;
      const dict = new Map<string, Operand>();
      for (;;) {
        const k = lx.next();
        if (!k) throw new ContentSyntaxError('unterminated BI');
        if (k.t === 'op' && k.raw === 'ID') break;
        if (k.t !== 'name') throw new ContentSyntaxError('bad inline image key');
        const v = lx.next();
        if (!v || v.t === 'op' || v.t === 'close') throw new ContentSyntaxError('bad inline image value');
        dict.set(k.value, v);
      }
      const end = lx.readInlineImageData(dict);
      lx.i = end;
      ops.push({ op: 'BI', operands: [{ t: 'dict', raw: '', entries: dict }], raw: s.slice(start, end) });
      operands = [];
      continue;
    }
    ops.push({ op: tok.raw, operands });
    operands = [];
  }
  return ops;
}

export function serialize(ops: Op[]): Uint8Array {
  const parts: string[] = [];
  for (const o of ops) {
    if (o.raw !== undefined) parts.push(o.raw);
    else parts.push(o.operands.length ? o.operands.map((x) => x.raw).join(' ') + ' ' + o.op : o.op);
  }
  return latin1ToBytes(parts.join('\n') + '\n');
}

export type ResourceUse = Record<'Font' | 'XObject' | 'ExtGState' | 'ColorSpace' | 'Pattern' | 'Shading' | 'Properties', Set<string>>;

const DEVICE_CS = new Set(['DeviceGray', 'DeviceRGB', 'DeviceCMYK', 'Pattern', 'G', 'RGB', 'CMYK', 'I', 'Indexed']);

export function emptyUse(): ResourceUse {
  return { Font: new Set(), XObject: new Set(), ExtGState: new Set(), ColorSpace: new Set(), Pattern: new Set(), Shading: new Set(), Properties: new Set() };
}

export function resourceUse(ops: Op[], into: ResourceUse = emptyUse()): ResourceUse {
  const nameAt = (o: Op, i: number) => {
    const x = o.operands[i];
    return x && x.t === 'name' ? x.value : undefined;
  };
  for (const o of ops) {
    let n: string | undefined;
    switch (o.op) {
      case 'Tf': if ((n = nameAt(o, 0))) into.Font.add(n); break;
      case 'Do': if ((n = nameAt(o, 0))) into.XObject.add(n); break;
      case 'gs': if ((n = nameAt(o, 0))) into.ExtGState.add(n); break;
      case 'cs': case 'CS': if ((n = nameAt(o, 0)) && !DEVICE_CS.has(n)) into.ColorSpace.add(n); break;
      case 'scn': case 'SCN': if ((n = nameAt(o, o.operands.length - 1))) into.Pattern.add(n); break;
      case 'sh': if ((n = nameAt(o, 0))) into.Shading.add(n); break;
      case 'BDC': case 'DP': if ((n = nameAt(o, 1))) into.Properties.add(n); break;
      case 'BI': {
        const d = (o.operands[0] as Extract<Operand, { t: 'dict' }>).entries;
        const cs = d.get('CS') ?? d.get('ColorSpace');
        if (cs && cs.t === 'name' && !DEVICE_CS.has(cs.value)) into.ColorSpace.add(cs.value);
        break;
      }
    }
  }
  return into;
}

const FILL_PAINT = new Set(['f', 'F', 'f*', 'B', 'B*', 'b', 'b*', 'Do', 'BI', 'Tj', 'TJ', "'", '"']);
const STROKE_PAINT = new Set(['S', 's', 'B', 'B*', 'b', 'b*', 'Do', 'BI', 'Tj', 'TJ', "'", '"']);
const FILL_COLOUR = new Set(['g', 'rg', 'k', 'cs', 'sc', 'scn']);
const STROKE_COLOUR = new Set(['G', 'RG', 'K', 'CS', 'SC', 'SCN']);

/**
 * Remove operators that select a pattern (`/P scn`) or a soft mask (`/G gs`) nothing is then
 * painted with. Redaction removes a fully covered shape or image but leaves these behind, and
 * they would keep the pattern's picture or the mask's image in the file. Drawing is unchanged:
 * an operator is dropped only when no painting operator runs while it is in force (until its
 * state is restored, or, for a pattern, until another colour replaces it).
 */
export function dropUnusedPaint(ops: Op[], isSoftMask: (gsName: string) => boolean): Op[] {
  const unused = new Set<Op>();
  type State = { fill: Op | null; stroke: Op | null; masks: Op[] };
  let st: State = { fill: null, stroke: null, masks: [] };
  const stack: State[] = [];
  for (const o of ops) {
    const last = o.operands[o.operands.length - 1];
    if (o.op === 'q') { stack.push(st); st = { ...st }; continue; }
    if (o.op === 'Q') { st = stack.pop() ?? st; continue; }
    if (FILL_COLOUR.has(o.op)) {
      st.fill = o.op === 'scn' && last?.t === 'name' ? o : null;
      if (st.fill) unused.add(o);
    } else if (STROKE_COLOUR.has(o.op)) {
      st.stroke = o.op === 'SCN' && last?.t === 'name' ? o : null;
      if (st.stroke) unused.add(o);
    } else if (o.op === 'gs') {
      if (last?.t === 'name' && isSoftMask(last.value)) { st.masks = [...st.masks, o]; unused.add(o); }
    } else {
      const fill = FILL_PAINT.has(o.op), stroke = STROKE_PAINT.has(o.op);
      if (fill && st.fill) unused.delete(st.fill);
      if (stroke && st.stroke) unused.delete(st.stroke);
      if (fill || stroke || o.op === 'sh') for (const m of st.masks) unused.delete(m);
    }
  }
  return unused.size ? ops.filter((o) => !unused.has(o)) : ops;
}

const PATH_CONSTRUCT = new Set(['m', 'l', 'c', 'v', 'y', 'h', 're']);
const PATH_PAINT = new Set(['S', 's', 'f', 'F', 'f*', 'B', 'B*', 'b', 'b*', 'n']);
const CLIP = new Set(['W', 'W*']);

/**
 * Remove content inside hidden optional-content sections and strip marked-content property
 * lists (BDC → BMC, DP → MP), which can carry ActualText/Alt strings.
 *
 * Inside a hidden section only painting is removed (text showing, path painting, images,
 * shadings, XObjects); graphics-state and clipping operators are kept so state stays balanced.
 */
export function rewriteMarkedContent(
  ops: Op[],
  isHiddenProperty: (name: string | null, inlineDict: Map<string, Operand> | null) => boolean,
  isHiddenXObject: (name: string) => boolean,
): { ops: Op[]; removed: number } {
  const out: Op[] = [];
  const stack: boolean[] = [];
  let removed = 0;
  const hidden = () => stack.length > 0 && stack[stack.length - 1];
  let pathBuf: Op[] = [];
  for (const o of ops) {
    if (PATH_CONSTRUCT.has(o.op) || CLIP.has(o.op)) { pathBuf.push(o); continue; }
    if (PATH_PAINT.has(o.op)) {
      const group = [...pathBuf, o];
      pathBuf = [];
      if (hidden() && o.op !== 'n') {
        // keep any clip in the group, drop the paint
        if (group.some((g) => CLIP.has(g.op))) out.push(...group.slice(0, -1), { op: 'n', operands: [] });
        removed++;
      } else out.push(...group);
      continue;
    }
    if (pathBuf.length) { out.push(...pathBuf); pathBuf = []; }
    switch (o.op) {
      case 'BMC': stack.push(hidden()); out.push(o); continue;
      case 'BDC': {
        const tag = o.operands[0];
        const prop = o.operands[1];
        let h = hidden();
        if (tag && tag.t === 'name' && tag.value === 'OC') {
          h = h || isHiddenProperty(prop && prop.t === 'name' ? prop.value : null, prop && prop.t === 'dict' ? prop.entries : null);
        }
        stack.push(h);
        out.push({ op: 'BMC', operands: tag ? [tag] : [{ t: 'name', raw: '/Span', value: 'Span' }] });
        continue;
      }
      case 'EMC': if (stack.length) stack.pop(); out.push(o); continue;
      case 'DP': out.push({ op: 'MP', operands: o.operands.slice(0, 1) }); continue;
    }
    if (o.op === 'Do') {
      const n = o.operands[0];
      if (hidden() || (n && n.t === 'name' && isHiddenXObject(n.value))) { removed++; continue; }
    }
    if (hidden()) {
      if (o.op === 'Tj' || o.op === 'TJ' || o.op === 'sh' || o.op === 'BI') { removed++; continue; }
      if (o.op === "'") { out.push({ op: 'T*', operands: [] }); removed++; continue; }
      if (o.op === '"') {
        out.push({ op: 'Tw', operands: [o.operands[0]] }, { op: 'Tc', operands: [o.operands[1]] }, { op: 'T*', operands: [] });
        removed++;
        continue;
      }
    }
    out.push(o);
  }
  out.push(...pathBuf);
  return { ops: out, removed };
}

/** Operators allowed in a Maximum-mode page content stream (§7.6). */
export const IMAGE_ONLY_OPS = new Set(['q', 'cm', 'Do', 'Q']);
