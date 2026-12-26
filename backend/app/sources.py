"""Camera source validation. Only these forms are accepted."""
from urllib.parse import urlsplit, urlunsplit

from . import config


def resolve(source: str):
    """Returns (cv2 capture argument, is_file). Raises ValueError for anything else."""
    if source.startswith(("rtsp://", "rtsps://", "http://", "https://")):
        if not urlsplit(source).hostname:
            raise ValueError("Stream URL has no host")
        return source, False
    if source.startswith("webcam:") and source[7:].isdigit():
        return int(source[7:]), False
    if source.startswith("file:"):
        name = source[5:]
        path = (config.VIDEOS_DIR / name).resolve()
        if path.parent != config.VIDEOS_DIR.resolve() or not path.is_file():
            raise ValueError("Video file not found. Upload it first.")
        return str(path), True
    raise ValueError("Use rtsp://, http(s)://, webcam:0 or an uploaded video")


def mask(source: str) -> str:
    """Hide credentials embedded in stream URLs."""
    parts = urlsplit(source)
    if parts.password is None and parts.username is None:
        return source
    host = parts.netloc.rsplit("@", 1)[1]
    return urlunsplit(parts._replace(netloc=f"***@{host}"))
