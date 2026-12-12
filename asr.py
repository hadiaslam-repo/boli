"""Turns a 16 kHz wav into timed Hinglish words. Run by server.py as a subprocess.

Prints JSON lines: {"progress": 0..1} while working, then {"words": [...]}.
BOLI_DEVICE=cuda uses an NVIDIA GPU (needs the CUDA 12 runtime libraries).
"""
import json
import os
import sys
from pathlib import Path

from faster_whisper import WhisperModel

MODEL = Path(__file__).resolve().parent / "models" / "hinglish"


def emit(**msg):
    print(json.dumps(msg, ensure_ascii=False), flush=True)


def main(wav):
    device = os.environ.get("BOLI_DEVICE", "cpu")
    model = WhisperModel(str(MODEL), device=device, compute_type="int8", local_files_only=True)
    # The Hinglish fine-tune writes Roman script under Whisper's "en" language token.
    segments, info = model.transcribe(
        wav, language="en", task="transcribe", beam_size=5, word_timestamps=True,
        vad_filter=True, condition_on_previous_text=False)
    words = []
    for seg in segments:
        for w in seg.words or []:
            text = w.word.strip()
            if not text:
                continue
            start = max(w.start, words[-1]["e"] if words else 0)
            words.append({"t": text, "s": round(start, 3), "e": round(max(w.end, start + 0.05), 3)})
        emit(progress=min(0.99, seg.end / max(info.duration, 0.1)))
    emit(words=words)


if __name__ == "__main__":
    main(sys.argv[1])
