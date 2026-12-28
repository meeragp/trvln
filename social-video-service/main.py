import json
import os
import re
import subprocess
import tempfile
import time
import requests
import uuid
from concurrent.futures import ThreadPoolExecutor
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["POST", "OPTIONS"],
    allow_headers=["*"],
)

SUPABASE_URL = os.environ["SUPABASE_URL"]
SUPABASE_SERVICE_KEY = os.environ["SUPABASE_SERVICE_KEY"]
INSTAGRAM_COOKIES = os.environ.get("INSTAGRAM_COOKIES")

SUPPORTED_DOMAINS = [
    "tiktok.com", "vm.tiktok.com",
    "instagram.com", "www.instagram.com",
]


class ExtractRequest(BaseModel):
    url: str


BROWSER_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)


def is_supported_url(url: str) -> bool:
    return any(domain in url for domain in SUPPORTED_DOMAINS)


def is_instagram_url(url: str) -> bool:
    return "instagram.com" in url


def _is_rate_limited(stderr: str) -> bool:
    text = (stderr or "").lower()
    return "http error 429" in text or "too many requests" in text


def _summarize_ytdlp_error(stderr: str, url: str) -> str:
    """Map common yt-dlp failure modes to clear, user-facing messages."""
    text = (stderr or "").lower()

    if _is_rate_limited(stderr):
        return "Too many requests to this site right now. Try again in a minute."

    if "login required" in text or "requires authentication" in text or "log in" in text:
        if is_instagram_url(url):
            return (
                "Instagram requires login to view this video. It may be private, "
                "age-restricted, or rate-limited. Set INSTAGRAM_COOKIES to import it."
            )
        return "This video requires login to view."

    if "no video formats found" in text or "there is no video in this post" in text:
        return "This post has no video or photos we can read."

    if "private" in text:
        return "This video is private and cannot be imported."

    if "unable to extract" in text or "unsupported url" in text:
        return "Could not read this video — the link format may have changed or is unsupported."

    if "404" in text or "not found" in text or "does not exist" in text:
        return "This video no longer exists or the link is invalid."

    return stderr.strip().split("\n")[-1] if stderr else "Unknown error"


def upload_frame(path: str) -> str | None:
    file_name = f"social/frames/{uuid.uuid4()}.jpg"
    with open(path, "rb") as f:
        resp = requests.post(
            f"{SUPABASE_URL}/storage/v1/object/inspiration-media/{file_name}",
            headers={
                "Authorization": f"Bearer {SUPABASE_SERVICE_KEY}",
                "Content-Type": "image/jpeg",
            },
            data=f,
            timeout=30,
        )
    if not resp.ok:
        return None
    return f"{SUPABASE_URL}/storage/v1/object/public/inspiration-media/{file_name}"


# Seconds for a whole download, retries included
DOWNLOAD_TIMEOUT = 100
# Seconds to wait before each retry of a rate-limited request
RATE_LIMIT_DELAYS = [1, 2, 4, 6, 8]

# Frames per video: at least MIN_FRAMES, and for quick-cut montages one per
# scene up to MAX_FRAMES. analyze-inspiration takes 20 images per request
# across all imported videos, so keep this well under 20.
MIN_FRAMES = 5
MAX_FRAMES = 10
# Photos per carousel post. Each slide is often its own place, so take them all:
# Instagram allows 20, which is also analyze-inspiration's limit per request.
MAX_SLIDES = 20
# ffmpeg scene score (0-1) above which a frame counts as a cut
SCENE_THRESHOLD = 0.2
# Shots shorter than this are merged into the next one (flashes, transitions)
MIN_SCENE_SECONDS = 0.4


def probe_duration(video_path: str) -> float | None:
    """Video duration in seconds via ffprobe, or None if it can't be read."""
    try:
        out = subprocess.run(
            [
                "ffprobe", "-v", "error",
                "-show_entries", "format=duration",
                "-of", "default=noprint_wrappers=1:nokey=1",
                video_path,
            ],
            capture_output=True, text=True, timeout=30,
        )
        duration = float(out.stdout.strip())
        return duration if duration > 0 else None
    except (ValueError, subprocess.TimeoutExpired):
        return None


def detect_scene_cuts(video_path: str) -> list[float]:
    """Timestamps (seconds) where the picture changes to a new shot.
    Runs on a 160px-wide copy so a full decode stays fast; returns [] if
    detection fails, which falls back to evenly spaced frames."""
    try:
        out = subprocess.run(
            [
                "ffmpeg", "-hide_banner", "-i", video_path, "-an",
                "-vf", f"scale=160:-2,select='gt(scene\\,{SCENE_THRESHOLD})',showinfo",
                "-f", "null", "-",
            ],
            capture_output=True, text=True, timeout=60,
        )
    except subprocess.TimeoutExpired:
        return []
    return sorted(
        float(m) for m in re.findall(r"Parsed_showinfo.*?pts_time:\s*([\d.]+)", out.stderr)
    )


