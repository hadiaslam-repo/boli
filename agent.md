# Agent guide

Instructions for AI coding agents working on this repo. See `progress.md` for what is done and what is next.

## What this is

Boli is a local captioning app for Hinglish videos (Hindi and Urdu speech written in Roman script). Add a video, get word-timed captions, pick one of three creator-style templates, export an MP4 or SRT. "Boli" is a placeholder name.

Scope, set by the owner:

- Captions only. Start basic.
- One language: Hinglish.
- Three templates: Irfan Junejo, GFX Mentor, Ali Abdaal.
- No accounts or login.

## Run it

```powershell
python server.py
```

Opens at http://localhost:4173. Set `PORT` to change it. Needs Python 3.10+ and ffmpeg and ffprobe on PATH. There is no build step and there are no packages to install for the app itself.

## How it fits together

| File | Role |
| --- | --- |
| `server.py` | HTTP server (standard library only): uploads, projects, waveform, starting transcription, ffmpeg export |
| `asr.py` | Wav to timed Hinglish words with faster-whisper. Runs as a subprocess of the server |
| `setup_engine.py` | One-time install of the local speech engine into `models/hinglish` |
| `web/captions.js` | Caption model, line layout and drawing for the three templates, SRT. No page access, apart from loading fonts |
| `web/app.js` | Home screen and editor |
| `web/export.js` | Draws caption frames and streams them to the server |
| `data/<id>/` | One folder per video: source, `project.json`, `audio.wav`, exports. Never commit this |

Flow: upload → `prepare()` probes the file, makes a browser-playable copy if needed, a thumbnail, a 16 kHz wav and waveform peaks → `transcribe()` → project status `ready`.

Statuses: `preparing`, `transcribing`, `ready`, `error`. The editor polls while the project is busy.

### Word format

```json
{ "t": "Photoshop", "s": 4.0, "e": 4.6, "brk": true, "key": true }
```

`t` text, `s` and `e` start and end in seconds. `brk` marks the first word of a caption. `key` marks the giant word in the GFX Mentor template; without it the longest word is used. Captions are always derived from words with `toCaptions()`, never stored.

### Export

The browser draws the captions and sends PNG frames. ffmpeg overlays them on the original file, so source quality and audio timing are kept. `POST export` starts a job, `POST export/<job>/frames` takes batches of `u32 repeat, u32 length, PNG bytes`, and `POST export/<job>/finish` completes it.

## Rules that are easy to break

- Preview and export must both draw through `drawCaption()`. Never style captions in CSS or in an ffmpeg filter, or the two will stop matching.
- Lay out at the real video size, then scale the canvas. Canvas blur and shadows ignore transforms, so pass `scale` to `drawCaption()`.
- While a project is not `ready`, the server owns `words`. The editor must not save over them.
- Wrap every change to words or style in `edit()`, or call `remember()` first, so Undo works.
- In the caption list, commit typed text with `rebuild(true)`. Rebuilding the rows during a blur swallows the user's next click.
- The server listens on 127.0.0.1 only and rejects other hosts and origins. Keep it that way.
- Show people plain error messages. Log the raw ffmpeg or Python error on the server.
- Keep `server.py` free of third-party packages.

## Adding a template

1. Add an entry to `TEMPLATES` in `web/captions.js` with its name, hint, sample text, defaults and colours.
2. Write a `layoutX()` that returns `{ u, items, box }` and register it in `layout()`. `box` must cover everything drawn, because the export crops to it.
3. Add its fade time to `RAMP` and its drawing to `drawCaption()`.
4. Put any font in `web/fonts`, declare it in `web/app.css`, add it to `FONTS`, and include its licence.

## Checking changes

There is no automated test suite yet. At minimum:

```powershell
python -m py_compile server.py asr.py setup_engine.py
```

Then, in the browser, with a vertical clip and a landscape clip: upload, add captions, switch through all three templates, split, join, edit and undo a caption, export, and look at frames from the exported file.

## Privacy and third parties

- Videos in `data/`, models and `.env` are git-ignored. Never commit them, and never print or commit API keys.
- Kalakar (app.kalakar.io) was the reference for features and general look. Do not copy its code, images or branding.
- Templates are inspired by the named creators, who have not endorsed this project. Do not add their photos or logos.
