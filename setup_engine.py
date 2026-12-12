"""One-time setup of the local Hinglish speech engine.

    python setup_engine.py          Apex, most accurate (about 2.5 GB downloaded)
    python setup_engine.py swift    Swift, small and fast (about 0.9 GB downloaded)

Installs faster-whisper, downloads Oriserve's Apache-2.0 model from Hugging Face
and converts it to a compact 8-bit format in models/hinglish. The conversion
tools and original weights live in a temporary folder that is removed afterwards.
"""
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "models" / "hinglish"
MODELS = {"apex": "Oriserve/Whisper-Hindi2Hinglish-Apex", "swift": "Oriserve/Whisper-Hindi2Hinglish-Swift"}
FILES = ["config.json", "generation_config.json", "model.safetensors", "preprocessor_config.json",
         "tokenizer.json", "tokenizer_config.json", "vocab.json", "merges.txt", "normalizer.json",
         "added_tokens.json", "special_tokens_map.json"]


def run(*cmd, **kw):
    print(">", " ".join(map(str, cmd)), flush=True)
    subprocess.run(list(map(str, cmd)), check=True, **kw)


def main():
    choice = (sys.argv[1] if len(sys.argv) > 1 else "apex").lower()
    if choice not in MODELS:
        sys.exit("Choose one of: " + ", ".join(MODELS))
    if (OUT / "model.bin").exists():
        sys.exit(f"An engine is already installed in {OUT}. Delete that folder first to change it.")
    if shutil.disk_usage(ROOT).free < 6e9:
        sys.exit("Please free up some space first: setup needs about 6 GB while it runs.")

    run(sys.executable, "-m", "pip", "install", "faster-whisper")
    work = Path(tempfile.mkdtemp(prefix="engine-", dir=ROOT))
    try:
        run(sys.executable, "-m", "venv", "--system-site-packages", work / "venv")
        py = work / "venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
        run(py, "-m", "pip", "install", "torch", "--index-url", "https://download.pytorch.org/whl/cpu")
        run(py, "-m", "pip", "install", "transformers<5", "safetensors")
        src = work / "src"
        run(py, "-c",
            "import sys; from huggingface_hub import snapshot_download; "
            "snapshot_download(sys.argv[1], local_dir=sys.argv[2], allow_patterns=sys.argv[3:])",
            MODELS[choice], src, *FILES)
        run(py, "-m", "ctranslate2.converters.transformers", "--model", src, "--output_dir", work / "out",
            "--quantization", "int8", "--copy_files", "tokenizer.json", "preprocessor_config.json")
        OUT.parent.mkdir(exist_ok=True)
        shutil.move(str(work / "out"), str(OUT))
    finally:
        shutil.rmtree(work, ignore_errors=True)
    print("\nDone. New videos will be captioned automatically.")


if __name__ == "__main__":
    main()
