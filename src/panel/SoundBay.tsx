/**
 * SOUND bay (step 4e, owner 2026-12-23): the current pad's VOL / ENV / FLT / MOD on the panel's knobs, with
 * the ways on to its TABLE and to SAMPLER. The SOUND key opens and closes it from every view.
 * Step 4j (owner 2026-12-25): two more tabs, SMP and PAD, hold the sample and pad keys SAMPLER had.
 */
import { SOUND_PAGES, SOUND_PAGE_NAMES, SoundPages, type SoundPage } from '../sampler/SoundPages';
import { PadTools, SampleTools, type SoundToolActions } from '../sampler/SoundTools';
import type { PadSlot } from '../sampler/usePadBank';

export type SoundTab = SoundPage | 'SMP' | 'PAD';
const TAB_NAMES: Readonly<Record<SoundTab, string>> = { ...SOUND_PAGE_NAMES, SMP: 'SAMPLE', PAD: 'PAD' };
const TABS: readonly SoundTab[] = [...SOUND_PAGES, 'SMP', 'PAD'];

export function SoundBay({ pad, targets, onPitch, tab, onTab, onTable, onSampler, tools }: {
  pad: PadSlot;
  /** Every pad the knobs move: this one, or MULTI's. */
  targets: readonly string[];
  onPitch: (semitones: number) => void;
  tab: SoundTab;
  onTab: (tab: SoundTab) => void;
  onTable: () => void;
  /** Left out on the SAMPLER page itself. */
  onSampler?: () => void;
  tools: SoundToolActions;
}) {
  return (
    <section className="bay sound-bay" aria-label={`Pad sound ${pad.id}: ${TAB_NAMES[tab]}`}>
      <div className="sound-head">
        <span className="sound-pad"><b>{pad.id}</b> {targets.length > 1 ? `+${targets.length - 1}` : pad.name || 'EMPTY'}</span>
        <div className="sound-tabs" role="group" aria-label="Sound pages">
          {TABS.map((key) => (
            <button key={key} type="button" className={`btn icy ${tab === key ? 'active' : ''}`} aria-pressed={tab === key}
              aria-label={`${TAB_NAMES[key]} page`} onClick={() => onTab(key)}>{key}</button>
          ))}
        </div>
        <button type="button" className="btn" aria-label={`Table of pad ${pad.id}`} onClick={onTable}>TABLE ▸</button>
        {onSampler && <button type="button" className="btn" aria-label={`Sampler page of pad ${pad.id}`} onClick={onSampler}>SAMPLER ▸</button>}
      </div>
      <div className="sound-body">
        {tab === 'SMP' ? <SampleTools pad={pad} tools={tools} />
          : tab === 'PAD' ? <PadTools padId={pad.id} tools={tools} />
            : <SoundPages page={tab} padId={pad.id} targets={targets} look="cap" pitch={pad.pitch} onPitch={onPitch} />}
      </div>
    </section>
  );
}
