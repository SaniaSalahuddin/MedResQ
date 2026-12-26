import threading
from pathlib import Path

import cv2
import numpy as np
import torch
from torch import nn
from pytorchvideo.models.hub import x3d_s

from .preprocess import sample_indices


class Detector:
    """X3D-S binary classifier. Every *.pt in the models folder joins an ensemble."""

    def __init__(self, models_dir: Path):
        paths = sorted(models_dir.glob("*.pt"))
        if not paths:
            raise RuntimeError(f"No .pt checkpoint found in {models_dir}")
        self.device = "cuda" if torch.cuda.is_available() else "cpu"
        self.names = [p.name for p in paths]
        self.models = [self._load(p) for p in paths]
        self._lock = threading.Lock()

    def _load(self, path: Path) -> nn.Module:
        model = x3d_s(pretrained=False)
        model.blocks[5].proj = nn.Linear(2048, 2)
        model.blocks[5].activation = None
        model.load_state_dict(torch.load(path, map_location="cpu", weights_only=True))
        return model.to(self.device).eval()

    def predict(self, frames: list[np.ndarray]) -> float:
        """frames: letterboxed BGR frames covering one window, oldest first."""
        clip = np.stack([cv2.cvtColor(frames[i], cv2.COLOR_BGR2RGB) for i in sample_indices(len(frames))])
        x = torch.from_numpy(clip).permute(3, 0, 1, 2)[None].to(self.device).float()
        x = (x / 255 - 0.45) / 0.225
        with self._lock, torch.inference_mode(), torch.autocast(self.device, enabled=self.device == "cuda"):
            probs = [torch.softmax(m(x).float(), 1)[0, 1].item() for m in self.models]
        return float(np.mean(probs))
