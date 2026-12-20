/**
 * Main panel (CSS stage step 2, owner 2026-12-20): the kept FUSION-8X v5 main view, built a part at a
 * time. Step 2a: the panel face and bays, the red DSEG7 LED (BPM), TAP TEMPO and the jog. The other
 * bays keep their v5 places as empty slots until their part lands (2b-2e); a key is only drawn when
 * it has a function behind it ("no data, no control"), and empty places stay free for keys added later.
 * The panel is drawn at 1080 x 740 and scaled to fit, so every v5 size stays exact.
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import './panel.css';

const PANEL_W = 1080;
const PANEL_H = 740;

const slots = (count: number, key: string) => Array.from({ length: count }, (_, index) => <span key={`${key}${index}`} className="slot" aria-hidden="true" />);

/** BPM as the LED shows it: whole BPM as is, a fractional one to one place (85.7). */
function ledBpm(bpm: number): string {
  return Number.isInteger(bpm) ? String(bpm) : bpm.toFixed(1);
}

/**
 * JOG / VALUE: drag up for coarse steps (1 BPM), sideways for fine (0.1 BPM); faster drags move
 * further (owner 2026-12-15: hardware-style knobs with drag-velocity acceleration).
 */
function useJog(value: number, onChange: (next: number) => void) {
  const drag = useRef<{ x: number; y: number; t: number; value: number; moved: number } | null>(null);
  const [angle, setAngle] = useState(0);
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, t: event.timeStamp, value, moved: 0 };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = event.clientX - d.x;
    const dy = d.y - event.clientY;
    const dt = Math.max(1, event.timeStamp - d.t);
    const fine = Math.abs(dx) > Math.abs(dy);
    const distance = fine ? dx : dy;
    const speed = Math.abs(distance) / dt; // px per ms
    const accel = speed > 1.2 ? 4 : speed > 0.5 ? 2 : 1;
    const PX_PER_STEP = 6;
    const steps = Math.trunc((d.moved + distance) / PX_PER_STEP);
    if (steps === 0) return;
    d.moved = d.moved + distance - steps * PX_PER_STEP;
    d.x = event.clientX;
    d.y = event.clientY;
    d.t = event.timeStamp;
    const next = Math.round((d.value + steps * (fine ? 0.1 : 1) * accel) * 10) / 10;
    d.value = next;
    setAngle((a) => a + steps * (fine ? 4 : 12));
    onChange(next);
  };
  const end = () => { drag.current = null; };
  return { angle, handlers: { onPointerDown, onPointerMove, onPointerUp: end, onPointerCancel: end } };
}

export function MainPanel({ bpm, onBpmChange, onTapTempo }: {
  bpm: number;
  onBpmChange: (bpm: number) => void;
  onTapTempo: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [tapLit, setTapLit] = useState(false);
  const jog = useJog(bpm, onBpmChange);

  useEffect(() => {
    const element = host.current;
    if (!element) return undefined;
    const fit = () => setScale(Math.min(element.clientWidth / PANEL_W, element.clientHeight / PANEL_H));
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const tap = () => {
    onTapTempo();
    setTapLit(true);
    window.setTimeout(() => setTapLit(false), 90);
  };

  return (
    <div ref={host} className="fx-panel" aria-label="Main panel">
      <div className="fit" style={{ width: PANEL_W * scale, height: PANEL_H * scale }}>
        <div className="chassis" style={{ transform: `scale(${scale})` }}>
          <div className="screw tl" /><div className="screw tr" /><div className="screw bl" /><div className="screw br" />

          <section className="top-section">
            <div className="bay lcd-bay">
              <div className="bay-title"><span>DISPLAY</span></div>
              <div className="lcd-bezel"><div className="lcd-screen" aria-hidden="true" /></div>
              <div className="q-row">{slots(3, 'q')}<div className="q-btns">{slots(3, 'qb')}</div></div>
            </div>

            <div className="top-center">
              <div className="bezel"><div className="halo"><div className="led-glass">
                <div className="led-readout" role="status" aria-label={`Tempo ${ledBpm(bpm)} BPM`}>{ledBpm(bpm)}</div>
                <div className="led-sub">BPM / VALUE</div>
              </div></div></div>
              <div className="center-low">
                <div className="led-circle-wrap" style={{ gap: 3 }}>
                  <button type="button" className="tap-btn" aria-label="Tap tempo" onClick={tap}>
                    <span className={`led ${tapLit ? 'red-on' : ''}`} />
                  </button>
                  <span className="lbl dark">TAP<br />TEMPO</span>
                </div>
                <div className="jog-wrap">
                  <div className="jog-dial" role="slider" aria-label="Jog: tempo" aria-valuenow={bpm} aria-valuemin={20} aria-valuemax={300}
                    title="Drag up for whole BPM, sideways for 0.1" style={{ transform: `rotate(${jog.angle}deg)` }} {...jog.handlers}>
                    <div className="jog-dimple" />
                  </div>
                  <span className="lbl dark">JOG / VALUE</span>
                </div>
              </div>
            </div>

            <div className="top-right">
              <div className="brand-row"><span className="brand-main">SP-M8x</span></div>
              <div className="bay">
                <div className="bay-title"><span>SEQUENCER</span></div>
                <div className="g4">{slots(4, 's')}</div>
              </div>
              <div className="g4">{slots(4, 'e')}</div>
              <div className="bay">
                <div className="bay-title"><span>PAD / REC</span></div>
                <div className="g3" style={{ marginBottom: 5 }}>{slots(3, 'r')}</div>
                <div className="g5">{slots(5, 'm')}</div>
              </div>
            </div>
          </section>

          <section className="strip">{slots(9, 't')}</section>

          <section className="bottom-section">
            <div className="bottom-left">
              <div className="bay fx-bay"><div className="bay-title"><span>EFFECTS</span></div></div>
            </div>
            <div className="bottom-right">
              <div className="pad-zone">
                <div className="bank-strip">{slots(5, 'b')}</div>
                <div className="pad-matrix">{slots(16, 'p')}</div>
              </div>
              <div className="utility-strip">{slots(5, 'u')}</div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
