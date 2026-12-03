# SP-M8x — Project State
Updated: 2026-12-03. This is a short status record, not the architecture plan.
If it conflicts with live code, the code wins; report the conflict.

## Repository and deployment
- Repo: patromeo21/SP-M8x. Deployment: Cloudflare Pages.
- `fix/ipad-viewport` @ 34cfebc (GATE fixes) is the last deployed build.
- `feat/stage-2-ply-lop` @ cf2fe74 (Stage 2 PLY/LOP) is pushed, not merged.
  Always verify branch and HEAD before any task.

## Roadmap position
- Governing roadmap: Stages 0–9 (dependency-ordered). Do not advance a stage without the owner's approval.
- Stage 2 (sample playback modes, gate lifecycle, waveform accuracy):
  - 2.3 GATE restoration: done, owner-confirmed on iPad.
  - 2.4 matrix (gate press/release, overlap, stop/pause, interruption): owner-confirmed on iPad, 2026-12-03.
  - 2.6 playhead: owner-confirmed, including reverse and loops.
  - 2.7 (approved addition, formerly mislabelled "2.3"): PLY/LOP — trigger mode (ONE-SHOT/GATE) separate from playback mode (FWD, REV, FWD LOOP, REV LOOP), LOP marker, legacy migration.
- Next: test-baseline housekeeping, then the stale-loop-ownership fix, then Stage 3.

## Evidence at cf2fe74
- `npm run build`: passes. `npm test`: 73 tests, 45 pass, 28 fail.
- The same 28 tests fail at base 34cfebc: module-resolution (`../sampler/padIds` data-URL import, missing `src/audio/audioEngine.js`), stale expectations (sub-tick offset ±8, groove preset, voice filter, voiceFxPool fixture), waveform rendering API mismatches, and the audioEngine allocation test (source allocates 40 delay nodes, test expects 37; `tests/audioEngine.test.mjs` loader wiring is NOT committed).
- Focused tests that pass: tests/audioEnginePly, waveformGesture, trackerGateTiming, padStorage, padBankSlices, sp8Bundle.

## Decisions in force
- One audio engine, one master clock, one shared pad/phrase sound path. Events trigger voices; tables modulate them.
- Hardware references: SP-404MKII, EP-133 K.O.II, Dirtywave M8 only.
- Shared instruments (Stage 4): one instrument may be assigned to many pads; instrument owns sound settings, modulation and table.
- Interim rule (until Stage 4/6.6): new Phrase events capture trigger mode, PLY and LOP; ordinary events follow the pad's current START/END; sliced events keep slice boundaries. Legacy Phrase LOOP events keep looping the pad's current range.
- Slice play-through extends the played and recorded end to the buffer end (kept as is).
- Oversized reverse intro-loop buffers (>32 MiB) are recomposed on each trigger. Documented limitation; revisit only if the iPad shows hitches.
- No ADSR, release, limiter or DSP changes without evidence. Stage 3 is separate.

## Parked, each its own bounded task
- Stale One-Shot loop ownership in usePadBank (tap consumed by a voice that was stolen/choked). Predates Stage 2.7.
- Test-baseline cleanup, scoped to harness and API mismatches only (module resolution, stale API expectations, the sub-tick offset test, waveform rendering API, voice filter/voiceFxPool fixtures). The 37-vs-40 delay-count assertion is deferred to Stage 3. Do not edit assertions merely to pass.
- `.gitignore` for dist/, node_modules/, *.tsbuildinfo. `package-lock.json` tracking decision.
- README line "A track has one event per step" is out of date (controller allows up to three events per step).
- Loop crossfade, ping-pong direction, oscillator-style playback: candidates only, not authorized.

## Working rules for any agent
- One bounded task per commit. Do not combine functional, docs and CSS changes.
- Stage files by explicit path. Never `git add .`.
- No commit/push/merge/reset/clean without the owner's approval. No force-push.
- Label evidence: source, test, build, browser, iPad, Cloudflare, or not verified.
- Do not claim device behavior without the owner's report. README describes only verified behavior.
- Report format: task, branch/HEAD before and after, files changed, tests run (exact commands), what is unverified, next step.