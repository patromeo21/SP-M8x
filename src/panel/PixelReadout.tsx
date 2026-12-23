/** The LED number in 5 x 7 pixel digits (Dracula layout, step 4a); the colours come from the theme. */
const GLYPHS: Record<string, readonly string[]> = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  '.': ['0', '0', '0', '0', '0', '0', '1'],
};

export function PixelReadout({ text }: { text: string }) {
  let x = 0;
  const cells: { x: number; y: number }[] = [];
  for (const char of text) {
    const rows = GLYPHS[char];
    if (!rows) continue;
    rows.forEach((row, y) => [...row].forEach((bit, dx) => { if (bit === '1') cells.push({ x: x + dx, y }); }));
    x += rows[0].length + 1;
  }
  const width = Math.max(1, x - 1);
  return (
    <>
      <svg className="led-pixels" viewBox={`0 0 ${width} 7`} width={width * 4} height={28} aria-hidden="true">
        {cells.map((cell) => <rect key={`${cell.x}.${cell.y}`} className={`px${cell.y}`} x={cell.x} y={cell.y} width={0.86} height={0.86} />)}
      </svg>
      <span className="led-text">{text}</span>
    </>
  );
}
