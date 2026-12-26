import logging
import shutil
import subprocess
from pathlib import Path

from .config import SAMPLE_FPS

log = logging.getLogger("cctv.evidence")


def _ffmpeg_executable() -> str:
    executable = shutil.which("ffmpeg")
    if executable:
        return executable
    try:
        import imageio_ffmpeg
    except ImportError as exc:
        raise RuntimeError(
            "ffmpeg is not on PATH and imageio-ffmpeg is not installed; "
            "run python -m pip install -r requirements.txt"
        ) from exc
    return imageio_ffmpeg.get_ffmpeg_exe()


def write_clip(jpegs: list[bytes], path: Path) -> bool:
    """Encode JPEG frames to a browser-playable H.264 MP4 using ffmpeg."""
    try:
        ffmpeg = _ffmpeg_executable()
        cmd = [ffmpeg, "-y", "-loglevel", "error", "-f", "image2pipe", "-c:v", "mjpeg",
               "-framerate", str(SAMPLE_FPS), "-i", "-", "-c:v", "libx264", "-preset", "veryfast",
               "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(path)]
        subprocess.run(cmd, input=b"".join(jpegs), check=True, timeout=120, capture_output=True)
        return True
    except (OSError, RuntimeError, subprocess.SubprocessError) as exc:
        log.error("Could not write evidence clip %s: %s", path.name, exc)
        return False
