"""False alarms per hour on footage that contains NO accidents, at several settings.

    python tools/measure.py path/to/normal_videos_or_folder
"""
import sys
from pathlib import Path

import cv2

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from app import config  # noqa: E402
from app.detector import Detector  # noqa: E402
from app.incidents import IncidentTracker  # noqa: E402
from app.preprocess import letterbox  # noqa: E402


def scores(detector, path):
    """Yields (seconds, score) using the same windowing as the live service."""
    cap = cv2.VideoCapture(str(path))
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    buf, i, next_sample, next_eval = [], 0, 0.0, config.WINDOW_S - 0.2
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        t, i = i / fps, i + 1
        if t + 1e-6 < next_sample:
            continue
        next_sample += 1 / config.SAMPLE_FPS
        buf = [(s, f) for s, f in buf if t - s <= config.WINDOW_S] + [(t, letterbox(frame))]
        if t >= next_eval:
            next_eval = t + config.STRIDE_S
            yield t, detector.predict([f for _, f in buf])
    cap.release()


def main(target: str):
    root = Path(target)
    files = [root] if root.is_file() else sorted(p for p in root.rglob("*") if p.suffix.lower() in (".mp4", ".avi", ".mov", ".mkv"))
    if not files:
        sys.exit("No videos found")
    detector = Detector(config.MODELS_DIR)
    settings = [(th, k) for th in (0.5, 0.7, 0.8, 0.9) for k in (1, 2, 3)]
    alerts = dict.fromkeys(settings, 0)
    seconds = 0.0
    for path in files:
        series = list(scores(detector, path))
        cap = cv2.VideoCapture(str(path))
        seconds += cap.get(cv2.CAP_PROP_FRAME_COUNT) / (cap.get(cv2.CAP_PROP_FPS) or 30.0)
        for th, k in settings:
            tracker = IncidentTracker(th, k, config.DEFAULT_COOLDOWN_S)
            alerts[th, k] += sum(tracker.update(p, t) == "open" for t, p in series)
        print(f"{path.name}: {len(series)} windows")
    hours = seconds / 3600
    print(f"\n{hours * 60:.1f} minutes of footage\nthreshold  in-a-row  alerts  per hour")
    for (th, k), n in alerts.items():
        print(f"{th:9.1f}  {k:8d}  {n:6d}  {n / hours:8.1f}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
