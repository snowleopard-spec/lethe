// MuPDF TJ-shift workaround (src/pdf/tj.ts).
import { test, expect } from 'vitest';
import { decodeString, splitTJ } from '../../src/pdf/tj';
import { parseContent, serialize, bytesToLatin1 } from '../../src/pdf/content';

const rewrite = (src: string, len: (f: string) => 1 | 2 | null = () => 1) => bytesToLatin1(serialize(splitTJ(parseContent(src), len).ops)).trim().split('\n').join(' ');

test('decodeString: literal escapes, octal, line continuation and hex', () => {
  expect(decodeString('(a\\(b\\)c\\\\)')).toBe('a(b)c\\');
  expect(decodeString('(\\101\\0611\\n)')).toBe('A11\n');
  expect(decodeString('(ab\\\ncd)')).toBe('abcd');
  expect(decodeString('<41 42 4>')).toBe('AB@');
});

test('TJ becomes one Tj per byte, numbers stay as [n] TJ', () => {
  expect(rewrite('BT /F1 12 Tf [(ab) -20 (c)] TJ ET')).toBe('BT /F1 12 Tf <61> Tj <62> Tj [-20] TJ <63> Tj ET');
});

test('two-byte fonts split per code; unknown code lengths are left alone', () => {
  const len = (f: string) => (f === 'F2' ? 2 : f === 'F3' ? null : 1);
  expect(rewrite('BT /F2 12 Tf [<00410042>] TJ ET', len)).toBe('BT /F2 12 Tf <0041> Tj <0042> Tj ET');
  expect(rewrite('BT /F3 12 Tf [<00410042>] TJ ET', len)).toBe('BT /F3 12 Tf [<00410042>] TJ ET');
});

test('the font follows q/Q', () => {
  const len = (f: string) => (f === 'F2' ? 2 : f === 'F3' ? null : 1);
  expect(rewrite('BT /F2 1 Tf q /F3 1 Tf Q [<00410042>] TJ ET', len)).toBe('BT /F2 1 Tf q /F3 1 Tf Q <0041> Tj <0042> Tj ET');
});

test('Tj, quote operators and everything else pass through unchanged', () => {
  expect(rewrite("BT /F1 1 Tf (ab) Tj (c) ' 1 2 (d) \" ET")).toBe("BT /F1 1 Tf (ab) Tj (c) ' 1 2 (d) \" ET");
});
