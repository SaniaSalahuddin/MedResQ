"""Capture threads (one per camera) plus one inference scheduler shared by all cameras."""
import json
import logging
import os
import threading
import time
import urllib.request
import uuid
from collections import deque

os.environ.setdefault("OPENCV_FFMPEG_CAPTURE_OPTIONS", "rtsp_transport;tcp")
import cv2  # noqa: E402
import numpy as np  # noqa: E402

from . import config  # noqa: E402
from .db import Database  # noqa: E402
from .dispatcher import DispatcherDeliveryError, send_incident  # noqa: E402
from .evidence import write_clip  # noqa: E402
from .incidents import IncidentTracker  # noqa: E402
from .preprocess import letterbox  # noqa: E402
from .sources import resolve  # noqa: E402

log = logging.getLogger("cctv.engine")


class CameraWorker(threading.Thread):
    def __init__(self, cam: dict, db: Database):
        super().__init__(daemon=True, name=f"camera-{cam['id']}")
        self.cam, self.db = cam, db
        self.stop_event = threading.Event()
        self.lock = threading.Lock()
        self.status, self.error = "connecting", ""
        self.latest_jpeg: bytes | None = None
        self.scores: deque = deque(maxlen=60)
        self.pending: list[tuple[float, int]] = []   # (stream time when clip is complete, alert id)
        s = db.settings()
        self.tracker = IncidentTracker(s["threshold"], s["confirm"], s["cooldown_s"])
        self.alert_id: int | None = None
        self.last_alert: dict | None = None
        self.duration = 0.0
        self.epoch = 0
        self._reset()

    def _reset(self):
        """Forget buffered frames, e.g. after a reconnect or a file loop."""
        with self.lock:
            self.epoch += 1
            self.window: deque = deque()     # (t, letterboxed BGR)
            self.history: deque = deque()    # (t, jpeg)
            self.now = 0.0
            self.last_eval: float | None = None
            self.tracker.active, self.tracker.hits, self.tracker.peak = False, 0, 0.0
            self.alert_id = None

    # ---------- capture ----------
    def run(self):
        backoff = 1.0
        while not self.stop_event.is_set():
            cap = None
            try:
                target, is_file = resolve(self.cam["source"])
                cap = cv2.VideoCapture(target)
                if not cap.isOpened():
                    raise RuntimeError("Cannot open stream")
                self.status, self.error, backoff = "live", "", 1.0
                self._read(cap, is_file)
                if is_file:
                    if not self.cam["loop"]:
                        self.status = "ended"   # set first, so a late alert still saves its clip
                        self._flush()
                        return
                    self._flush()
                    self._reset()
                    continue
                raise RuntimeError("Stream dropped")
            except Exception as exc:  # a camera failure must never kill the service
                log.warning("camera %s: %s", self.cam["id"], exc)
                self.status, self.error = "offline", str(exc)
            finally:
                if cap is not None:
                    cap.release()
            self.stop_event.wait(backoff)
            backoff = min(backoff * 2, 30.0)
            self._flush()
            self._reset()

    def _read(self, cap, is_file: bool):
        fps = cap.get(cv2.CAP_PROP_FPS)
        fps = fps if 1 <= fps <= 120 else 30.0
        if is_file:
            count = cap.get(cv2.CAP_PROP_FRAME_COUNT)
            self.duration = count / fps if count and count > 0 else 0.0
        # Keep SAMPLE_FPS for the model, but do not decode the frames we throw away.
        step = max(1, int(round(fps / config.SAMPLE_FPS))) if is_file else 1
        start, index, next_sample = time.monotonic(), 0, 0.0
        while not self.stop_event.is_set():
            ok, frame = cap.read()
            if not ok:
                return
            t = index / fps if is_file else time.monotonic() - start
            index += 1
            # Uploaded recordings are decoded as fast as the machine allows.
            # Live cameras stay on the wall clock so the score matches real time.
            if is_file or t + 1e-6 >= next_sample:
                if not is_file:
                    next_sample = max(next_sample + 1 / config.SAMPLE_FPS, t)
                self._add(t, letterbox(frame))
                # Recordings wait for the model, so that no window is skipped.
                while is_file and self._due() and not self.stop_event.is_set():
                    self.stop_event.wait(0.01)
            if step > 1:
                for _ in range(step - 1):
                    if not cap.grab():
                        return
                    index += 1

    def _add(self, t: float, frame: np.ndarray):
        jpeg = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 80])[1].tobytes()
        with self.lock:
            self.now = t
            self.latest_jpeg = jpeg
            self.window.append((t, frame))
            while self.window and t - self.window[0][0] > config.WINDOW_S:
                self.window.popleft()
            self.history.append((t, jpeg))
            keep = config.PRE_EVENT_S + config.POST_EVENT_S
            while self.history and t - self.history[0][0] > keep:
                self.history.popleft()
        self._save_due_clips(t)

    def _due(self) -> bool:
        with self.lock:
            if not self.window:
                return False
            if self.last_eval is None:
                return self.now - self.window[0][0] >= config.WINDOW_S - 2 / config.SAMPLE_FPS
            return self.now - self.last_eval >= config.STRIDE_S

    # ---------- inference (called by the scheduler) ----------
    def take_window(self):
        """Returns (frames, stream time, epoch) if a new window is due, else None."""
        with self.lock:
            if not self.window:
                return None
            span = self.now - self.window[0][0]
            ended = self.status == "ended"
            full = span >= config.WINDOW_S - 2 / config.SAMPLE_FPS
            # Overlapping windows, so an accident is not split across two of them.
            stride = config.STRIDE_S
            if self.last_eval is None:
                due = full or (ended and span >= 1.0)   # short recordings get one window
            else:
                since = self.now - self.last_eval
                due = since >= stride or (ended and since >= 0.5)   # score the tail once
            if not due:
                return None
            first_and_only = ended and self.last_eval is None
            self.last_eval = self.now
            return [f for _, f in self.window], self.now, self.epoch, first_and_only

    def apply_score(self, p: float, t: float, epoch: int, single_window: bool):
        with self.lock:
            if epoch != self.epoch or self.stop_event.is_set():
                return
            self.scores.append(round(p, 3))
            s = self.db.settings()
            tr = self.tracker
            tr.threshold = s["threshold"]
            # A test upload should alert on the first window over the threshold.
            # Production cameras keep the saved "windows in a row" and cooldown.
            upload = str(self.cam.get("source") or "").startswith("file:")
            tr.confirm = 1 if single_window or upload else s["confirm"]
            # Uploads alert on the first window over the threshold, with no quiet period after.
            tr.cooldown_s = 0.0 if upload else s["cooldown_s"]
            event = tr.update(p, t)
            snapshot_jpeg = self.latest_jpeg
        if event == "open":
            self._raise_alert(p, t, snapshot_jpeg)
        elif event == "peak" and self.alert_id:
            self.db.execute("UPDATE alerts SET peak=? WHERE id=?", (p, self.alert_id))
        elif event == "close":
            self.alert_id = None

    def _raise_alert(self, p: float, t: float, jpeg: bytes):
        snapshot = f"{uuid.uuid4().hex}.jpg"
        (config.EVIDENCE_DIR / snapshot).write_bytes(jpeg)
        dispatcher_status, dispatcher_error = "disabled", None
        dispatcher_configured = bool(config.DISPATCHER_URL and config.DISPATCHER_API_KEY)
        if config.DISPATCHER_URL or config.DISPATCHER_API_KEY:
            if not dispatcher_configured:
                dispatcher_status = "configuration_error"
                dispatcher_error = "Set both CCTV_DISPATCHER_URL and CCTV_DISPATCHER_API_KEY."
            elif self.cam.get("lat") is None or self.cam.get("lng") is None:
                dispatcher_status = "missing_location"
                dispatcher_error = "Set the camera latitude and longitude."
            else:
                dispatcher_status = "sending"
        self.alert_id = self.db.execute(
            "INSERT INTO alerts(camera_id,camera_name,created_at,peak,threshold,snapshot,dispatcher_status,dispatcher_error) "
            "VALUES(?,?,?,?,?,?,?,?)",
            (self.cam["id"], self.cam["name"], time.time(), self.tracker.peak, self.tracker.threshold,
             snapshot, dispatcher_status, dispatcher_error))
        source_kind = "upload" if str(self.cam.get("source") or "").startswith("file:") else "live"
        self.db.execute("UPDATE alerts SET kind=?, lat=?, lng=? WHERE id=?",
                        (source_kind, self.cam.get("lat"), self.cam.get("lng"), self.alert_id))
        with self.lock:
            self.pending.append((t + config.POST_EVENT_S, self.alert_id))
            ended = self.status == "ended"
        upload = str(self.cam.get("source") or "").startswith("file:")
        self.last_alert = {
            "id": self.alert_id,
            "peak": round(self.tracker.peak, 3),
            "status": dispatcher_status,
            "incident_id": None,
            "error": dispatcher_error,
            "at_s": round(t, 1),
        }
        log.info("ALERT %s on %s (score %.2f)", self.alert_id, self.cam["name"], p)
        if dispatcher_status == "configuration_error":
            log.error("CCTV alert %s was not sent: %s", self.alert_id, dispatcher_error)
        elif dispatcher_status == "missing_location":
            log.warning("CCTV alert %s was not sent: %s", self.alert_id, dispatcher_error)
        elif dispatcher_status == "sending":
            alert = dict(self.db.query("SELECT * FROM alerts WHERE id=?", (self.alert_id,))[0])
            if upload:
                alert["video_time_s"] = round(t, 1)
            threading.Thread(
                target=self._send_dispatcher_incident,
                args=(alert,),
                daemon=True,
                name=f"dispatcher-alert-{self.alert_id}",
            ).start()
        if ended:
            self._flush()
        if config.WEBHOOK_URL:
            payload = {"alert_id": self.alert_id, "camera": self.cam["name"], "score": round(p, 3), "time": time.time()}
            threading.Thread(target=_post_webhook, args=(payload,), daemon=True).start()

    def _send_dispatcher_incident(self, alert: dict):
        try:
            incident_id = send_incident(
                alert, self.cam, config.DISPATCHER_URL, config.DISPATCHER_API_KEY, config.PUBLIC_URL
            )
        except DispatcherDeliveryError as exc:
            self.db.execute(
                "UPDATE alerts SET dispatcher_status='failed', dispatcher_error=? WHERE id=?",
                (str(exc)[:500], alert["id"]),
            )
            if self.last_alert and self.last_alert.get("id") == alert["id"]:
                self.last_alert = {**self.last_alert, "status": "failed", "error": str(exc)[:500]}
            log.error("CCTV alert %s dispatcher delivery failed: %s", alert["id"], exc)
        else:
            self.db.execute(
                "UPDATE alerts SET dispatcher_status='sent', dispatcher_error=NULL, "
                "dispatcher_incident_id=? WHERE id=?",
                (incident_id, alert["id"]),
            )
            if self.last_alert and self.last_alert.get("id") == alert["id"]:
                self.last_alert = {
                    **self.last_alert, "status": "sent", "incident_id": incident_id, "error": None,
                }
            log.info("CCTV alert %s sent as dispatcher incident %s", alert["id"], incident_id)

    # ---------- evidence ----------
    def _save_due_clips(self, t: float):
        with self.lock:
            due = [a for when, a in self.pending if t >= when]
            self.pending = [(w, a) for w, a in self.pending if t < w]
            frames = [j for _, j in self.history] if due else []
        for alert_id in due:
            threading.Thread(target=self._save_clip, args=(alert_id, frames), daemon=True).start()

    def _flush(self):
        self._save_due_clips(float("inf"))

    def _save_clip(self, alert_id: int, frames: list[bytes]):
        name = f"{uuid.uuid4().hex}.mp4"
        if frames and write_clip(frames, config.EVIDENCE_DIR / name):
            self.db.execute("UPDATE alerts SET clip=? WHERE id=?", (name, alert_id))

    def snapshot_state(self) -> dict:
        upload = str(self.cam.get("source") or "").startswith("file:")
        return {"id": self.cam["id"], "status": self.status, "error": self.error,
                "scores": list(self.scores), "active": self.tracker.active,
                "kind": "upload" if upload else "live", "time_s": round(self.now, 1),
                "duration_s": round(self.duration, 1),
                "file": self.cam["source"][5:] if upload else None,
                "name": self.cam.get("name"),
                "last_alert": self.last_alert}


