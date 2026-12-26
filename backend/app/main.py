import asyncio
import csv
import io
import logging
import re
import time
from contextlib import asynccontextmanager
from urllib.parse import urlsplit
from typing import Literal

from fastapi import FastAPI, HTTPException, Request, Response, UploadFile, WebSocket
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, model_validator

from . import config
from .db import Database
from .engine import Engine
from .sources import mask, resolve

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
VIDEO_EXT = (".mp4", ".avi", ".mov", ".mkv")


class CameraIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    source: str = Field(min_length=1, max_length=500)
    loop: bool = False
    lat: float | None = Field(default=None, ge=-90, le=90)
    lng: float | None = Field(default=None, ge=-180, le=180)

    @model_validator(mode="after")
    def validate_coordinates(self):
        if (self.lat is None) != (self.lng is None):
            raise ValueError("Provide both latitude and longitude for dispatcher alerts")
        return self


class Enabled(BaseModel):
    enabled: bool


class Review(BaseModel):
    status: Literal["new", "confirmed", "false_alarm"]
    note: str = Field(default="", max_length=500)


class Settings(BaseModel):
    threshold: float = Field(ge=0.05, le=0.99)
    confirm: int = Field(ge=1, le=5)
    cooldown_s: float = Field(ge=0, le=600)


