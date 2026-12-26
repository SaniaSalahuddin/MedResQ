# Accident Watch

CCTV accident detection using your X3D-S checkpoint: FastAPI backend, plain HTML/JS frontend
(no build step, no CDN, works on an offline camera network).

## Run
Needs Python 3.10 to 3.13. Evidence encoding uses `ffmpeg` from PATH when available,
or the bundled binary installed with `imageio-ffmpeg`.

    python -m venv .venv
    source .venv/bin/activate          # Windows: .venv\Scripts\activate
    python -m pip install -r requirements.txt
    cp .env.example .env               # Windows: Copy-Item .env.example .env
    python run.py                      # open http://127.0.0.1:8000

Add a camera under **Cameras**: an RTSP URL, `webcam:0`, or an uploaded recording.
A webcam does not reach a Docker container without extra device mapping.
Enter both camera coordinates to let CCTV detections create dispatcher incidents. For an uploaded
recording, enter the incident coordinates in the **Videos** section before pressing **Analyze**.
Uploaded video locations are separate from production camera locations.

Testing with a 4 to 5 second dataset clip: set **Windows in a row** to 1 under Settings,
because a clip that short may only produce one window.

## How it works

    camera thread (per camera)         inference thread (shared)        browser
    capture -> 480x360 letterbox  ->   13 frames over 4 s, every 2 s -> WebSocket status
    ring buffer of recent frames       threshold + N in a row           frame polling
                                       alert + snapshot + MP4 clip      review queue

| Path | Contents |
|---|---|
| `backend/app/detector.py` | model loading and prediction; every `models/*.pt` joins an ensemble |
| `backend/app/engine.py` | camera threads, scheduler, alerts, evidence |
| `backend/app/main.py` | REST API, WebSocket, security |
| `frontend/` | dashboard |
| `tools/measure.py` | false alarms per hour on your own footage |

## What to expect from the model
From your saved predictions for baseline seed 4, one window per clip:

| Threshold | Test: accidents caught | Test: false alarms | Val: caught | Val: false alarms |
|---|---|---|---|---|
| 0.5 | 104 / 116 | 24 / 116 | 48 / 56 | 7 / 56 |
| 0.7 (default) | 95 / 116 | 16 / 116 | 44 / 56 | 3 / 56 |

* The "2 windows in a row" default has **not** been measured. Clip results cannot show its effect.
* Accident clips are not the same as hours of live road. Before relying on alerts, run
  `python tools/measure.py folder_of_normal_traffic/` on footage from your own cameras, and
  separately check that known accidents are still caught at the settings you pick.
* Seed 4 has the best test score of your baseline seeds but the lowest validation score (86.6%),
  so do not treat 84.48% as what it will do on new footage.
* This assists an operator. It should not call emergency services on its own.

## Speed
About 1.5 to 2.5 s per window on a 2-core CPU, against a 2 s stride, so a CPU handles roughly one
camera. Use an NVIDIA GPU for more (install the matching CUDA build of torch). If the header shows
a window time times camera count above 2000 ms, windows are being skipped.

## Settings (environment variables)
`CCTV_HOST` (127.0.0.1), `CCTV_PORT` (8000), `CCTV_DATA_DIR`, `CCTV_MODELS_DIR`,
`CCTV_STRIDE_S` (2), `CCTV_RETENTION_DAYS` (30, deletes old alerts and clips, 0 keeps all),
`CCTV_WEBHOOK_URL` (JSON POST per alert), `CCTV_MAX_UPLOAD_MB` (500).

### Dispatcher integration

To send each new CCTV detection to the ResQ-Sim dispatcher, copy `.env.example` to `.env` and
set the API key to the same value as `MEDRESQ_API_KEY` in `simulator/backend/.env`. CCTV loads
this file on startup; restart it after changing settings. Do not expose the API key in browser code.

```text
CCTV_DISPATCHER_URL=http://localhost:5001/api/v1/incidents
CCTV_DISPATCHER_API_KEY=medresq-dev-key
CCTV_PUBLIC_URL=http://localhost:8000
```

Configure `CCTV_PUBLIC_URL`
to a URL the dispatcher browser can reach; it hosts the detection snapshot. Each camera also needs
latitude and longitude. An alert is sent once per detected event, with a confidence score, camera
name/location, timestamp, and snapshot. ResQ-Sim shows it live to signed-in dispatchers, where the
operator can review the evidence and accept or mark a false alarm. Detection is not confirmation;
this connection does not automatically dispatch an ambulance. ResQ-Sim is a simulation and is not
connected to real emergency services. The CCTV Alerts view shows whether a detection was sent, and
displays the delivery error when it was not.

## Before production
* Put it behind HTTPS (Caddy or nginx). Do not expose port 8000 to the internet.
* Camera URLs, including their passwords, are stored unencrypted in `data/cctv.db`. Restrict that folder.
* Run a single server process, since camera threads live inside it.

## Tests
    pip install -r requirements-dev.txt
    pytest -q