def _post_webhook(payload: dict):
    req = urllib.request.Request(config.WEBHOOK_URL, json.dumps(payload).encode(),
                                 {"Content-Type": "application/json"})
    try:
        urllib.request.urlopen(req, timeout=10).close()
    except OSError as exc:
        log.warning("webhook failed: %s", exc)


class Engine:
    def __init__(self, db: Database, detector):
        self.db, self.detector = db, detector
        self.workers: dict[int, CameraWorker] = {}
        self.lock = threading.Lock()
        self.stop_event = threading.Event()
        self.inference_ms = 0.0
        self.thread = threading.Thread(target=self._schedule, daemon=True, name="inference")

    def start(self):
        for cam in self.db.query("SELECT * FROM cameras WHERE enabled=1"):
            self.start_camera(cam)
        self.thread.start()

    def stop(self):
        self.stop_event.set()
        for cam_id in list(self.workers):
            self.stop_camera(cam_id)

    def start_camera(self, cam: dict):
        self.stop_camera(cam["id"])
        worker = CameraWorker(cam, self.db)
        with self.lock:
            self.workers[cam["id"]] = worker
        worker.start()

    def stop_camera(self, cam_id: int):
        with self.lock:
            worker = self.workers.pop(cam_id, None)
        if worker:
            worker._flush()
            worker.stop_event.set()
            worker.join(timeout=5)

    def _schedule(self):
        purge_at = 0.0
        while not self.stop_event.is_set():
            if time.time() >= purge_at:
                self.db.purge(config.RETENTION_DAYS, config.EVIDENCE_DIR)
                purge_at = time.time() + 3600
            busy = False
            with self.lock:
                workers = list(self.workers.values())
            for worker in workers:        # round-robin, so no camera starves the others
                job = worker.take_window()
                if not job:
                    continue
                frames, t, epoch, single = job
                busy = True
                try:
                    started = time.perf_counter()
                    p = self.detector.predict(frames)
                    self.inference_ms = (time.perf_counter() - started) * 1000
                    worker.apply_score(p, t, epoch, single)
                except Exception:
                    log.exception("inference failed for camera %s", worker.cam["id"])
            if not busy:
                self.stop_event.wait(0.05)
