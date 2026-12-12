# Progress

Last updated: 12 December 2026

## Where it stands

The editor, the three templates and the export work. **Captions are not generated from speech yet**, because no speech engine is connected. Until then, paste the script and the app spreads the words over the parts of the video that have sound, so timing is approximate.

## Done

- [x] Upload MP4, MOV, WebM and MKV up to 2 GB, with a converted preview for formats browsers cannot play
- [x] Project list with thumbnails and delete
- [x] Caption list: edit, split with Enter, join with Backspace, remove
- [x] Timeline with waveform and draggable word timings
- [x] Undo and automatic saving
- [x] Irfan Junejo template: cream capitals, two justified lines, words blur in
- [x] GFX Mentor template: one giant orange word, small white serif text, choice of big word
- [x] Ali Abdaal template: white box, words go from grey to black as spoken
- [x] Colours, size, position and words per caption
- [x] MP4 export with the original audio
- [x] SRT download
- [x] Phone-sized layout

## Tested

- All three templates exported from an 11.7 second 1080 × 1920 clip in 5 to 8 seconds each, with frames checked by eye
- Splitting, joining, editing and undoing captions in the browser
- Landscape video with no audio: preview only, not exported
- A damaged video file, and requests from other sites and hosts

## Not tested

- `asr.py` and `setup_engine.py` have never been run. Expect to fix something the first time
- Automatic Hinglish captions of any kind
- Dragging word edges on the timeline, dragging the caption on the preview, and the SRT download button
- Long videos, 4K video, and browsers other than Chromium ones

## Next

1. **Connect a speech engine.** Waiting on the owner's choice:
   - **Groq + Claude:** Groq's Whisper service returns timed words, then Claude, through the command line and the owner's subscription, rewrites them as Hinglish. No model download, but audio leaves the computer. Needs a Groq API key in `.env` and the Claude command line installed. Not built yet.
   - **Local Apex model:** about 2.5 GB, private and offline. Run `python setup_engine.py`.
2. Check the Hinglish quality on a real video, then tune how captions are split.
3. Add automated tests for the timing code in `web/captions.js`.
4. Choose a final name.

## Decisions

| Decision | Why |
| --- | --- |
| Runs on this computer, no login | The owner asked for no authentication |
| Claude alone cannot caption | Claude does not accept audio, so something else has to listen first |
| Captions drawn in the browser for both preview and export | The exported video matches the editor |
| Python standard library server, no framework | The speech engine is Python, and there is nothing else to install |
| REA was not used | `rea-agents` 7.1.0 needs Node 24.22 or later on the 24 line and this PC has 24.9. Kalakar was studied in the browser instead |
