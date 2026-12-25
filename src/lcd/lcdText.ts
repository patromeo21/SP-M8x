import { BIG_GLYPHS, SMALL_GLYPHS } from './lcdGlyphs';

/** The LCD is laid out on 512 x 276 dots and drawn at twice that (SHARP, owner 2026-12-23). */
export const DOTS_W = 512;
export const DOTS_H = 276;
export const K = 2;

export const LCD_COLORS = {
  label: '#6272A4', text: '#F8F8F2', value: '#F1FA8C', purple: '#BD93F9', orange: '#FFB86C', cyan: '#8BE9FD', line: '#44475A', red: '#FF5555', black: '#000',
} as const;

type Ctx = CanvasRenderingContext2D;
interface BigGlyph { advance: number; left: number; top: number; width: number; rows: string[] }

const small = new Map<string, number[]>();
for (const glyph of SMALL_GLYPHS.split(' ')) {
  small.set(glyph[0] === '_' ? ' ' : glyph[0], [...glyph.slice(1)].map((row) => parseInt(row, 36)));
}
const big = new Map<string, BigGlyph>();
for (const glyph of BIG_GLYPHS.split('|')) {
  const [advance, left, top, width, rows] = glyph.slice(2).split(',');
  big.set(glyph[0], { advance: +advance, left: +left, top: +top, width: +width, rows: rows.split(' ') });
}

export function box(g: Ctx, color: string, x: number, y: number, w: number, h: number): void {
  g.fillStyle = color;
  g.fillRect(x * K, y * K, w * K, h * K);
}

const smallStep = (size: number): number => 5 * size + 1 + (size > 1 ? 3 : 2);
export const smallWidth = (text: string, size = 2): number => text.length * smallStep(size) - (size > 1 ? 3 : 2);

/** 5 x 7 lettering; unknown characters leave a gap. `right`: x is the right edge. */
export function drawSmall(g: Ctx, x: number, y: number, text: string, color: string, size: 1 | 2 = 2, right = false): void {
  let left = right ? x - smallWidth(text, size) : x;
  g.fillStyle = color;
  for (const char of text.toUpperCase()) {
    (small.get(char) ?? []).forEach((row, j) => {
      for (let bit = 0; bit < 5; bit++) {
        if ((row >> (4 - bit)) & 1) g.fillRect((left + bit * size) * K, (y + j * size) * K, (size + 1) * K, size * K);
      }
    });
    left += smallStep(size);
  }
}

const BIG_SCALE = { value: 1, pad: 88 / 34 } as const;

/** The big block letters: values (centred on x) and the pad name (right edge at x). */
export function drawBig(g: Ctx, x: number, y: number, text: string, color: string, size: keyof typeof BIG_SCALE): void {
  const scale = BIG_SCALE[size];
  const at = (value: number) => Math.round(value * scale);
  const glyphs = [...text].map((char) => big.get(char)).filter((glyph): glyph is BigGlyph => Boolean(glyph));
  const width = glyphs.reduce((sum, glyph) => sum + at(glyph.advance), 0);
  let left = Math.round(size === 'pad' ? x - width + 5 : x - width / 2);
  g.fillStyle = color;
  for (const glyph of glyphs) {
    let top = glyph.top;
    for (const row of glyph.rows) {
      const bits = parseInt(row.slice(0, -1), 16);
      const height = parseInt(row.slice(-1), 36);
      let start = -1;
      for (let i = 0; i <= glyph.width; i++) {
        const lit = i < glyph.width && ((bits >> (glyph.width - 1 - i)) & 1) === 1;
        if (lit && start < 0) start = i;
        if (!lit && start >= 0) {
          g.fillRect((left + at(glyph.left + start)) * K, (y + at(top)) * K,
            (at(glyph.left + i) - at(glyph.left + start)) * K, (at(top + height) - at(top)) * K);
          start = -1;
        }
      }
      top += height;
    }
    left += at(glyph.advance);
  }
}

export function dottedLine(g: Ctx, y: number): void {
  for (let x = 0; x < DOTS_W; x += 2) box(g, LCD_COLORS.line, x, y, 1, 1);
}
