function noteToSemitoneOffset(note: string): number {
  const trimmed = note.trim().toUpperCase();
  if (!trimmed || trimmed === '---' || trimmed === 'OFF') return 0;
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric)) {
    const rounded = Math.round(numeric);
    // Treat 49..127 as MIDI note numbers relative to C4 (60); keep -48..48 as semitone offsets.
    return rounded > 48 && rounded <= 127 ? rounded - 60 : rounded;
  }
  const match = /^([A-G][#B]?)(-?\d+)$/.exec(trimmed);
  if (!match) return 0;
  const pitchClass = NOTE_SEMITONES[match[1]];
  const octave = Number(match[2]);
  if (pitchClass === undefined || !Number.isFinite(octave)) return 0;
  return (octave - 4) * 12 + pitchClass;
}
