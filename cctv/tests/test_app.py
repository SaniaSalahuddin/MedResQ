import json
import sys
import time
from io import BytesIO
from pathlib import Path
from urllib.error import HTTPError

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from app import config  # noqa: E402
from app import dispatcher  # noqa: E402
from app import engine  # noqa: E402
from app.incidents import IncidentTracker  # noqa: E402
from app.main import create_app  # noqa: E402
from app.sources import mask  # noqa: E402


class FakeDetector:
    names, device = ["fake"], "cpu"

    def predict(self, frames):
        return 0.95


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(config, "VIDEOS_DIR", tmp_path / "videos")
    monkeypatch.setattr(config, "EVIDENCE_DIR", tmp_path / "evidence")
    with TestClient(create_app(FakeDetector())) as c:
        yield c


def test_tracker_needs_consecutive_hits_and_cooldown():
    t = IncidentTracker(0.7, 2, 10)
    assert [t.update(p, i * 2) for i, p in enumerate([0.9, 0.1, 0.8, 0.8])] == [None, None, None, "open"]
    assert t.update(0.1, 10) is None
    assert t.update(0.1, 20) == "close"


def test_api_is_public(client):
    for url in ("/api/cameras", "/api/alerts", "/api/settings", "/api/alerts.csv"):
        assert client.get(url).status_code == 200


def test_rejects_unsafe_sources_and_masks_passwords(client):
    for source in ("/etc/passwd", "file:../cctv.db", "concat:a|b"):
        assert client.post("/api/cameras", json={"name": "x", "source": source}).status_code == 422
    assert mask("rtsp://admin:s3cret@10.0.0.2:554/s") == "rtsp://***@10.0.0.2:554/s"


def test_camera_location_is_saved_and_coordinates_must_be_paired(client):
    client.app.state.engine.start_camera = lambda cam: None
    missing_longitude = client.post(
        "/api/cameras", json={"name": "Junction", "source": "webcam:0", "lat": 32.08}
    )
    assert missing_longitude.status_code == 422

    created = client.post(
        "/api/cameras",
        json={"name": "Junction", "source": "webcam:0", "lat": 32.08, "lng": 72.67},
    )
    assert created.status_code == 201
    camera = client.get("/api/cameras").json()[0]
    assert (camera["lat"], camera["lng"]) == (32.08, 72.67)


def test_dispatcher_payload_includes_detection_evidence_and_idempotency(monkeypatch):
    sent = {}

    class Response:
        status = 201

        def read(self):
            return b'{"id":"simulated-incident-17"}'

        def __enter__(self):
            return self

        def __exit__(self, *_):
            return False

    def fake_urlopen(request, timeout):
        sent["request"] = request
        sent["timeout"] = timeout
        return Response()

    monkeypatch.setattr(dispatcher, "urlopen", fake_urlopen)
    incident_id = dispatcher.send_incident(
        {"id": 17, "created_at": 1_800_000_000, "peak": 0.91, "threshold": 0.7, "snapshot": "abc.jpg"},
        {"name": "Main junction", "lat": 32.08, "lng": 72.67},
        "http://dispatcher/api/v1/incidents",
        "test-key",
        "http://cctv.example",
    )

    assert incident_id == "simulated-incident-17"
    request = sent["request"]
    payload = json.loads(request.data)
    assert request.get_header("X-api-key") == "test-key"
    assert request.get_header("Idempotency-key") == "cctv-alert-17"
    assert payload["location"] == {
        "lat": 32.08,
        "lng": 72.67,
        "address": "CCTV live camera: Main junction",
    }
    assert payload["reporter"]["name"] == "CCTV live camera: Main junction"
    assert payload["ai"]["confidence"] == 0.91
    assert payload["ai"]["severity"] == "Severe"
    assert payload["media"]["imageUrl"] == "http://cctv.example/evidence/abc.jpg"
    assert payload["priority"] == "P1"
    assert "dispatcher verification" in payload["ai"]["symptoms"]
    assert "assign an ambulance" in payload["ai"]["symptoms"]


