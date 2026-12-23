/** The current pad's track in the SOUND bay (step 4h): < and > step through AUTO, T1 to T8. */
import { projectController } from '../project/projectController';

export function PadTrackPick({ padId }: { padId: string }) {
  const own = projectController.assignedPadTrack(padId);
  const plays = projectController.recordTrackForPad(padId);
  const at = own === null ? 0 : own + 1;
  const move = (by: number) => {
    const next = Math.max(0, Math.min(8, at + by));
    if (next === 0) projectController.setPadTrackAuto(padId);
    else {
      projectController.setPadTargetTrack(padId, next - 1);
      projectController.setSelectedTrackIndex(next - 1);
    }
  };
  return (
    <div className="track-pick" role="group" aria-label={`Track of pad ${padId}`}>
      <span className="lbl">TRACK</span>
      <div>
        <button type="button" className="btn" aria-label="Previous track" disabled={at === 0} onClick={() => move(-1)}>&lt;</button>
        <b>{own === null ? 'AUTO' : `T${own + 1}`}</b>
        <button type="button" className="btn" aria-label="Next track" disabled={at === 8} onClick={() => move(1)}>&gt;</button>
      </div>
      <span className="knob-sub">{own === null ? `PLAYS ON T${plays + 1}` : 'ITS OWN TRACK'}</span>
    </div>
  );
}
