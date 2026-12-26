import cv2
import numpy as np

from .config import FRAMES, HEIGHT, WIDTH


def letterbox(frame: np.ndarray) -> np.ndarray:
    """Resize keeping aspect ratio and pad with black. Input and output are BGR."""
    s = min(WIDTH / frame.shape[1], HEIGHT / frame.shape[0])
    nw, nh = min(WIDTH, round(frame.shape[1] * s)), min(HEIGHT, round(frame.shape[0] * s))
    out = np.zeros((HEIGHT, WIDTH, 3), np.uint8)
    x, y = (WIDTH - nw) // 2, (HEIGHT - nh) // 2
    interp = cv2.INTER_AREA if s < 1 else cv2.INTER_LINEAR
    out[y:y + nh, x:x + nw] = cv2.resize(frame, (nw, nh), interpolation=interp)
    return out


def sample_indices(n: int) -> np.ndarray:
    return np.linspace(0, n - 1, FRAMES).astype(int)