def create_app(detector=None) -> FastAPI:
    for d in (config.DATA_DIR, config.VIDEOS_DIR, config.EVIDENCE_DIR):
        d.mkdir(parents=True, exist_ok=True)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        det = detector
        if det is None:
            from .detector import Detector
            det = Detector(config.MODELS_DIR)
        app.state.db = Database(config.DATA_DIR / "cctv.db")
        app.state.engine = Engine(app.state.db, det)
        app.state.engine.start()
        yield
        app.state.engine.stop()

    app = FastAPI(title="CCTV Accident Detection", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Content-Security-Policy"] = "default-src 'self'; img-src 'self' data:"
        if request.url.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    # ---------- public ----------
    @app.get("/api/health")
    def health(request: Request):
        configured = bool(config.DISPATCHER_URL and config.DISPATCHER_API_KEY)
        return {
            "ok": request.app.state.engine.thread.is_alive(),
            "dispatcher_configured": configured,
            "dispatcher_incomplete": bool(config.DISPATCHER_URL or config.DISPATCHER_API_KEY) and not configured,
        }

    # ---------- cameras ----------
    def camera_or_404(request: Request, cam_id: int) -> dict:
        rows = request.app.state.db.query("SELECT * FROM cameras WHERE id=?", (cam_id,))
        if not rows:
            raise HTTPException(404, "Camera not found")
        return rows[0]

    @app.get("/api/cameras")
    def cameras(request: Request):
        rows = request.app.state.db.query("SELECT * FROM cameras ORDER BY id")
        return [{**r, "source": mask(r["source"])} for r in rows]

    @app.post("/api/cameras", status_code=201)
    def add_camera(body: CameraIn, request: Request):
        try:
            resolve(body.source.strip())
        except ValueError as exc:
            raise HTTPException(422, str(exc))
        cam_id = request.app.state.db.execute(
            "INSERT INTO cameras(name,source,loop,lat,lng) VALUES(?,?,?,?,?)",
            (body.name.strip(), body.source.strip(), int(body.loop), body.lat, body.lng))
        request.app.state.engine.start_camera(camera_or_404(request, cam_id))
        return {"id": cam_id}

    @app.patch("/api/cameras/{cam_id}")
    def toggle_camera(cam_id: int, body: Enabled, request: Request):
        camera_or_404(request, cam_id)
        request.app.state.db.execute("UPDATE cameras SET enabled=? WHERE id=?", (int(body.enabled), cam_id))
        if body.enabled:
            request.app.state.engine.start_camera(camera_or_404(request, cam_id))
        else:
            request.app.state.engine.stop_camera(cam_id)
        return {"ok": True}

    @app.delete("/api/cameras/{cam_id}")
    def delete_camera(cam_id: int, request: Request):
        camera_or_404(request, cam_id)
        request.app.state.engine.stop_camera(cam_id)
        request.app.state.db.execute("DELETE FROM cameras WHERE id=?", (cam_id,))
        return {"ok": True}

    @app.get("/api/cameras/{cam_id}/frame.jpg")
    def frame(cam_id: int, request: Request):
        worker = request.app.state.engine.workers.get(cam_id)
        if not worker or not worker.latest_jpeg:
            raise HTTPException(404, "No frame yet")
        return Response(worker.latest_jpeg, media_type="image/jpeg")

    # ---------- videos ----------
    @app.get("/api/videos")
    def videos():
        rows = []
        for path in config.VIDEOS_DIR.iterdir():
            if path.suffix.lower() not in VIDEO_EXT:
                continue
            stat = path.stat()
            rows.append({"name": path.name, "bytes": stat.st_size, "modified": stat.st_mtime})
        rows.sort(key=lambda row: row["modified"], reverse=True)
        return rows

    @app.post("/api/videos", status_code=201)
    def upload(file: UploadFile):
        name = re.sub(r"[^A-Za-z0-9._-]", "_", file.filename or "").lstrip(".")[-100:]
        if not name.lower().endswith(VIDEO_EXT):
            raise HTTPException(422, "Only mp4, avi, mov or mkv files")
        path = config.VIDEOS_DIR / f"{int(time.time() * 1000)}_{name}"
        size = 0
        with path.open("wb") as out:
            while chunk := file.file.read(1 << 20):
                size += len(chunk)
                if size > config.MAX_UPLOAD_MB << 20:
                    path.unlink()
                    raise HTTPException(413, f"File is larger than {config.MAX_UPLOAD_MB} MB")
                out.write(chunk)
        return {"name": path.name}
    @app.delete("/api/videos/{name}")
    def delete_video(name: str, request: Request):
        path = (config.VIDEOS_DIR / name).resolve()
        if path.parent != config.VIDEOS_DIR.resolve() or not path.is_file():
            raise HTTPException(404, "Video not found")
        title, size = re.sub(r"^\d+_", "", path.name), path.stat().st_size
        db = request.app.state.db
        # Delete this video and any repeat uploads of it. Alerts are kept.
        for other in list(config.VIDEOS_DIR.iterdir()):
            if re.sub(r"^\d+_", "", other.name) == title and other.stat().st_size == size:
                for cam in db.query("SELECT id FROM cameras WHERE source=?", (f"file:{other.name}",)):
                    request.app.state.engine.stop_camera(cam["id"])
                    db.execute("DELETE FROM cameras WHERE id=?", (cam["id"],))
                other.unlink()
        return {"ok": True}
    # ---------- alerts ----------
    @app.get("/api/alerts")
    def alerts(request: Request, status: str = "", limit: int = 100):
        where, args = ("WHERE status=?", [status]) if status else ("", [])
        return request.app.state.db.query(
            f"SELECT * FROM alerts {where} ORDER BY id DESC LIMIT ?", (*args, max(1, min(limit, 500))))

    @app.patch("/api/alerts/{alert_id}")
    def review(alert_id: int, body: Review, request: Request):
        db = request.app.state.db
        if not db.query("SELECT id FROM alerts WHERE id=?", (alert_id,)):
            raise HTTPException(404, "Alert not found")
        db.execute("UPDATE alerts SET status=?, note=?, reviewed_at=? WHERE id=?",
                   (body.status, body.note, time.time(), alert_id))
        return {"ok": True}

    @app.get("/api/alerts.csv")
    def export(request: Request):
        out = io.StringIO()
        cols = ["id", "camera_name", "created_at", "peak", "threshold", "status", "note", "clip"]
        writer = csv.DictWriter(out, cols, extrasaction="ignore")
        writer.writeheader()
        for row in request.app.state.db.query("SELECT * FROM alerts ORDER BY id"):
            # stop spreadsheet programs from treating text as a formula
            for k in ("camera_name", "note"):
                if row[k].startswith(("=", "+", "-", "@")):
                    row[k] = "'" + row[k]
            writer.writerow(row)
        return Response(out.getvalue(), media_type="text/csv",
                        headers={"Content-Disposition": "attachment; filename=alerts.csv"})

    @app.get("/api/evidence/{name}")
    @app.get("/evidence/{name}")
    @app.get("/api/evidence/{name}")
    def evidence(name: str):
        path = config.EVIDENCE_DIR / name
        if not re.fullmatch(r"[0-9a-f]{32}\.(mp4|jpg)", name) or not path.is_file():
            raise HTTPException(404, "Not found")
        return FileResponse(path)

    # ---------- settings ----------
    @app.get("/api/settings")
    def get_settings(request: Request):
        det = request.app.state.engine.detector
        return {**request.app.state.db.settings(), "models": det.names, "device": det.device}

    @app.put("/api/settings")
    def put_settings(body: Settings, request: Request):
        request.app.state.db.save_settings(body.model_dump())
        return {"ok": True}

    # ---------- live status ----------
    @app.websocket("/ws")
    async def ws(socket: WebSocket):
        origin = socket.headers.get("origin")
        if origin and urlsplit(origin).netloc != socket.headers.get("host"):
            return await socket.close(code=4403)
        await socket.accept()
        engine, db = socket.app.state.engine, socket.app.state.db
        try:
            while True:
                top = db.query(
                    "SELECT COALESCE(MAX(id),0) AS id, COALESCE(SUM(status='new'),0) AS unreviewed, "
                    "COUNT(clip) AS clips, "
                    "COALESCE(SUM(dispatcher_status='sent'),0) AS dispatcher_sent, "
                    "COALESCE(SUM(dispatcher_status='failed'),0) AS dispatcher_failed, "
                    "COALESCE(SUM(dispatcher_status='sending'),0) AS dispatcher_sending "
                    "FROM alerts"
                )[0]
                await socket.send_json({
                    "cameras": [w.snapshot_state() for w in list(engine.workers.values())],
                    "alerts": top,
                    "inference_ms": round(engine.inference_ms),
                    "threshold": db.settings()["threshold"],
                    "dispatcher": {
                        "configured": bool(config.DISPATCHER_URL and config.DISPATCHER_API_KEY),
                    },
                })
                await asyncio.sleep(0.25)
            await socket.close(code=4401)
        except Exception:  # client went away
            pass

    @app.exception_handler(Exception)
    async def unhandled(request: Request, exc: Exception):
        logging.getLogger("cctv").exception("unhandled error")
        return JSONResponse({"detail": "Internal error"}, 500)

    app.mount("/", StaticFiles(directory=config.FRONTEND_DIR, html=True), name="ui")
    return app
