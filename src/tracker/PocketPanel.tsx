/**
 * POCKET's controls (owner 2026-12-26): the feel of the track on screen, saved with the phrase and heard as it moves.
 * SWING -- follows the groove; a percentage takes the groove's place on this track. LEAN and PUSH read in hex, with
 * the time they stand for beside them; PUSH goes both ways. PULL moves only EUCLID's hits, so it says when there are none. SWING 16THS / 8THS sit on the line below.
 */
import { toHex } from '../components/hex';
import { LcdSlide } from './LcdSlide';
import { feelOffset, POCKET_MOST, SWINGS, type Pocket } from './pocket';

const EVEN = [6, 6];

export function PocketPanel({ trackIndex, sound, pocket, pullable, unitMs, charge, onTrack, onPocket }: {
  trackIndex: number;
  /** The track's sound, as the header names it. */
  sound: string;
  pocket: Pocket;
  /** Whether the track holds hits EUCLID wrote, which PULL can move. */
  pullable: boolean;
  /** One MTT unit at the tempo the beat is felt at, in milliseconds. */
  unitMs: number;
  /** The command in charge of the track's groove; the lane's line shows from where. */
  charge: { code: string; id: number } | null;
  onTrack: (direction: 1 | -1) => void;
  onPocket: (pocket: Pocket, done: boolean) => void;
}) {
  const ms = (units: number) => (units === 0 ? '0 MS' : `${units < 0 ? '-' : '+'}${Math.round(Math.abs(units) * unitMs)} MS`);
  const push = pocket.push ?? 0;
  const pull = pocket.pull ?? 0;
  // The step SWING moves most: the one between two 16ths, or the 8th between two beats.
  const swung = feelOffset({ swing: pocket.swing, eighths: pocket.eighths }, pocket.eighths ? 2 : 1, EVEN, 1);
  return (
    <div className="euclid-panel pocket-panel" role="group" aria-label="POCKET">
      <div className="euclid-slide euclid-pad">
        <button type="button" aria-label="Previous track" onClick={() => onTrack(-1)}>&lt;</button>
        <div className="euclid-value" aria-live="polite"><span>POCKET</span><b>T{trackIndex + 1}</b><em>{sound}</em></div>
        <button type="button" aria-label="Next track" onClick={() => onTrack(1)}>&gt;</button>
      </div>
      <LcdSlide group="POCKET" label="SWING" value={pocket.swing === undefined ? 0 : SWINGS.indexOf(pocket.swing) + 1} min={0} max={SWINGS.length} neutral={0}
        shown={pocket.swing === undefined ? '--' : String(pocket.swing)} note={charge ? `${charge.code} ${toHex(charge.id)}` : pocket.swing === undefined ? 'GROOVE' : ms(swung)} charged={charge !== null}
        onChange={(value, done) => onPocket({ ...pocket, swing: value === 0 ? undefined : SWINGS[value - 1] }, done)} />
      <LcdSlide group="POCKET" label="LEAN" value={pocket.lean ?? 0} min={0} max={POCKET_MOST} neutral={0}
        shown={toHex(pocket.lean ?? 0, 1)} note={ms(pocket.lean ?? 0)} onChange={(lean, done) => onPocket({ ...pocket, lean }, done)} />
      <LcdSlide group="POCKET" label="PUSH" value={push} min={-POCKET_MOST} max={POCKET_MOST} neutral={0}
        shown={`${push < 0 ? '-' : ''}${toHex(Math.abs(push), 1)}`} note={ms(push)} onChange={(next, done) => onPocket({ ...pocket, push: next }, done)} />
      <LcdSlide group="POCKET" label="PULL" value={pull} min={0} max={POCKET_MOST} neutral={0}
        shown={toHex(pull, 1)} note={pullable ? `${Math.round((pull * 100) / POCKET_MOST)}% EVEN` : 'NO EUCLID'} onChange={(next, done) => onPocket({ ...pocket, pull: next }, done)} />
    </div>
  );
}
