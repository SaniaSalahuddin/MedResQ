"""All settings come from environment variables; defaults are safe for a single machine."""
import os
from pathlib import Path
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[2]
load_dotenv(ROOT / ".env")

DATA_DIR = Path(os.getenv("CCTV_DATA_DIR", ROOT / "data"))
MODELS_DIR = Path(os.getenv("CCTV_MODELS_DIR", ROOT / "models"))
VIDEOS_DIR = DATA_DIR / "videos"
EVIDENCE_DIR = DATA_DIR / "evidence"
FRONTEND_DIR = ROOT / "frontend"

# Preprocessing. These mirror the training notebook: change them only if you retrain.
WIDTH, HEIGHT = 480, 360
FRAMES = 13
WINDOW_S = 4.0

STRIDE_S = float(os.getenv("CCTV_STRIDE_S", 2.0))
SAMPLE_FPS = 10.0          # frames kept per second for inference, live view and evidence
PRE_EVENT_S, POST_EVENT_S = 8.0, 1.0

DEFAULT_THRESHOLD = 0.70
DEFAULT_CONFIRM = 1        # one positive window raises an alert; raise this for quieter live cameras
DEFAULT_COOLDOWN_S = 6.0   # quiet time before a new incident can be raised

RETENTION_DAYS = int(os.getenv("CCTV_RETENTION_DAYS", 30))
WEBHOOK_URL = os.getenv("CCTV_WEBHOOK_URL", "")
DISPATCHER_URL = os.getenv("CCTV_DISPATCHER_URL", "")
DISPATCHER_API_KEY = os.getenv("CCTV_DISPATCHER_API_KEY", "")
PUBLIC_URL = os.getenv("CCTV_PUBLIC_URL", f"http://127.0.0.1:{os.getenv('CCTV_PORT', '8000')}")
MAX_UPLOAD_MB = int(os.getenv("CCTV_MAX_UPLOAD_MB", 500))
