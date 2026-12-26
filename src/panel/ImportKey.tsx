/**
 * PAD / REC's IMPORT key (owner 2026-12-26): picks an audio file for the pad named on it, as LOAD does on SAMPLER.
 * The file input lies over the key, because an iPad opens its picker only from a real tap on one.
 */
import { useState, type ChangeEvent } from 'react';
import { audioEngine } from '../audio/audioEngine';
import { SAMPLE_FILE_TYPES } from '../components/AudioSampleDropzone';
import type { PadBankApi } from '../sampler/usePadBank';

export function ImportKey({ padId, disabled, onSample, onMessage }: {
  padId: string;
  disabled: boolean;
  onSample: PadBankApi['loadSample'];
  /** A word for the LED, and the line that explains it. */
  onMessage: (led: string, note: string) => void;
}) {
  const [loading, setLoading] = useState(false);
  const off = disabled || loading;
  const load = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Cleared so the same file can be picked again.
    event.target.value = '';
    if (!file) return;
    setLoading(true);
    onMessage('LOADING', `${padId}: ${file.name.toUpperCase()}`);
    try {
      const buffer = await audioEngine.decodeAudioData(await file.arrayBuffer());
      onSample(padId, buffer, file.name, file, { normalize: true });
      onMessage(`${padId} LOADED`, `${padId}: ${file.name.toUpperCase()}`);
    } catch (error) {
      console.error(`[ImportKey] Could not read "${file.name}":`, error);
      onMessage('BAD FILE', `${padId} IS UNCHANGED: ${file.name.toUpperCase()} IS NOT AUDIO THIS BROWSER CAN READ`);
    } finally {
      setLoading(false);
    }
  };
  return (
    <label className={`btn import-key ${off ? 'is-off' : ''}`}>
      <span>IMPORT<br />{padId}</span>
      <input type="file" accept={SAMPLE_FILE_TYPES} disabled={off} className="sample-file-input" aria-label={`Import a sample to pad ${padId}`}
        onClick={() => { void audioEngine.initialize().catch(() => onMessage('NO AUDIO', 'TAP A PAD TO START THE SOUND')); }} onChange={load} />
    </label>
  );
}
