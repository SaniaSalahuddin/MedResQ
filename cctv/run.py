"""Start the server:  python run.py"""
import os
import sys
from pathlib import Path

import uvicorn

sys.path.insert(0, str(Path(__file__).parent / "backend"))
from app.main import create_app  # noqa: E402

if __name__ == "__main__":
    uvicorn.run(create_app(), host=os.getenv("CCTV_HOST", "127.0.0.1"), port=int(os.getenv("CCTV_PORT", 8000)))
