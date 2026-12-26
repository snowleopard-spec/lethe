import { describe, it, expect } from 'vitest';
import { parseContent, serialize, resourceUse, rewriteMarkedContent, dropUnusedPaint, bytesToLatin1 } from '../../src/pdf/content';
import { stripJpegMetadata, jpegHasForbiddenSegments } from '../../src/pdf/jpeg';

describe('content lexer', () => {
  it('parses operators, strings with escapes, arrays, dicts and inline images', () => {
    const src = 'q 1 0 0 1 0 0 cm BT /F1 12 Tf (a\\)b (c)) Tj [(x) -20 <4142>] TJ ET /Span <</ActualText (S)>> BDC EMC BI /W 2 /H 1 /CS /G /BPC 8 ID \x00\xff EI Q';
    const ops = parseContent(src);
    expect(ops.map((o) => o.op)).toEqual(['q', 'cm', 'BT', 'Tf', 'Tj', 'TJ', 'ET', 'BDC', 'EMC', 'BI', 'Q']);
    expect(bytesToLatin1(serialize(ops))).toContain('BI /W 2 /H 1 /CS /G /BPC 8 ID \x00\xff EI');
  });
  it('finds used resources', () => {
    const u = resourceUse(parseContent('/GS0 gs /CS0 cs /P0 scn BT /F1 9 Tf ET /Im0 Do /Sh0 sh /OC /oc1 BDC EMC'));
    expect([...u.Font]).toEqual(['F1']);
    expect([...u.XObject]).toEqual(['Im0']);
    expect([...u.ExtGState]).toEqual(['GS0']);
    expect([...u.Pattern]).toEqual(['P0']);
    expect([...u.Shading]).toEqual(['Sh0']);
    expect([...u.Properties]).toEqual(['oc1']);
  });
  it('drops painting inside hidden optional content and strips property lists', () => {
    const ops = parseContent('BT (keep) Tj ET /OC /off BDC BT (gone) Tj ET 0 0 5 5 re f /X Do EMC /Span <</ActualText (secret)>> BDC (vis) Tj EMC /Hid Do');
    const r = rewriteMarkedContent(ops, (n) => n === 'off', (n) => n === 'Hid');
    const out = bytesToLatin1(serialize(r.ops));
    expect(out).toContain('(keep) Tj');
    expect(out).toContain('(vis) Tj');
    expect(out).not.toContain('gone');
    expect(out).not.toContain('secret');
    expect(out).not.toContain('/X Do');
    expect(out).not.toContain('/Hid Do');
    expect(out).not.toContain('BDC');
  });
});

describe('JPEG metadata', () => {
  const seg = (m: number, body: number[]) => [0xff, m, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body];
  const jpeg = new Uint8Array([0xff, 0xd8, ...seg(0xe0, [1, 2]), ...seg(0xe1, [83, 69, 67]), ...seg(0xed, [9]), ...seg(0xfe, [7]), ...seg(0xdb, [0]), 0xff, 0xda, 0, 2, 0xaa, 0xff, 0xd9]);
  it('detects and strips APP1/APP13/COM, keeps APP0 and tables', () => {
    expect(jpegHasForbiddenSegments(jpeg)).toBe(true);
    const out = stripJpegMetadata(jpeg);
    expect(jpegHasForbiddenSegments(out)).toBe(false);
    expect([...out.subarray(0, 8)]).toEqual([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2]);
    expect(out.includes(0xdb)).toBe(true);
    expect(out.length).toBe(jpeg.length - 7 - 5 - 5);
  });
});

describe('dropUnusedPaint', () => {
  const drop = (src: string) => bytesToLatin1(serialize(dropUnusedPaint(parseContent(src), (n) => n === 'Mask'))).trim().replace(/\n/g, ' ');
  it('drops a pattern or soft mask that nothing is painted with', () => {
    expect(drop('q /Pattern cs /P1 scn Q')).toBe('q /Pattern cs Q');
    expect(drop('q /Mask gs 1 0 0 1 5 5 cm Q (a) Tj')).toBe('q 1 0 0 1 5 5 cm Q (a) Tj');
    expect(drop('/P1 scn 1 0 0 rg 0 0 1 1 re f')).toBe('1 0 0 rg 0 0 1 1 re f'); // replaced before use
    expect(drop('/P1 scn 0 0 1 1 re S')).toBe('0 0 1 1 re S'); // a stroke does not use the fill
    expect(drop('/P1 scn 0 0 1 1 re W n')).toBe('0 0 1 1 re W n');
  });
  it('keeps one that is used, also inside a nested q, by a form, or by text', () => {
    for (const src of [
      '/P1 scn 0 0 1 1 re f', '/P1 scn q 0 0 1 1 re f Q', '/P1 scn q 1 g Q 0 0 1 1 re f', '/P1 SCN 0 0 1 1 re S', '/P1 scn /Fm Do',
      '/P1 scn (a) Tj', '/Mask gs /Im Do', '/Mask gs /Sh sh', '/Mask gs /Other gs 0 0 1 1 re S', '/Other gs', '0.5 scn',
    ]) expect(drop(src)).toBe(src);
  });
});