def scene_segments(duration: float, cuts: list[float]) -> list[tuple[float, float]]:
    """Split [0, duration] at the cuts, merging shots under MIN_SCENE_SECONDS."""
    bounds = [0.0]
    for cut in cuts:
        if cut - bounds[-1] >= MIN_SCENE_SECONDS and duration - cut >= MIN_SCENE_SECONDS:
            bounds.append(cut)
    bounds.append(duration)
    return list(zip(bounds, bounds[1:]))


def frame_timestamps(duration: float | None, cuts: list[float] | None = None) -> list[float]:
    """Pick when to grab frames.

    - Unknown length: the opening seconds, where something is surely on screen.
    - Many shots (quick-cut montage): the middle of each shot, so every clip is
      seen once; past MAX_FRAMES shots, an even spread of them.
    - Few shots (incl. one continuous take): MIN_FRAMES frames shared across the
      shots by length, every shot getting at least one, each placed at the
      centre of an equal slice of its shot (so never the first/last instant,
      which is often a black frame, title card or end screen).
    """
    if not duration:
        return [0.5, 1.5, 2.5, 3.5, 4.5][:MIN_FRAMES]

    segments = scene_segments(duration, cuts or [])
    n = len(segments)

    if n > MAX_FRAMES:
        segments = [segments[int((i + 0.5) * n / MAX_FRAMES)] for i in range(MAX_FRAMES)]
        n = MAX_FRAMES

    alloc = [1] * n
    for _ in range(MIN_FRAMES - n):
        # give the next frame to the shot with the longest gap per frame
        k = max(range(n), key=lambda i: (segments[i][1] - segments[i][0]) / alloc[i])
        alloc[k] += 1

    return [
        start + (end - start) * (j + 0.5) / count
        for (start, end), count in zip(segments, alloc)
        for j in range(count)
    ]


def extract_frame(video_path: str, ts: float, out: str) -> str | None:
    # -ss before -i seeks by keyframe without decoding the whole video
    try:
        subprocess.run(
            [
                "ffmpeg", "-ss", f"{ts:.3f}", "-i", video_path,
                "-frames:v", "1", "-vf", "scale=720:-2", "-q:v", "3",
                out, "-y",
            ],
            capture_output=True, timeout=30,
        )
    except subprocess.TimeoutExpired:
        # one stuck seek shouldn't fail the whole request; keep the other frames
        return None
    return out if os.path.exists(out) and os.path.getsize(out) > 0 else None


def extract_frames(video_path: str, frames_dir: str) -> list[str]:
    duration = probe_duration(video_path)
    cuts = detect_scene_cuts(video_path) if duration else []
    timestamps = frame_timestamps(duration, cuts)
    outs = [os.path.join(frames_dir, f"frame_{i + 1}.jpg") for i in range(len(timestamps))]
    with ThreadPoolExecutor(max_workers=len(timestamps)) as pool:
        results = list(pool.map(lambda a: extract_frame(video_path, *a), zip(timestamps, outs)))
    return [p for p in results if p]


def slide_urls(info: dict) -> list[str]:
    """The best image of each slide in a photo post, in order. A video slide
    in a mixed carousel gives its cover."""
    urls = []
    for item in info.get("entries") or [info]:
        if not item:
            continue
        # yt-dlp sorts thumbnails worst to best and puts the best in "thumbnail"
        thumbnails = item.get("thumbnails") or [{}]
        url = item.get("thumbnail") or thumbnails[-1].get("url")
        if url and url not in urls:
            urls.append(url)
    return urls[:MAX_SLIDES]


def download_slide(url: str, raw: str, out: str) -> str | None:
    try:
        resp = requests.get(url, headers={"User-Agent": BROWSER_USER_AGENT}, timeout=30)
    except requests.RequestException:
        return None
    if not resp.ok:
        return None
    with open(raw, "wb") as f:
        f.write(resp.content)
    # Same size and format as a video frame, whatever the CDN served
    return extract_frame(raw, 0, out)


def fetch_slides(info: dict, tmpdir: str, frames_dir: str) -> list[str]:
    """Download a photo post's slides. Returns [] if it has none."""
    urls = slide_urls(info)
    if not urls:
        return []
    raws = [os.path.join(tmpdir, f"slide_{i + 1}") for i in range(len(urls))]
    outs = [os.path.join(frames_dir, f"frame_{i + 1}.jpg") for i in range(len(urls))]
    with ThreadPoolExecutor(max_workers=5) as pool:
        results = list(pool.map(download_slide, urls, raws, outs))
    return [p for p in results if p]


