# Boli

A local captioning app for Hinglish videos. Add a video, get word-timed captions, pick one of three creator-style templates, then export an MP4 or SRT. No accounts, and your videos stay on this computer.

## Run it

Needs Python 3.10+ and ffmpeg on your PATH.

```powershell
python server.py
```

Open http://localhost:4173 in Chrome or Edge.

## Automatic captions

Install the speech engine once. It uses Oriserve's open Whisper-Hindi2Hinglish model (Apache 2.0), which writes Hindi and Urdu speech in Roman script.

```powershell
python setup_engine.py
```

Until it is installed you can paste a script, and the app spreads the words over the parts of the video that have sound.

See [progress.md](progress.md) for what works and what is next, and [agent.md](agent.md) for how the code fits together.

## Where things are

| File | What it does |
| --- | --- |
| `server.py` | Uploads, projects, waveforms and ffmpeg export |
| `asr.py` | Speech to Hinglish words |
| `setup_engine.py` | One-time engine install |
| `web/captions.js` | Caption timing and the three templates |
| `web/app.js` | The editor |
| `web/export.js` | Draws caption frames for the export |
| `data/` | Your videos and projects |

The templates are inspired by the caption looks associated with Irfan Junejo, GFX Mentor and Ali Abdaal. This project is not affiliated with them or with Kalakar, and contains none of Kalakar's code or assets. Fonts are Inter Tight, Anton, Bodoni Moda and Poppins, all under the SIL Open Font License (licence texts are in `web/fonts`).
