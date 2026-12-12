"""Boli: local Hinglish captioning app. Standard library only; needs ffmpeg on PATH.

Run:  python server.py   then open http://localhost:4173
"""
import json
import mimetypes
import os
import re
import shutil
import struct
import subprocess
import sys
import threading
import time
import uuid
from array import array
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

ROOT = Path(__file__).resolve().parent
WEB = ROOT / "web"
DATA = ROOT / "data"
PORT = int(os.environ.get("PORT", 4173))
MAX_UPLOAD = 2 * 1024**3
VIDEO_EXT = {".mp4", ".mov", ".m4v", ".webm", ".mkv"}
BROWSER_CODECS = {"h264", "vp8", "vp9", "av1"}
PEAKS_PER_SEC = 50

lock = threading.RLock()
jobs = {}  # export id -> dict
asr_gate = threading.Lock()  # one transcription at a time


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


# ---------- projects ----------

def pdir(pid):
    if not re.fullmatch(r"[0-9a-f]{12}", pid or ""):
        raise ApiError(404, "Project not found")
    d = DATA / pid
    if not (d / "project.json").exists():
        raise ApiError(404, "Project not found")
    return d


def load(pid):
    with lock:
        return json.loads((pdir(pid) / "project.json").read_text("utf-8"))


def save(project):
    with lock:
        d = DATA / project["id"]
        tmp = d / "project.json.tmp"
        tmp.write_text(json.dumps(project, ensure_ascii=False), "utf-8")
        os.replace(tmp, d / "project.json")


def patch(pid, **fields):
    with lock:
        project = load(pid)
        project.update(fields)
        save(project)
        return project


def run(cmd):
    r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode:
        raise RuntimeError((r.stderr or "command failed").strip()[-600:])
    return r.stdout


def probe(path):
    info = json.loads(run(["ffprobe", "-v", "error", "-print_format", "json",
                           "-show_streams", "-show_format", str(path)]))
    video = next((s for s in info["streams"] if s["codec_type"] == "video"
                  and not s.get("disposition", {}).get("attached_pic")), None)
    if not video:
        raise RuntimeError("no video stream")
    w, h = int(video["width"]), int(video["height"])
    rotation = next((int(float(x["rotation"])) for x in video.get("side_data_list", [])
                     if "rotation" in x), 0)
    if abs(rotation) % 180 == 90:
        w, h = h, w
    num, den = (video.get("avg_frame_rate") or "30/1").split("/")
    fps = float(num) / float(den) if float(den) else 30.0
    return {
        "width": w - w % 2,
        "height": h - h % 2,
        "fps": round(min(max(fps or 30.0, 10.0), 60.0), 3),
        "duration": float(info["format"].get("duration") or video.get("duration") or 0),
        "hasAudio": any(s["codec_type"] == "audio" for s in info["streams"]),
        "_codec": video["codec_name"],
        "_pix": video.get("pix_fmt", ""),
    }


def compute_peaks(wav):
    raw = wav.read_bytes()
    start = raw.find(b"data") + 8
    body = raw[start:]
    samples = array("h")
    samples.frombytes(body[: len(body) - len(body) % 2])
    step = 16000 // PEAKS_PER_SEC
    peaks = []
    for i in range(0, len(samples), step):
        chunk = samples[i:i + step]
        peaks.append(max(max(chunk), -min(chunk)))
    top = max(peaks, default=0) or 1
    return [round(p / top, 3) for p in peaks]


