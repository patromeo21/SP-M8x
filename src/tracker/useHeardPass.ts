import { useEffect, useRef, useState } from 'react';
import type { PassStart } from './lanePass';
import { trackerEngine } from './trackerEngine';

export interface HeardPass { start: PassStart | null; fill: boolean }
const STOPPED: HeardPass = { start: null, fill: false };

/** The pass `trackIndex` is heard in while `active`, and whether FILL is held. While `held` (a finger on the lane) it stands still. */
export function useHeardPass(trackIndex: number, active: boolean, held: boolean): HeardPass {
  const [heard, setHeard] = useState(STOPPED);
  const holding = useRef(held);
  holding.current = held;
  useEffect(() => {
    if (!active) { setHeard(STOPPED); return; }
    if (held) return;
    const look = () => {
      if (holding.current) return;
      const next = { start: trackerEngine.heardPass(trackIndex), fill: trackerEngine.isFillActive };
      setHeard((last) => (last.start === next.start && last.fill === next.fill ? last : next));
    };
    look();
    return trackerEngine.subscribePasses(look);
  }, [trackIndex, active, held]);
  return heard;
}
