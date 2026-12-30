# SP-M8x FX section: ON HOLD (owner, 2026-12-29)

Waiting for the owner's own revision. Nothing from this section has been built into the app.

## Mock-ups, oldest first
1. SP-M8x CAPTURE mock-up.html: recording knob moves (BAR / HIT). Dropped as over-complicated.
2. SP-M8x STEPS mock-up.html: 8 tracks across, 16 steps down, step card, eight named throws. "Getting closer."
3. SP-M8x HIT PAD TRACK LIVE mock-up.html: throws editable per hit, plus pad, track and live controls. "I like the idea again but it still doesn't feel like the control and expression I'm looking for."

Paste a mock-up's whole text into jsfiddle's HTML box to run it.

## What the owner has settled
- Easy like Koala + SAMURAI + mixer: the philosophy, not a copy of its functions.
- Sound control per pad, per track, and performance effects at the end of the chain.
- Changing a throw's values changes that hit only. This replaces the 12 December rule (editing a preset changes every use).
- Hex stays in the grid, with a plain-word readout while a value is touched.
- M8 commands keep working the way the M8 uses them. Moves would fill FX1, then FX2, then FX3.
- TBX 00 always stops a throw. Throws may grab a sound that is already ringing. LPF / HPF go up to FF.
- EUCLID keeps the clean-hits rule: a removed hit takes its commands with it.
- RESAMPLE gets an FX ON / OFF choice.

## Still open for the owner's revision
- What is missing in feel: the range of effects, the way they are touched, or both?
- Are HIT, PAD, TRACK and LIVE the right four places?
- Are these the right eight throws: BUZZ UP, TAPE STOP, SPIN UP, FLUTTER, DUB ECHO, FILTER SWEEP, THIN OUT, CRUSH?
- LATCH key, or hold and slide to latch (chosen earlier for the punch-ins)?
- May edited throws use the free tables T89-TFF, kept so far for the owner's own?
- ECHO and DUCK on TRACK were Claude's suggestion, not the owner's.
- Should live moves be recorded? If yes: one separate FX lane on the song (Stage 7).

## Effects in the app today
- Live: DJ FILTER, DJFX LOOPER (replays the notes, not the audio), LO-FI, CHORUS, PUNCH-MUTE, TAPE STOP.
- Shared: delay, sidechain, DJ filter on the master, tube warmth.
- Not there: reverb, EQ, phaser, flanger, a looper that grabs real audio.

## Where the pieces wait
- DSP stage: reverb, EQ on each sound, better chorus and lo-fi, audio looper, compressor per track (work out or drop).
- Stage 7: scenes and crossfader, FX lane, phrase clone and A / B.
- Only when the owner asks: quantum looping punch-in.

## Corrections to the study PDF
- Moves fill FX1 first, not FX3.
- CAPTURE is dropped.
- MUTE with the echo ringing on is partly in the app already.
- Scenes and the crossfader moved to Stage 7.
- Captured sweeps get no protection from EUCLID.
