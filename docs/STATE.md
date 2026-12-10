# SP-M8x — Project State
Updated: 2026-12-09. This is a short status record, not the architecture plan.
If it conflicts with live code, the code wins; report the conflict.

## Repository and deployment
- Repo: patromeo21/SP-M8x. Deployment: Cloudflare Pages.
- `fix/ipad-viewport` @ 5eecf27: Stages 2 and 3 complete; Stage 4 coded through 4.7; R1/R1b owner-checked on iPad 2026-12-09. `fix/smoke-batch1` is an older preview.
- Preview branches already fast-forwarded into it (safe to delete later): `feat/stage-2-ply-lop`, `fix/stale-loop-ownership`, `fix/stage3-gain-ownership`, `fix/stage3-voice-cleanup`, `fix/stage3-master-order`, `fix/stage3-import-normalize`, `fix/crop-stores-audio`, `feat/stage4-instruments`, `feat/stage4-envelope`, `feat/stage4-filter`, `feat/stage4-mod-envelopes`, `feat/stage4-lfo`, `feat/stage4-lfo-ui`, `fix/gate-release-click`, `fix/pad-drawer-layout-v2`, `feat/stage4-sound-commands`. `main` @ c715efce is not merged.
- The older `fix/pad-drawer-layout` branch is superseded by v2 (delete later).
  Always verify branch and HEAD before any task.

## Workflow (since 2026-12-04)
- Director (Claude) specs each task, builds and tests it in a separate clone, and pushes only new preview branches.
- For larger tasks Copilot may be given bounded prompts (exact snippets, allowed files, base hash check, stop on any test difference); the director then checks its branch against the reference.
- Owner tests the Cloudflare preview on iPad. Only after the owner's pass is `fix/ipad-viewport` fast-forwarded (check, then push; no force).
- The owner is asked before building anything from a suggestion; discussion is not a request.

## Roadmap position
- Governing roadmap: Stages 0–9 (dependency-ordered). Do not advance a stage without the owner's approval.
- Stage 2 (sample playback modes, gate lifecycle, waveform accuracy): complete, owner-confirmed on iPad (2.3 GATE, 2.4 matrix, 2.6 playhead, 2.7 PLY/LOP).
- Done 2026-12-03, each owner-confirmed on iPad: test-baseline harness cleanup (2e6b347); stale one-shot loop ownership (e91ad36).
- Stage 3 (audio lifecycle, envelopes, gain staging): complete, each fix owner-confirmed on iPad 2026-12-03.
  - 3.3/3.4 gain ownership (7898b9e): envelope owns the voice gain; velocity x Table V x punch-in multiply on a separate preallocated event gain. Punch-in OFF returns to the envelope level.
  - 3.9 voice cleanup (1815e18): a failed stop releases filters and slot like a normal voice end.
  - 3.6 master order (548cd14): fixed 0.8 input trim into warmth -> glue -> tape -> peak compressor, then master volume, then safety clamp. Volume no longer changes the colour; meters and capture read the true output. Default 80% is about 2 dB quieter than before; 100% equals the old default. Passed the owner's ear test.
  - 3.5 import normalization (c5e3596): file imports are peak-normalized to -1 dBFS as a stored gain (bounded +/-24 dB); audio is never rewritten. Copies, slices and crops keep it. Recordings, resamples and pads imported earlier are not normalized.
  - Audited fine, no change: 3.1 filter cleanup on start failure; 3.2 exponential ramps (low risk).
- Crop fix (30c8792): cropping a pad now stores the cropped audio as WAV; owner-confirmed on iPad.
- Stage 4 (instruments, tables, modulation, slicing) in progress, each step owner-confirmed on iPad:
  - 4.1a (33c439d): pool of 128 instruments (ids 0-127, labels iA1-iH16, display only); pad N uses instrument N by default. Instrument holds volume, AHDSR envelope, fine tune (+/-100 c) and pan.
  - 4.1c (4fc6e4d): one envelope format; every note reads the instrument envelope.
  - 4.2 (578b885): per-instrument HP/LP filter (no longer the whole track/bus).
  - 4.3a (ffb5360): four modulation slots per instrument with tempo-synced AHD envelopes (8 ticks per 16th step) to VOL, PITCH, LPF, HPF or PAN; LPF resonance (RES).
  - 4.3b (5a8e1ce logic, b2180ed UI): LFO slot type with TRI, SIN, RAMP UP/DN, SQU UP/DN, RANDOM; triggers FREE, RETRIG, HOLD, ONCE; rate as a cycle length in ticks; VOL LFO acts as tremolo; LFOs run for the note length, up to 60 s on loops and held gates.