def run_ytdlp(cmd: list[str], deadline: float) -> subprocess.CompletedProcess:
    """Run yt-dlp, trying again when the site rate-limits us. Instagram does
    that to shared hosts on and off, and refuses within a second."""
    for delay in [*RATE_LIMIT_DELAYS, None]:
        dl = subprocess.run(
            cmd, capture_output=True, text=True,
            timeout=max(1, deadline - time.monotonic()),
        )
        if delay is None or dl.returncode == 0 or not _is_rate_limited(dl.stderr):
            break
        time.sleep(delay)
    return dl


def parse_info(stdout: str) -> dict:
    """The post as yt-dlp printed it, or {} if it printed none."""
    try:
        info = json.loads(stdout)
    except ValueError:
        return {}
    return info if isinstance(info, dict) else {}


def read_caption(info: dict) -> str:
    """The post's caption (or title), trimmed. Empty when there is none: it is
    a bonus, never a reason to fail an import."""
    text = info.get("description") or info.get("title") or ""
    return text.strip()[:2000] if isinstance(text, str) else ""


def read_author(info: dict) -> str:
    """Who posted it, as yt-dlp names them (on TikTok, the handle). Empty when
    unknown; like the caption, it never fails an import."""
    for key in ("uploader", "channel", "uploader_id", "creator"):
        name = info.get(key)
        # Some platforms' ids are bare numbers, which name nobody
        if isinstance(name, str) and name.strip() and not name.strip().isdigit():
            return name.strip()[:80]
    return ""


@app.get("/health")
def health():
    # Report the running yt-dlp version so a deploy can be verified from the
    # browser (whether this build has the current extractor + import fix).
    try:
        from yt_dlp.version import __version__ as ytdlp_version
    except Exception:
        ytdlp_version = "unknown"
    return {
        "status": "ok",
        "ytdlp_version": ytdlp_version,
        "instagram_cookies_configured": bool(INSTAGRAM_COOKIES),
    }


@app.post("/extract")
def extract_video(req: ExtractRequest):
    if not is_supported_url(req.url):
        raise HTTPException(status_code=400, detail="Only TikTok and Instagram URLs are supported")

    with tempfile.TemporaryDirectory() as tmpdir:
        video_path = os.path.join(tmpdir, "video.mp4")

        base_cmd = [
            "yt-dlp", "--no-playlist", "--no-warnings",
            "--user-agent", BROWSER_USER_AGENT,
        ]

        # Instagram often requires authentication — pass cookies if provided
        if INSTAGRAM_COOKIES and is_instagram_url(req.url):
            cookie_path = os.path.join(tmpdir, "cookies.txt")
            with open(cookie_path, "w") as cf:
                cf.write(INSTAGRAM_COOKIES)
            base_cmd += ["--cookies", cookie_path]

        # Read the post first: its caption, and whether it is a video or
        # photos. The video then downloads from this same reading, so the
        # site's page is only asked for once.
        deadline = time.monotonic() + DOWNLOAD_TIMEOUT
        info_path = os.path.join(tmpdir, "post.json")
        try:
            dl = run_ytdlp(
                [*base_cmd, "--dump-single-json", "--skip-download", "--ignore-no-formats-error", req.url],
                deadline,
            )
            info = parse_info(dl.stdout)
            if info.get("formats"):
                with open(info_path, "w", encoding="utf-8") as f:
                    json.dump(info, f)
                dl = run_ytdlp(
                    [
                        *base_cmd,
                        # Low resolution is fine — we only need frames
                        "-f", "b[height<=480]/b[height<=720]/b",
                        "--merge-output-format", "mp4",
                        "-o", video_path,
                        "--load-info-json", info_path,
                    ],
                    deadline,
                )
        except subprocess.TimeoutExpired:
            raise HTTPException(status_code=504, detail="Video download timed out")

        frames_dir = os.path.join(tmpdir, "frames")
        os.makedirs(frames_dir)
        frame_paths = []

        # An Instagram carousel or photo has slides, which stand in for frames
        if is_instagram_url(req.url) and info and not info.get("formats"):
            frame_paths = fetch_slides(info, tmpdir, frames_dir)
        elif dl.returncode == 0 and os.path.exists(video_path):
            frame_paths = extract_frames(video_path, frames_dir)
            if not frame_paths:
                raise HTTPException(status_code=500, detail="Failed to extract frames from video")

        if not frame_paths:
            error_msg = _summarize_ytdlp_error(dl.stderr or "no video formats found", req.url)
            raise HTTPException(status_code=400, detail=f"Could not import this post: {error_msg}")

        # Upload all frames in parallel
        with ThreadPoolExecutor(max_workers=5) as pool:
            results = list(pool.map(upload_frame, frame_paths))

        frame_urls = [u for u in results if u]

        if not frame_urls:
            raise HTTPException(status_code=500, detail="Failed to upload frames")

        return {
            "frameUrls": frame_urls,
            "thumbnailUrl": frame_urls[0],
            "caption": read_caption(info),
            "author": read_author(info),
        }
