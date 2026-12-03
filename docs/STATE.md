# SP-M8x — Project State
Updated: 2026-12-03. This is a short status record, not the architecture plan.
If it conflicts with live code, the code wins; report the conflict.

## Repository and deployment
- Repo: patromeo21/SP-M8x. Deployment: Cloudflare Pages.
- `fix/ipad-viewport` @ e91ad36 (Stage 2 complete + test baseline + stale-loop fix) is the current deployed build.
- `feat/stage-2-ply-lop` @ b46c198 and `fix/stale-loop-ownership` @ e91ad36 are merged into it by fast-forward. `main` @ c715efce is not merged.
  Always verify branch and HEAD before any task.

## Roadmap position
- Governing roadmap: Stages 0–9 (dependency-ordered). Do not advance a stage without the owner's approval.
- Stage 2 (sample playback modes, gate lifecycle, waveform accuracy): complete.
  - 2.3 GATE restoration: done, owner-confirmed on iPad.
  - 2.4 matrix (gate press/release, overlap, stop/pause, interruption): owner-confirmed on iPad, 2026-12-03.
  - 2.6 playhead: owner-confirmed, including reverse and loops.
  - 2.7 (approved addition): PLY/LOP — trigger mode (ONE-SHOT/GATE) separate from playback mode (FWD, REV, FWD LOOP, REV LOOP), LOP marker, legacy migration. Owner-confirmed with drums and long samples.
- Done 2026-12-03: test-baseline harness cleanup (2e6b347); stale one-shot loop ownership fix (e91ad36, owner-confirmed on iPad).
- Next: Stage 3 (ADSR and gain ownership). Spec first, owner questions before code.

## Evidence at e91ad36
- `npm run build`: passes. `npm test`: 77 tests, 60 pass, 17 fail.
- Remaining 17 failures, all deferred, none edited to pass:
  - audioEngine delay-node allocation (source 40, test 37): Stage 3.
  - 8 waveformCanvasRendering tests target a retired rendering API: need new tests, own task.
  - 8 behavior assertions now reachable after the harness fix, each to be judged stale-or-bug at its owning stage: sub-tick offset range (validator ±8, comment ±4), polyphonic event velocity not rejected by step migration, `events: undefined` key in stored steps, table row gaining `subTickOffset: 8` on clear, control-all count (4 vs 0), trackerBridge gate stop times (likely stale after the GATE fix), groove `subAccent` field, voiceFxPool FL cutoff/ramp values.

## Decisions in force
- One audio engine, one master clock, one shared pad/phrase sound path. Events trigger voices; tables modulate them.
- Hardware references: SP-404MKII, EP-133 K.O.II, Dirtywave M8 only.
- Shared instruments (Stage 4): one instrument may be assigned to many pads; instrument owns sound settings, modulation and table.
- Interim rule (until Stage 4/6.6): new Phrase events capture trigger mode, PLY and LOP; ordinary events follow the pad's current START/END; sliced events keep slice boundaries. Legacy Phrase LOOP events keep looping the pad's current range.
- Slice play-through extends the played and recorded end to the buffer end (kept as is).
- Oversized reverse intro-loop buffers (>32 MiB) are recomposed on each trigger. Documented limitation; revisit only if the iPad shows hitches.
- No ADSR, release, limiter or DSP changes without evidence. Stage 3 is separate.

## Parked, each its own bounded task
- Stage 6 entry (timing): phrase loop wrap cuts playback about 2 sub-ticks early before returning to step 1, in 16/32/64-step phrases and all trigger modes. Owner-observed on iPad 2026-12-03. Can be pulled earlier as its own task.
- Stage 4 (ownership): the pad-panel HP/LP filter controls the whole track/bus, not the selected pad. Decide per-instrument filter (M8-style) vs bus filter (SP-404 FX, Stage 5).
- Stage 4 entry question (owner): do PLY, AHDSR and the filter in the Pad matrix conflict with M8 instrument modulation, timing and filter behavior? Decide whether pad controls edit the instrument or override it.
- Microtiming range (±4 vs ±8 sub-ticks): owner decision at Stage 6.
- `.gitignore` for dist/, node_modules/, *.tsbuildinfo. `package-lock.json` tracking decision (tests also rely on esbuild via Vite, not listed in package.json).
- README line "A track has one event per step" is out of date (controller allows up to three events per step).
- Loop crossfade, ping-pong direction, oscillator-style playback: candidates only, not authorized.

## Working rules for any agent
- One bounded task per commit. Do not combine functional, docs and CSS changes.
- Stage files by explicit path. Never `git add .`.
- No commit/push/merge/reset/clean without the owner's approval. No force-push.
- Label evidence: source, test, build, browser, iPad, Cloudflare, or not verified.
- Do not claim device behavior without the owner's report. README describes only verified behavior.
- Report format: task, branch/HEAD before and after, files changed, tests run (exact commands), what is unverified, next step.