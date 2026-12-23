/**
 * SOUND bay (step 4e, owner 2026-12-23): the current pad's VOL / ENV / FLT / MOD on the panel's knobs, with
 * the ways on to its TABLE and to SAMPLER. The SOUND key opens and closes it from every view.
 */
import { SOUND_PAGES, SOUND_PAGE_NAMES, SoundPages, type SoundPage } from '../sampler/SoundPages';

export function SoundBay({ padId, padName, pitch, onPitch, page, onPage, onTable, onSampler }: {
  padId: string;
  padName: string;
  pitch: number;
  onPitch: (semitones: number) => void;
  page: SoundPage;
  onPage: (page: SoundPage) => void;
  onTable: () => void;
  onSampler: () => void;
}) {
  return (
    <section className="bay sound-bay" aria-label={`Pad sound ${padId}: ${SOUND_PAGE_NAMES[page]}`}>
      <div className="sound-head">
        <span className="sound-pad"><b>{padId}</b> {padName || 'EMPTY'}</span>
        <div className="sound-tabs" role="group" aria-label="Sound pages">
          {SOUND_PAGES.map((key) => (
            <button key={key} type="button" className={`btn icy ${page === key ? 'active' : ''}`} aria-pressed={page === key}
              aria-label={`${SOUND_PAGE_NAMES[key]} page`} onClick={() => onPage(key)}>{key}</button>
          ))}
        </div>
        <button type="button" className="btn" aria-label={`Table of pad ${padId}`} onClick={onTable}>TABLE ▸</button>
        <button type="button" className="btn" aria-label={`Sampler page of pad ${padId}`} onClick={onSampler}>SAMPLER ▸</button>
      </div>
      <div className="sound-body"><SoundPages page={page} padId={padId} targets={[padId]} look="cap" pitch={pitch} onPitch={onPitch} /></div>
    </section>
  );
}
