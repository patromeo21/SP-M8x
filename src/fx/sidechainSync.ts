/**
 * Stage 5 T5: keeps the audio engine's sidechain in step with the project (load, import, edits,
 * tempo, since HOLD / RELEASE / OFFSET are in ticks).
 */
import { audioEngine } from '../audio/audioEngine';
import { projectController, type ProjectState } from '../project/projectController';
import { freshSidechain } from './sidechain';

export function startSidechainSync(): () => void {
  let lastKey = '';
  const apply = (state: ProjectState) => {
    const settings = state.settings.sidechain ?? freshSidechain();
    const key = `${JSON.stringify(settings)}@${state.settings.bpm}`;
    if (key === lastKey) return;
    lastKey = key;
    audioEngine.setSidechain(settings, state.settings.bpm);
  };
  apply(projectController.getState());
  return projectController.subscribe(apply);
}