def test_dispatcher_rejection_includes_actionable_error(monkeypatch):
    def reject_request(*_args, **_kwargs):
        raise HTTPError(
            "http://dispatcher/api/v1/incidents",
            401,
            "Unauthorized",
            {},
            BytesIO(b'{"message":"Valid X-API-Key required"}'),
        )

    monkeypatch.setattr(dispatcher, "urlopen", reject_request)
    with pytest.raises(dispatcher.DispatcherDeliveryError, match="HTTP 401: Valid X-API-Key required"):
        dispatcher.send_incident(
            {"id": 19, "created_at": 1_800_000_000, "peak": 0.9, "threshold": 0.7, "snapshot": "abc.jpg"},
            {"name": "Main junction", "lat": 32.08, "lng": 72.67},
            "http://dispatcher/api/v1/incidents",
            "wrong-key",
            "http://cctv.example",
        )


def test_alert_shows_dispatcher_delivery_or_missing_location(client, monkeypatch):
    db = client.app.state.db
    monkeypatch.setattr(config, "DISPATCHER_URL", "http://dispatcher/api/v1/incidents")
    monkeypatch.setattr(config, "DISPATCHER_API_KEY", "test-key")
    missing_location_id = db.execute(
        "INSERT INTO cameras(name,source,lat,lng) VALUES(?,?,?,?)", ("No GPS", "webcam:0", None, None)
    )
    missing_location_worker = engine.CameraWorker(
        db.query("SELECT * FROM cameras WHERE id=?", (missing_location_id,))[0], db
    )
    missing_location_worker._raise_alert(0.9, 1, b"snapshot")

    missing_alert = client.get("/api/alerts").json()[0]
    assert missing_alert["dispatcher_status"] == "missing_location"
    assert "latitude and longitude" in missing_alert["dispatcher_error"]

    camera_id = db.execute(
        "INSERT INTO cameras(name,source,lat,lng) VALUES(?,?,?,?)", ("Has GPS", "webcam:0", 32.08, 72.67)
    )
    monkeypatch.setattr(engine, "send_incident", lambda *args: "simulated-incident-18")
    worker = engine.CameraWorker(db.query("SELECT * FROM cameras WHERE id=?", (camera_id,))[0], db)
    worker._raise_alert(0.93, 1, b"snapshot")

    deadline = time.time() + 5
    delivered = []
    while time.time() < deadline:
        delivered = client.get("/api/alerts").json()
        if delivered[0]["dispatcher_status"] == "sent":
            break
        time.sleep(0.05)
    assert delivered[0]["dispatcher_status"] == "sent"
    assert delivered[0]["dispatcher_incident_id"] == "simulated-incident-18"


def test_recording_to_reviewed_alert_with_clip(client, tmp_path):
    video = tmp_path / "in.mp4"
    out = cv2.VideoWriter(str(video), cv2.VideoWriter_fourcc(*"mp4v"), 20, (320, 240))
    for i in range(160):
        out.write(np.full((240, 320, 3), i % 255, np.uint8))
    out.release()
    name = client.post("/api/videos", files={"file": ("in.mp4", video.read_bytes())}).json()["name"]
    assert client.post("/api/cameras", json={"name": "Test", "source": f"file:{name}"}).status_code == 201
    deadline = time.time() + 30
    alerts = []
    while time.time() < deadline and not (alerts and alerts[0]["clip"]):
        time.sleep(0.5)
        alerts = client.get("/api/alerts").json()
    assert len(alerts) == 1 and alerts[0]["clip"]
    clip = client.get(f"/api/evidence/{alerts[0]['clip']}")
    assert clip.status_code == 200 and len(clip.content) > 1000
    assert client.patch(f"/api/alerts/{alerts[0]['id']}", json={"status": "confirmed"}).status_code == 200
    assert "confirmed" in client.get("/api/alerts.csv").text
