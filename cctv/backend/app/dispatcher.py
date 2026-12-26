"""Send CCTV detections to the ResQ-Sim incident intake API."""
import json
import logging
from datetime import datetime, timezone
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

log = logging.getLogger("cctv.dispatcher")


class DispatcherDeliveryError(Exception):
    """A configured dispatcher could not accept a CCTV incident."""


def _kind(camera: dict) -> str:
    source = str(camera.get("source") or "")
    return "uploaded video" if source.startswith("file:") else "live camera"


def _priority(peak: float) -> tuple[str, str]:
    if peak >= 0.90:
        return "P1", "Severe"
    if peak >= 0.75:
        return "P2", "Moderate"
    return "P3", "Mild"


def send_incident(alert: dict, camera: dict, endpoint: str, api_key: str, public_url: str) -> str:
    snapshot_url = f"{public_url.rstrip('/')}/evidence/{alert['snapshot']}"
    kind = _kind(camera)
    priority, severity = _priority(float(alert["peak"]))
    when = datetime.fromtimestamp(alert["created_at"], timezone.utc).isoformat()
    confidence = float(alert["peak"])
    lines = [
        f"{kind.capitalize()} detection at {when}.",
        f"Camera {camera['name']} at {camera['lat']:.5f}, {camera['lng']:.5f}.",
        (
            f"Model confidence {confidence:.2f} ({round(confidence * 100)}%), "
            f"threshold {float(alert['threshold']):.2f}, priority {priority}, severity {severity}."
        ),
    ]
    video_time = alert.get("video_time_s")
    if video_time is not None:
        lines.append(f"Found {float(video_time):.1f}s into the uploaded recording.")
    lines.append(
        "Review the snapshot, accept the case, and assign an ambulance. "
        "Detection requires dispatcher verification."
    )
    payload = {
        "externalId": f"CCTV-{alert['id']}",
        "reporter": {"name": f"CCTV {kind}: {camera['name']}"},
        "location": {
            "lat": camera["lat"],
            "lng": camera["lng"],
            "address": f"CCTV {kind}: {camera['name']}",
        },
        "victimCount": 1,
        "consciousness": "unknown",
        "ai": {
            "woundType": "Traffic accident (CCTV)",
            "severity": severity,
            "confidence": alert["peak"],
            "symptoms": " ".join(lines),
            "entities": {
                "injuryType": "traffic accident",
                "reportedSeverity": severity,
                "source": kind,
                "camera": camera["name"],
                "confidencePercent": round(confidence * 100),
                "priority": priority,
                "videoTimeSeconds": None if video_time is None else float(video_time),
                "lat": camera["lat"],
                "lng": camera["lng"],
                "panicIndicators": ["cctv", kind.replace(" ", "-"), priority],
            },
        },
        "media": {"imageUrl": snapshot_url},
        "priority": priority,
    }
    request = Request(
        endpoint,
        data=json.dumps(payload).encode(),
        headers={
            "Content-Type": "application/json",
            "X-API-Key": api_key,
            "Idempotency-Key": f"cctv-alert-{alert['id']}",
        },
    )
    try:
        with urlopen(request, timeout=10) as response:
            if response.status not in (200, 201):
                raise DispatcherDeliveryError(f"Dispatcher returned HTTP {response.status}")
            try:
                result = json.loads(response.read())
            except json.JSONDecodeError as exc:
                raise DispatcherDeliveryError("Dispatcher returned an invalid response") from exc
        incident_id = result.get("id") if isinstance(result, dict) else None
        if not incident_id:
            raise DispatcherDeliveryError("Dispatcher response did not include an incident ID")
        return str(incident_id)
    except HTTPError as exc:
        try:
            response = json.loads(exc.read())
            detail = response.get("message") or response.get("detail") or exc.reason
        except (ValueError, AttributeError):
            detail = exc.reason
        raise DispatcherDeliveryError(f"Dispatcher returned HTTP {exc.code}: {detail}") from exc
    except (URLError, OSError, ValueError) as exc:
        raise DispatcherDeliveryError(str(exc)) from exc
