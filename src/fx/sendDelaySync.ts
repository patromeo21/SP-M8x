/**
 * Stage 5 T3: keeps the audio engine's shared delay and each pad's DEL send in step with the
 * project (load, import, edits, tempo). The engine skips values that did not change.
 * Also the MIXER DJ filter CUT (2026-12-13); STOP returns delay, DJ filter and VT volumes to MIXER.
 */
import { audioEngine } from '../audio/audioEngine';
import { projectController, type ProjectState } from '../project/projectController';
import { feelBpm } from '../tracker/halfTime';
import { DEFAULT_SEND_DELAY } from './sendDelay';
import { trackerEngine } from '../tracker/trackerEngine';

export function startSendDelaySync(): () => void {
  let lastKey = '';
  let lastCut: number | null = null;
  const apply = (state: ProjectState) => {
    const cut = state.settings.djFilterCut ?? 0x80;
    if (cut !== lastCut) {
      lastCut = cut;
      audioEngine.setDjFilterCut(cut);
    }
    const settings = state.settings.sendDelay ?? DEFAULT_SEND_DELAY;
    const key = `${settings.timeL}:${settings.timeR}:${settings.feedback}:${settings.ret}@${feelBpm(state.settings)}`;
    if (key !== lastKey) {
      lastKey = key;
      audioEngine.setSendDelay(settings, feelBpm(state.settings));
    }
    for (const padId of Object.keys(state.sampler.pads)) {
      audioEngine.setPadDelaySend(padId, projectController.getPadInstrument(padId).delaySend ?? 0);
    }
  };
  apply(projectController.getState());
  const unsubscribeProject = projectController.subscribe(apply);
  // T3b: STOP returns the delay to the MIXER values (delay commands are performance moves).
  const unsubscribeStop = trackerEngine.subscribeStopRequest(() => {
    audioEngine.resetSendDelay();
    audioEngine.resetMixerCommands();
  });
  return () => { unsubscribeProject(); unsubscribeStop(); };
}