def prepare(pid):
    """Probe, build a browser-playable proxy, thumbnail, waveform; then transcribe."""
    try:
        d = DATA / pid
        project = load(pid)
        src = d / project["source"]
        meta = probe(src)
        codec, pix = meta.pop("_codec"), meta.pop("_pix")
        playable = (codec in BROWSER_CODECS and "10" not in pix
                    and src.suffix.lower() in {".mp4", ".m4v", ".mov", ".webm"})
        preview = project["source"]
        if not playable:
            preview = "preview.mp4"
            run(["ffmpeg", "-v", "error", "-y", "-i", str(src), "-vf",
                 "scale='min(1280,iw)':-2,format=yuv420p", "-c:v", "libx264", "-preset",
                 "veryfast", "-crf", "23", "-c:a", "aac", "-movflags", "+faststart",
                 str(d / preview)])
        run(["ffmpeg", "-v", "error", "-y", "-ss", str(min(1, meta["duration"] / 2)),
             "-i", str(src), "-frames:v", "1", "-vf", "scale=360:-2", str(d / "thumb.jpg")])
        peaks = []
        if meta["hasAudio"]:
            wav = d / "audio.wav"
            run(["ffmpeg", "-v", "error", "-y", "-i", str(src), "-vn", "-ac", "1",
                 "-ar", "16000", "-c:a", "pcm_s16le", str(wav)])
            peaks = compute_peaks(wav)
        patch(pid, **meta, preview=preview, peaks=peaks)
    except Exception as e:  # surfaced to the user in the project status
        print("prepare failed:", pid, e, file=sys.stderr)
        patch(pid, status="error", error="This file could not be read. It may be damaged or "
              "incomplete. Try exporting it again as an MP4.")
        return
    transcribe(pid)


# ---------- Hinglish transcription ----------

def engine_status():
    model = ROOT / "models" / "hinglish"
    ready = (model / "model.bin").exists()
    if ready:
        import importlib.util
        ready = importlib.util.find_spec("faster_whisper") is not None
    return {"ready": ready, "language": "Hinglish"}


