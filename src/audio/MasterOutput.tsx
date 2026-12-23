
import React, { useEffect, useState } from 'react';
import { audioEngine } from './audioEngine';
import { projectController } from '../project/projectController';
import { NeutralRange } from '../components/NeutralRange';
import { getStorageKeep, subscribeStorageKeep } from '../storage/persistentStorage';

/** MASTER volume and the output peak. */
export function MasterVolume() {
  const [volume, setVolume] = useState(projectController.getState().settings.masterVolume);
  const [peak, setPeak] = useState(0);

  useEffect(() => {
    audioEngine.setMasterVolume(volume);
  }, [volume]);

  useEffect(() => {
    const timer = window.setInterval(() => setPeak(audioEngine.getOutputPeak()), 200);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <>
      <label className="flex items-center gap-1" title="Sampled post-limiter stereo peak; brief peaks and intersample peaks can be missed.">
        MASTER
        <NeutralRange aria-label="Master volume" min="0" max="1" step="0.01" value={volume}
          onNeutral={() => { setVolume(0.8); projectController.setMasterVolume(0.8); }}
          onChange={(event) => {
            const value = Number(event.target.value);
            setVolume(value);
            projectController.setMasterVolume(value);
          }} className="w-16" />
      </label>
      <span className={peak >= 1 ? 'text-rose-400 font-bold' : 'text-zinc-300'}>
        PEAK {peak > 0 ? `${(20 * Math.log10(peak)).toFixed(1)} dBFS` : '−∞'}
      </span>
    </>
  );
}

/** Whether the project is saved here, and whether the browser promises to keep it. */
export function StorageStatus({ savedLocally }: { savedLocally: boolean }) {
  const [keep, setKeep] = useState(getStorageKeep());
  useEffect(() => subscribeStorageKeep(setKeep), []);
  return (
    <>
      {savedLocally && <span aria-label="Saved locally" className="text-emerald-400 text-[9px]">SAVED LOCALLY</span>}
      {keep === 'kept' && <span aria-label="Storage kept by the browser" title="The browser has agreed to keep your samples and projects." className="text-emerald-400 text-[9px]">KEPT</span>}
      {keep === 'may-clear' && (
        <span aria-label="Browser may clear storage" title="Safari may delete stored samples and projects after weeks without a visit. Add SP-M8x to the Home Screen to keep them."
          className="text-amber-300 text-[9px]">MAY CLEAR</span>
      )}
      {keep === 'unsupported' && (
        <span aria-label="Browser cannot promise to keep storage" title="This browser can't promise to keep stored samples and projects. Export a .SP8 backup now and then."
          className="text-zinc-500 text-[9px]">KEEP N/A</span>
      )}
    </>
  );
}

export function MasterOutput({ savedLocally }: { savedLocally: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <MasterVolume />
      <StorageStatus savedLocally={savedLocally} />
    </div>
  );
}