- Gate release (af8c15f) and pad drawer layout (4b1a214 content; applied on top): owner-confirmed on iPad 2026-12-04. Live Gate release follows the instrument's envelope release (the earlier short-fade test was changed on purpose); pad, track, fine and pan sliders fit inside the pad panel.
- Stage 4.4 (tables and commands), 4.5 (slicing), 4.6 (link and stacks), 4.7 (playing feel): coded 2026-12-04/05 with Quick Look checks. Owner iPad smoke test 2026-12-06: 30 checks run, 27 passed. Fails/partials: RET only ratchets within one step; dense slice markers block zoom and scroll; first and last slice markers off. Skipped: old project, SLICE NOTES, LEGATO live. Deferred to a Quick Look: 23, 24, 25, 32, 34-38. Critical checks passed: recording with let-go OFF, 1-minute load, reload.
  - 4.4a-d: every instrument has its own table (TRIG starts at the note, GRID keeps old timing), TIC rate, one table pool (0-127 sound tables, 128-255 free tables), a playhead per column with TIC/HOP/THO, TBL (swap the hit's table) and TBX (free table alongside).
  - 4.4e: one command registry for every FX cell with voice vs track scope; note commands OFF, KIL, DEL, RET; sound commands VOL, PIT, FIN, PAN, LPF, HPF, RES with the Stack rule (phrase and table values add); mod commands EA/LA (phrase or table) and ET/LT (table); mod envelopes gain SU/RE (hold while held, fade on let-go/OFF); renames DL->ECH, PS->BND, LF->LOF, FL folded into LPF (old projects rename on load); real per-hit LOF and BC (light build); seeded CHA, NTH (FX every Nth loop), RND, SED with RE-ROLL; 48-step phrases.
  - 4.5: up to 128 slices (EVEN, lazy CHOP, ADD, DEL); SLI mode across banks A1-D16 = slices 1-64 with PG for 65-128; per-pad SLICE NOTES (C-1 = slice 1, past the last slice is silent; turning it on puts the CHR root on C-1); phrase SLI, STA, LEN, LOP, PLY; SKIP 4 BARS (bar-aligned skip-back; BOUNCE is the live resample); slice strip and S## readout.
  - 4.6: LINK/UNLINK (sound only: pads share AHDSR, filters, mods and table, each keeps its own sample, trim, pitch, PLY, loop and slices; undoable); MULTI sound edit; per-pad stack editing; table USED BY, VIA, ⇄ and ＋.
  - 4.7: FX-only steps act on the note ringing on the track; note-only bends (instant, or PSL glide from the step or from row 1 of the sound table); LEGATO trigger mode (phrase and live); a bare OFF releases the ringing note; GATE and LEGATO let-go recorded as OFF.
- Fix round after the smoke test (2026-12-07), each owner-checked on iPad: 95f50f5 on/off buttons light up, FRAMES clear of slice DEL, RE-ROLL flash and seed tag; 8bc612e COPY across banks; f4c362c NOTES off restores the CHR root and NOTES needs slices (dormant while parked); 31572fa CHR and NOTES hidden; c1af870 deleting a sample gives a fresh pad.
- R1/R1b track-first live recording and visible take markers (fb23ff1, 5eecf27): done before Stage 5, owner-checked on iPad 2026-12-09.
- Stage 5 in progress, each step owner-checked on iPad:
  - T0 audit: found a double filter (removed in T1), note-start BND as a no-op (fixed in F1), and unused MacroFxBus live-only effects (sync delay, tape stop, looper, subsonic); T3 reuses the delay.
  - T1 (686ed94): hidden performance decks removed (Deck A/B Option B); voice FX feed bus A/B directly.
  - F1 (b47a32c): a phrase note-start bend glides over half a step when the first table pitch change is later or absent.
  - T2 (d2c74fc, fix 1597d4a, owner-checked 2026-12-10): fixed serial punch-in chain per bus (FILTER+DRIVE -> LO-FI -> CHORUS -> PUNCH-MUTE), finger position sets 00-FF, release and STOP return to neutral. Fix: chorus wet gains defaulted to 1, so chorus was always on and drove the master hard at neutral.

## R1 and Stage 5 decisions (owner-approved 2026-12-08)
- Track-first recording (Option A): banks A, B, C and D own T1-T2, T3-T4, T5-T6 and T7-T8 respectively. New pads default to their bank's first track; a pad's TRK selector overrides it. Live hits and ERASE + pad use that target track; hits stack only when they land on the same track and step. Typed phrase entry stays on the viewed track.
- Parked for Stage 6: SPILL / C-hybrid would use the bank's partner track and stack if it is full. Dimmed ghost hits until STOP are unnecessary unless SPILL is chosen.
- Deck A/B Option B: remove the hidden performance decks; move their useful parts into the punch-in row. Six momentary buttons target A, B or MST: FILTER+DRIVE, RMX, DELAY, LO-FI, CHORUS and PUNCH-MUTE. FILTER precedes DRIVE, with output trim after drive; DELAY throws into the shared send and leaves tails after release. STOP releases held effects, and changing the target while holding moves the effect cleanly.
- Send FX: one shared EP-133-style send effect selected from delay, reverb, distortion, chorus, filter and compressor, with a send level per track. Only one effect runs at a time; three sends are not approved now.
- Sidechain: start with one pad SOURCE, shown with a colour ring and SC tag, and T1-T8 TARGET toggles lit in the source colour plus A/B/MST shortcuts. The source pad's own track cannot be a target. Source pad notes trigger the duck even at volume 00; velocity scales it. Controls are DEPTH, LENGTH and SHAPE. DUK xx in phrases and tables sets duck depth from that step on (00 off, 7F full). Parked: multiple sidechains, MOD-triggered ducking and audio-follow. Track ducking needs a routing design: there is no shared per-track gain node today.
- Same effect in FX1 and FX2 of one step: FX1 wins (M8 style, owner decision 2026-12-09).
- RMX: tick lengths 4, 3, 2 plus a 5+3 shuffle (T2c). The Stage 6 RET ratchet shares RMX timing.
- Gain staging: pad VOL now; a per-track FX-in trim later, only if needed. Each effect stores CTRL 1-3 settings; the knob UI comes in T2b.
- Punch-in recording stays on the Dec 8 plan: TBX preset on held steps, recorded in Stage 6.
- DSP step notes (owner, 2026-12-09): CHORUS becomes a lush stereo Juno-style chorus, possibly paired with a smooth reverb throw via the T3 send. LO-FI stays a quiet texture: light studio-quality tape hiss, fine bit reduction (about 12-bit), cassette artifacts (gentle saturation, high-frequency roll-off, wow/flutter). DRIVE+FILTER owns loud saturation and sweeps, so the two don't overlap.
- Tune later: FILTER+DRIVE resonance default; chorus depth/width coupling.
- Reference ideas to borrow later from the M8 and Launchpad Pro MK3 docs: Beat Repeat with track toggles and a hold-two-steps loop range (RMX, Stage 5); momentary hold mute/solo (Stage 7/9); snapshot/revert undo last take (Stage 6); hold-LEARN plus moving a control with min/max range for sliders and CAPTURE (Stage 6/9); scale-lit note pads when CHR returns; 4x4 pad step entry with eight velocity steps (Stage 6). M8 POLY spreads chords across tracks and is the basis for the parked SPILL idea.

## Evidence at c1af870
- `npm run build`: passes. `npm test`: 152 tests, 134 pass, 17 fail, 1 skipped (the SLICE NOTES phrase test, while NOTES is parked); the 17 are the same as before Stage 4.4 (source, test and build in the director's clone; iPad: owner smoke test and fix-round Quick Looks).
- Remaining 17 failures, all deferred, none edited to pass:
  - audioEngine.test.mjs main test: now passes the 40-node allocation count; still stops on an older stale assertion (step FX filter reset expectation). Review with the test rewrite.
  - 8 waveformCanvasRendering tests target a retired rendering API: need new tests, own task.
  - 8 behavior assertions, each to be judged stale-or-bug at its owning stage: sub-tick offset range (validator ±8, comment ±4), polyphonic event velocity not rejected by step migration, `events: undefined` key in stored steps, table row gaining `subTickOffset: 8` on clear, control-all count (4 vs 0), trackerBridge gate stop times (likely stale after the GATE fix), groove `subAccent` field, voiceFxPool FL cutoff/ramp values.

## Decisions in force
- One audio engine, one master clock, one shared pad/phrase sound path. Events trigger voices; tables modulate them.
- Hardware references: SP-404MKII, EP-133 K.O.II, Dirtywave M8 only.
- Gain chain (M8 layering): sample -> envelope (instrument only) -> event (phrase velocity x Table V x punch-in) -> pad/instrument volume (x import normalization) -> track gain (also scales sends) -> bus FX decks -> master character stage -> master volume -> safety clamp. Each stage has one owner; stages multiply, none overwrites another.
- Instrument model (owner-approved for Stage 4): pad controls are instrument controls. The instrument holds base values (PLY, LOP, AHDSR, filter, volume, slices); phrase FX commands and tables add per-voice offsets on top, on the master clock; live knob moves change the base and sounding voices glide. Knob-motion recording comes in Stage 6.
- Copying a pad makes an independent copy of the sample and its cut (SP-404 behavior); the copy keeps its own sound. LINK shares the sound only (owner decision 2026-12-05); COPY then LINK gives the M8-style shared instrument.
- Slicing belongs to the instrument: slices play M8-style from one pad via phrase steps, or SP-404-style across pads via chop-to-bank (independent copies by default).
- Import normalization: file imports only (owner decision 2026-12-03).
- Master output is a character stage you can hear and push (owner decision), not a transparent limiter.
- Interim rule (until Stage 4/6.6): new Phrase events capture trigger mode, PLY and LOP; ordinary events follow the pad's current START/END; sliced events keep slice boundaries. Legacy Phrase LOOP events keep looping the pad's current range.
- Slice play-through extends the played and recorded end to the buffer end (kept as is).
- Oversized reverse intro-loop buffers (>32 MiB) are recomposed on each trigger. Documented limitation.
- Values (owner decision 2026-12-07): M8-style hex display and editing, display only: 0-127 settings show as 00-7F; steps and table rows count from 00 (HOP 00 = first row); minus values as signed hex (-0C) for now; the SOUND/pad panel shows hex plus a small real unit. BPM, bars, frames, note names, pad names and mode words stay as they are.
- CHR keys and SLICE NOTES are parked behind one switch (CHR_AND_NOTES_PARKED, owner decision 2026-12-07): the grid plays in bank mode and phrase notes play the whole sample. Saved settings are kept.
- Deleting a pad's sample gives a fresh pad (owner decision 2026-12-07): its whole sound goes to defaults, its link ends (pads linked to it keep the sound as their own copy), and its hits are removed from every pattern. Not undoable, like the sample delete itself.

## Parked, each its own bounded task
- Stage 5: bus-level filter placement is open (the pad HP/LP is per-instrument since 4.2); hidden Deck A/B removal is approved as above.
- Stage 5: custom AudioWorklet master glue compressor (detector HPF, soft knee, adaptive release, mix) replaces the built-in compressor, with PUSH / GLUE / TAPE controls (decided 2026-12-03/07).
- Stage 5: read SP-404MKII v5.50 manual before FX work.
- Stage 6 entry (timing): phrase loop wrap cuts playback about 2 sub-ticks early before step 1, in 16/32/64-step phrases and all trigger modes. Owner-observed 2026-12-03.
- Microtiming range (±4 vs ±8 sub-ticks): owner decision at Stage 6.
- `.gitignore` for dist/, node_modules/, *.tsbuildinfo. `package-lock.json` tracking decision (tests rely on esbuild via Vite, not listed in package.json).
- README: "A track has one event per step" is out of date (up to three); Stage 3 and Stage 4 behavior (normalization, master order, instruments, modulation) not yet described.
- Delete merged preview branches.
- Loop crossfade, ping-pong direction, oscillator-style playback: candidates only, not authorized.
- 4.1b (move trim, pitch, PLY, loop and slices into the shared sound): parked for review after Stage 4; it conflicts with sound-only LINK and SP-style per-pad edits.
- Parked for the DSP / FX stage: DEG and true sample-rate downsampling (LOF/BC are the light build); AUTO transient slicing. DJC and XRZ moved to Stage 5.
- Known limits (Stage 4.7): on FX-only steps LOF/BC, mod and sampler commands need a note; later table rows on the same control win over an FX-only step; tied LEGATO notes keep the first note's volume.
- Stage 5: per-instrument degrade and sends; SP-404MKII v5.50 manual read before FX work.
- Stage 6: velocity from touch with a fixed-velocity toggle.
- Stage 6 (discuss after Stages 4 and 5 are coded and verified): CAPTURE — move a knob while the loop plays and SP-M8x writes it as tracker data, into the phrase FX column (one value per step) or into a table (a per-hit motion). Easy knob-recording feel, result stays editable commands. Owner request 2026-12-05.
- Proposed dedicated stage after Stage 5: time-stretch (BPM/BAR/vinyl modes).
- Fix round finished 2026-12-08 (preview branch, owner-checked): e1358cc/d3febaa/cfacf93 slice numbers, dense cuts and smooth waveform at every zoom, Deck A/B hidden; 11c8f80 GRID removed (old GRID tables load as TRIG); a306b4e stacking rules; bac2419 old GRID editor removed; 1c6d06f per-hit SUB offset in stacks; eac6e98 ⇄ remembers the last free table. The table header already shows TIC (read-only; set in the MOD drawer).
- Held-notes review (2026-12-08, owner-approved): tasks 2-5 already done; pads glowing while they sound -> Stage 9; audio-clock timing for loop wrap and OFF, plus record arm / count-in bypass / abort -> Stage 6; bypass flags and a fixed order per FX layer, and testing new DSP on its own before wiring -> Stage 5; save-format and migration checks -> Stage 8; "multi-song + scenes over a shared pattern pool" logged as one Stage 7 option, not a decision. Leave behind: full DAW timeline, Rust/WASM toolchains, features outside the SP/EP/M8/SP-555 scope.
- Reference packets 00, 01, 03, 10 (owner files, 2026-12-08): background only, pulled in per stage and rewritten to the real code (8 ticks per step, note names, real paths). Their new ideas (8-track mixer, MOD cards, Stage 7 scene model, SHIFT combos, 6A/6B split) are parked for owner review. Files to request at their stage: Free Table Preset Ledger (Stage 5); 07, 08, 09 (Stage 6); 05 (Stage 9).
- Hex display and nudge editing built 2026-12-08 (preview branch, awaiting owner iPad check): 0debe75 H1 FX values as hex nudge boxes (-/+ hold to repeat, drag like a knob, double-tap resets, long-press types hex; signed values as +0C / -0C); dffa183 H2 everything counts from 00 (steps, table rows, HOP/THO targets, slices S00 with SLI 00 = first slice, USED BY, VIA); 41dd67c H3 VOL, SUB and table pitch in hex; 8959884 H4 pad panel sliders show a hex position 00-7F (pan -40..+40) beside the real unit, MOD drawer ticks/RATE/TIC/AMT/SU as hex. Display only: saved values unchanged. Track, master and metronome levels stay as they are until the Stage 5 mixer. M8 shows minus values as wrapped hex (F4 = -12); SP-M8x uses -0C for now, to revisit after testing.
- Stage 9 (owner request 2026-12-08): a welcome ledger pop-up on app load explaining hex, nudge gestures, FX, MOD, timing and other values, grouped by category, for SP-404 and EP-133 users new to trackers. Parked option (not approved): a HEX/DEC display switch, cheap now that all hex goes through one helper (src/components/hex.ts).
- Stage 9 styling (owner request 2026-12-08): merge PLAY and PAUSE into one toggle button and show transport controls as icons instead of words, so the transport bar can be condensed.
- Cursor jitter fixed (owner-checked 2026-12-08): 15522e6 J1 sub-tick out of dashboard state; 4726151 J2 cursor follows the audio clock every frame.
- Value boxes (5c471f6): the -/+ buttons are hidden; drag on the number to edit, double-tap resets, long-press types hex. The step code stays, switched off, for future navigation buttons. fix/ipad-viewport fast-forwarded to 5c471f6.
- Recording plan (owner-approved 2026-12-08, Stage 6/7): three record paths so nothing collides. Pad hits -> phrase notes (as now). Punch-in throws (EP/SP style) -> TBX <preset> stamped in the TBL/X column on the held steps, pointing at the shared preset (no copying; editing the preset changes every throw). Knob CAPTURE -> values in the phrase FX columns (first empty one), falling back to a per-step free table when all three are used; never overwrites existing FX. CAPTURE during a Chain (Stage 7) writes into whichever phrase is playing; the chain stores no automation; if that phrase repeats, CAPTURE offers to clone it first (M8 "make unique"). Turning REC off mid-hold still writes the OFF.
- Stage 6 idea (owner-approved direction): NTH becomes an FX-only ratio in hex XY, e.g. NTH 24 = FX fire on pass 2 of every 4 while the note plays every time (old NTH n converts once on load to 1 of n). Lets CAPTURE keep different takes per pass. COND (1:2, 2:4...) still gates the whole step.
- Table length B (owner decision 2026-12-08, build later with CAPTURE): new tables start at 16 rows, the user adds pages of 16, capped at 64 rows (00-3F) to match the longest phrase. Row numbers stay two hex digits. Check saved projects for longer tables before building.
- Cursor jitter (owner-found 2026-12-08): the cursor moves only when the scheduler timer fires (main thread, about 25 ms), and every sub-tick (8 per step) redrew the whole screen just for the SUB readout. With 16 hits at once the timer runs late and the cursor stutters; audio stays smooth (booked 100 ms ahead). Fix before Stage 5: J1 sub-tick out of dashboard state (only the SUB readout and the ERASE sweep update per sub-tick); J2 draw the cursor from the audio clock every frame. Heavier per-hit work stays with Stage 9.4.
- Reference packets (owner files, 2026-12-08), held as design references, rewritten to the real code at their stage; stage map per the PACKET_MANIFEST. Stage 5: Free Table Preset Ledger (values are absolute, ours are relative: translate; T87 is labelled HPF but uses LPF; T8C uses DEL as a hit delay, ours holds the row), 04 interfaces as shapes only. Stage 6: 07 edge cases (keep: pad-swap rule, SHIFT-only latch, reuse the step's TBX, OFF never overwrites a note; only auto-made CAPTURE tables may ever be cleaned up), 08 SubTickQuantizer and 09 PunchInStateMachine as test cases and state shapes only, Mode Collision Matrix (keep its priority order), Button Combo Truth Table. Stage 7: 3x3 view grid and EDIT-to-dive from the combo table. Stage 9: 05 pointer arbiter and 06 checklist. Known flaws that must not be copied: 6 sub-ticks per step (ours 8, offsets +/-8); numeric notes 0xFE (ours note names); fixed 16-row, 2-FX-column tables; 09 writes TBX into FX1, picks table rows from the tick inside the step (tables reset every step), prints presets instead of knob moves, wipes row 0F, restores the preset on undo, copies a row object every tick; 05 PAD 16 bit is negative (dead pad), const enum, double-tap latch; SHIFT+OPTION has three meanings across files (decide at Stage 9); the tests in file 10 test their own copies, not the app; wrong paths (src/engine, src/state, src/utils) and banks A-H; three different RAM limits (measure on iPad). From the Open M8 tips doc: FX order (M8 right to left, DEL wins) to settle in Stage 5; hex filter-frequency chart for the 00-FF stretch; DEL one-per-track check, groove tricks and recipes (tape stop, backspin) for Stage 6; template utility tables and SHIFT+PLAY from phrase for Stage 7; shortcuts for Stage 9 buttons. Parked ideas: round-robin (table advancing one row per hit, M8 TIC 00), time-stretch via LFO on loop start, a fixed-speed fast table (M8 TICFF), REP, random slice via HOP + RND. The second half of that doc ("Open M8: Tips, Tricks, and Findings" with the FX table) is unreliable and ignored.
- Stage 5: stretch ECH, PM, LOF, BC, VOL, LPF, HPF and RES to 00-FF, with saved values converted once on load (decided 2026-12-07). Signed-value display and LPF/HPF frequency steps remain open.
- Stage 6: a recorded GATE/LEGATO OFF releases about 2 steps early; check recorded FX on stacked chords.
- To discuss: RET ratchets longer than one step; how LEGATO should work; CHR root with slice notes (C-1 vs C-4); the 4.1b review (now due).
- Stage 7 (discussion, not locked): M8-native SONG -> CHAIN -> PHRASE with patterns folding into song rows vs keeping patterns; a song list in the project with shared loops and per-song BPM, song bounces stored there rather than on pads; an M8-style screen menu (SNG CHN PHR SND TBL). Display notes: track roles with suggested tracks per bank, stack display (A1+2, warning colour when roles mix), an M dot for pads with active MOD, a now-playing line per track.
- 128-instrument workflow notes and enhancement list are in the owner's notes (not forced 44.1 kHz; RAM is decoded float32; avoid Ogg on Safari; SharedArrayBuffer needs COOP/COEP; measure estimates; WAVSYN/FMSYN/MACROSYN need their own stage; AudioWorklet JS before WASM; verify scheduler and .sp8 export Base64). Decide with the instrument-pool workflow.

## Working rules for any agent
- One bounded task per commit. Do not combine functional, docs and CSS changes.
- Stage files by explicit path. Never `git add .`.
- No commit/push/merge/reset/clean without the owner's approval. No force-push.
- Patches are applied only after their SHA-256 checksum matches.
- Label evidence: source, test, build, browser, iPad, Cloudflare, or not verified.
- Do not claim device behavior without the owner's report. README describes only verified behavior.
- Report format: task, branch/HEAD before and after, files changed, tests run (exact commands), what is unverified, next step.