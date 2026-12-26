import sqlite3
import threading
import time
from pathlib import Path

from . import config

SCHEMA = """
CREATE TABLE IF NOT EXISTS cameras(
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, source TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1, loop INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS alerts(
  id INTEGER PRIMARY KEY AUTOINCREMENT, camera_id INTEGER, camera_name TEXT NOT NULL,
  created_at REAL NOT NULL, peak REAL NOT NULL, threshold REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'new', note TEXT NOT NULL DEFAULT '',
  clip TEXT, snapshot TEXT, reviewed_at REAL,
  dispatcher_status TEXT NOT NULL DEFAULT 'disabled',
  dispatcher_error TEXT, dispatcher_incident_id TEXT);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value REAL NOT NULL);
"""


class Database:
    def __init__(self, path: Path):
        self._conn = sqlite3.connect(path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._lock = threading.Lock()
        with self._lock, self._conn:
            self._conn.executescript(SCHEMA)
            columns = {row["name"] for row in self._conn.execute("PRAGMA table_info(cameras)")}
            if "lat" not in columns:
                self._conn.execute("ALTER TABLE cameras ADD COLUMN lat REAL")
            if "lng" not in columns:
                self._conn.execute("ALTER TABLE cameras ADD COLUMN lng REAL")
            alert_columns = {row["name"] for row in self._conn.execute("PRAGMA table_info(alerts)")}
            if "dispatcher_status" not in alert_columns:
                self._conn.execute(
                    "ALTER TABLE alerts ADD COLUMN dispatcher_status TEXT NOT NULL DEFAULT 'disabled'"
                )
            if "dispatcher_error" not in alert_columns:
                self._conn.execute("ALTER TABLE alerts ADD COLUMN dispatcher_error TEXT")
            if "dispatcher_incident_id" not in alert_columns:
                self._conn.execute("ALTER TABLE alerts ADD COLUMN dispatcher_incident_id TEXT")

        with self._lock, self._conn:
            have = {r["name"] for r in self._conn.execute("PRAGMA table_info(alerts)")}
            for col, kind in (("kind", "TEXT"), ("lat", "REAL"), ("lng", "REAL")):
                if col not in have:
                    self._conn.execute(f"ALTER TABLE alerts ADD COLUMN {col} {kind}")

    def query(self, sql: str, args=()) -> list[dict]:
        with self._lock:
            return [dict(r) for r in self._conn.execute(sql, args).fetchall()]

    def execute(self, sql: str, args=()) -> int:
        with self._lock, self._conn:
            return self._conn.execute(sql, args).lastrowid

    def settings(self) -> dict:
        s = {"threshold": config.DEFAULT_THRESHOLD, "confirm": config.DEFAULT_CONFIRM,
             "cooldown_s": config.DEFAULT_COOLDOWN_S}
        s.update({r["key"]: r["value"] for r in self.query("SELECT * FROM settings")})
        s["confirm"] = int(s["confirm"])
        return s

    def save_settings(self, values: dict) -> None:
        for k, v in values.items():
            self.execute("INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (k, v))

    def purge(self, days: int, evidence_dir: Path) -> None:
        if days <= 0:
            return
        cutoff = time.time() - days * 86400
        for row in self.query("SELECT clip, snapshot FROM alerts WHERE created_at < ?", (cutoff,)):
            for name in (row["clip"], row["snapshot"]):
                if name:
                    (evidence_dir / name).unlink(missing_ok=True)
        self.execute("DELETE FROM alerts WHERE created_at < ?", (cutoff,))