def transcribe(pid):
    project = load(pid)
    if not project.get("hasAudio"):
        patch(pid, status="ready", note="This video has no audio track.")
        return
    if not engine_status()["ready"]:
        patch(pid, status="ready", note="engine")
        return
    patch(pid, status="transcribing", progress=0, error=None)
    with asr_gate:
        try:
            proc = subprocess.Popen(
                [sys.executable, "-X", "utf8", str(ROOT / "asr.py"), str(DATA / pid / "audio.wav")],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8")
            errors = []
            drain = threading.Thread(target=lambda: errors.extend(proc.stderr), daemon=True)
            drain.start()
            words = None
            for line in proc.stdout:
                msg = json.loads(line)
                if "progress" in msg:
                    patch(pid, progress=msg["progress"])
                if "words" in msg:
                    words = msg["words"]
            proc.wait()
            drain.join(2)
            if proc.returncode or words is None:
                raise RuntimeError("".join(errors).strip()[-400:] or "transcriber stopped early")
            note = None if words else "No speech was found in this video."
            patch(pid, status="ready", words=words, note=note)
        except Exception as e:
            patch(pid, status="ready", note=None, error="Transcription failed: " + str(e))


# ---------- export ----------
# The browser draws captions with the same code as the preview and sends PNG
# frames; ffmpeg lays them over the original file, so audio and quality are kept.

def start_export(pid, opts):
    project = load(pid)
    d = pdir(pid)
    w, h, fps = project["width"], project["height"], project["fps"]
    top, band = int(opts["top"]), int(opts["height"])
    if not (0 <= top < h and 0 < band <= h - top):
        raise ApiError(400, "Caption area is outside the video")
    eid = uuid.uuid4().hex[:12]
    out = d / f"export-{eid}.mp4"
    log = open(d / "export.log", "wb")
    proc = subprocess.Popen(
        ["ffmpeg", "-v", "error", "-y", "-i", str(d / project["source"]),
         "-f", "image2pipe", "-framerate", str(fps), "-c:v", "png", "-i", "-",
         "-filter_complex",
         f"[0:v:0]fps={fps},scale={w}:{h},setsar=1[v];"
         f"[v][1:v]overlay=0:{top}:eof_action=pass:format=auto,format=yuv420p[o]",
         "-map", "[o]", "-map", "0:a:0?", "-c:v", "libx264", "-preset", "veryfast",
         "-crf", "18", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", str(out)],
        stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=log)
    with lock:
        jobs[eid] = {"pid": pid, "proc": proc, "out": out, "log": log, "last": b""}
    return {"id": eid}


def get_job(eid, pid):
    job = jobs.get(eid)
    if not job or job["pid"] != pid:
        raise ApiError(404, "Export not found")
    return job


def export_error(job):
    job["log"].flush()
    text = Path(job["log"].name).read_text("utf-8", "replace").strip()
    return ApiError(500, "Export failed: " + (text[-300:] or "ffmpeg stopped early"))


def export_frames(job, body):
    """Body is a run of records: u32 repeat count, u32 byte length, PNG bytes.
    Length 0 repeats the previous image."""
    pos = 0
    try:
        while pos < len(body):
            repeat, size = struct.unpack_from("<II", body, pos)
            pos += 8
            if size:
                job["last"] = body[pos:pos + size]
                pos += size
            for _ in range(repeat):
                job["proc"].stdin.write(job["last"])
    except OSError:
        raise export_error(job)


def finish_export(eid, job):
    try:
        job["proc"].stdin.close()
    except OSError:
        pass
    code = job["proc"].wait()
    if code:
        err = export_error(job)
        cancel_export(eid, job)
        raise err
    job["log"].close()
    jobs.pop(eid, None)
    for old in job["out"].parent.glob("export-*.mp4"):
        if old != job["out"]:
            try:
                old.unlink()
            except OSError:
                pass
    return {"file": job["out"].name, "bytes": job["out"].stat().st_size}


def cancel_export(eid, job):
    jobs.pop(eid, None)
    if job["proc"].poll() is None:
        job["proc"].kill()
        job["proc"].wait()
    job["log"].close()
    job["out"].unlink(missing_ok=True)


# ---------- http ----------

EDITABLE = {"title", "words", "style", "note", "error"}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def reply(self, data, status=200):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def body(self, limit=256 * 1024**2):
        n = int(self.headers.get("Content-Length") or 0)
        if n > limit:
            raise ApiError(413, "Request too large")
        return self.rfile.read(n)

    def send_file(self, path, download=None):
        if not path.is_file():
            raise ApiError(404, "Not found")
        size = path.stat().st_size
        start, end, status = 0, size - 1, 200
        m = re.fullmatch(r"bytes=(\d*)-(\d*)", self.headers.get("Range") or "")
        if m and (m[1] or m[2]):
            if m[1]:
                start = int(m[1])
                end = min(int(m[2]), size - 1) if m[2] else size - 1
            else:
                start = max(0, size - int(m[2]))
            if start > end:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            status = 206
        ctype = {".js": "text/javascript", ".woff2": "font/woff2", ".mov": "video/mp4",
                 ".m4v": "video/mp4"}.get(path.suffix.lower()) \
            or mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        if ctype.startswith("text/"):
            ctype += "; charset=utf-8"
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", "no-cache")
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        if download:
            safe = re.sub(r"[^\w .()-]", "_", download, flags=re.ASCII)
            self.send_header("Content-Disposition", f'attachment; filename="{safe}"')
        self.end_headers()
        with open(path, "rb") as f:
            f.seek(start)
            left = end - start + 1
            while left > 0:
                chunk = f.read(min(1 << 18, left))
                if not chunk:
                    break
                self.wfile.write(chunk)
                left -= len(chunk)

    def handle_any(self):
        try:
            # Only this machine's own pages may talk to the server.
            host = self.headers.get("Host", "")
            origin = self.headers.get("Origin")
            if host.split(":")[0] not in {"localhost", "127.0.0.1"} or \
                    (origin and urlparse(origin).netloc != host):
                self.close_connection = True
                raise ApiError(403, "Forbidden")
            url = urlparse(self.path)
            parts = [unquote(p) for p in url.path.strip("/").split("/") if p]
            query = {k: v[0] for k, v in parse_qs(url.query).items()}
            if parts[:1] == ["api"]:
                self.api(self.command, parts[1:], query)
            elif self.command == "GET":
                path = (WEB / "/".join(parts or ["index.html"])).resolve()
                if WEB not in path.parents:
                    raise ApiError(404, "Not found")
                self.send_file(path)
            else:
                raise ApiError(405, "Method not allowed")
        except ApiError as e:
            if self.command in {"POST", "PUT"}:
                self.close_connection = True
            self.reply({"error": str(e)}, e.status)
        except (ConnectionError, TimeoutError):
            self.close_connection = True
        except Exception as e:
            self.close_connection = True
            print("error:", self.path, repr(e), file=sys.stderr)
            self.reply({"error": "Something went wrong on the server."}, 500)

    do_GET = do_POST = do_PUT = do_DELETE = handle_any

    def api(self, method, p, q):
        if p == ["engine"] and method == "GET":
            return self.reply(engine_status())
        if p[:1] != ["projects"]:
            raise ApiError(404, "Not found")
        if len(p) == 1:
            if method == "GET":
                return self.reply(self.list_projects())
            if method == "POST":
                return self.upload(q.get("name", "video.mp4"))
        pid, rest = p[1], p[2:]
        d = pdir(pid)
        if not rest:
            if method == "GET":
                return self.reply(load(pid))
            if method == "PUT":
                fields = json.loads(self.body())
                patch(pid, **{k: v for k, v in fields.items() if k in EDITABLE})
                return self.reply({"ok": True})
            if method == "DELETE":
                shutil.rmtree(d)
                return self.reply({"ok": True})
        if rest == ["video"] and method == "GET":
            return self.send_file(d / load(pid)["preview"])
        if rest == ["thumb"] and method == "GET":
            return self.send_file(d / "thumb.jpg")
        if rest == ["transcribe"] and method == "POST":
            if not engine_status()["ready"]:
                raise ApiError(409, "The Hinglish speech engine is not installed yet.")
            if load(pid)["status"] != "ready":
                raise ApiError(409, "This project is still busy.")
            patch(pid, status="transcribing", progress=0)
            threading.Thread(target=transcribe, args=(pid,), daemon=True).start()
            return self.reply({"ok": True})
        if rest[:1] == ["export"]:
            if len(rest) == 1 and method == "POST":
                return self.reply(start_export(pid, json.loads(self.body())))
            if len(rest) == 2 and method == "GET" and re.fullmatch(r"export-[0-9a-f]{12}\.mp4", rest[1]):
                return self.send_file(d / rest[1], load(pid)["title"] + " - captioned.mp4")
            if len(rest) == 2 and method == "DELETE":
                cancel_export(rest[1], get_job(rest[1], pid))
                return self.reply({"ok": True})
            if len(rest) == 3 and method == "POST":
                job = get_job(rest[1], pid)
                if rest[2] == "frames":
                    export_frames(job, self.body())
                    return self.reply({"ok": True})
                if rest[2] == "finish":
                    return self.reply(finish_export(rest[1], job))
        raise ApiError(404, "Not found")

    def list_projects(self):
        out = []
        for f in DATA.glob("*/project.json"):
            x = json.loads(f.read_text("utf-8"))
            out.append({k: x.get(k) for k in ("id", "title", "duration", "status", "created", "error")})
        return sorted(out, key=lambda x: -x["created"])

    def upload(self, name):
        ext = Path(name).suffix.lower()
        size = int(self.headers.get("Content-Length") or 0)
        if ext not in VIDEO_EXT:
            raise ApiError(415, "Use an MP4, MOV, WebM or MKV video.")
        if not 0 < size <= MAX_UPLOAD:
            raise ApiError(413, "Videos can be up to 2 GB.")
        pid = uuid.uuid4().hex[:12]
        d = DATA / pid
        d.mkdir(parents=True)
        source = "source" + ext
        left = size
        with open(d / source, "wb") as f:
            while left:
                chunk = self.rfile.read(min(1 << 20, left))
                if not chunk:
                    break
                f.write(chunk)
                left -= len(chunk)
        if left:
            shutil.rmtree(d)
            raise ConnectionError("upload interrupted")
        save({"id": pid, "title": Path(name).stem[:120], "source": source, "preview": source,
              "created": time.time(), "status": "preparing", "words": [], "style": None})
        threading.Thread(target=prepare, args=(pid,), daemon=True).start()
        self.reply({"id": pid})


def main():
    DATA.mkdir(exist_ok=True)
    for tool in ("ffmpeg", "ffprobe"):
        if not shutil.which(tool):
            sys.exit(f"{tool} was not found. Install ffmpeg and make sure it is on your PATH.")
    # A restart ends any background work, so do not leave projects stuck as busy.
    for f in DATA.glob("*/project.json"):
        x = json.loads(f.read_text("utf-8"))
        if x["status"] == "preparing":
            threading.Thread(target=prepare, args=(x["id"],), daemon=True).start()
        elif x["status"] == "transcribing":
            threading.Thread(target=transcribe, args=(x["id"],), daemon=True).start()
    print(f"Boli is running at http://localhost:{PORT}", flush=True)
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
