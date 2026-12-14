import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { io } from "socket.io-client";
import Reports from "./Reports.jsx";
import Hospitals from "./Hospitals.jsx";
import Fleet from "./Fleet.jsx";
import { usePrefs } from "./prefs.jsx";
import { alarm } from "./sound.js";
import { API, DEV_KEY, api, post } from "./api.js";
const STEPS = [
  "RECEIVED",
  "ACCEPTED",
  "AMBULANCE_ASSIGNED",
  "EN_ROUTE_TO_SCENE",
  "ARRIVED_AT_SCENE",
  "TRANSPORTING",
  "ARRIVED_AT_HOSPITAL",
  "COMPLETED",
];
const TERM = ["COMPLETED", "REJECTED", "CANCELLED", "TIMED_OUT", "FALSE_ALARM"];
const AMB_SVG =
  '<svg viewBox="0 0 24 44" width="24" height="44"><rect x="3" y="2" width="18" height="40" rx="5" fill="#fff" stroke="#9aa3b5"/><rect x="5" y="6" width="14" height="7" rx="2" fill="#26324d"/><rect x="3" y="20" width="18" height="4" fill="#e5283c"/><rect x="9" y="27" width="6" height="2" fill="#e5283c"/><rect x="11" y="25" width="2" height="6" fill="#e5283c"/><rect x="4" y="15" width="7" height="3" rx="1" class="lb r"/><rect x="13" y="15" width="7" height="3" rx="1" class="lb b"/></svg>';
const HOSP_SVG =
  '<svg viewBox="0 0 28 28" width="28" height="28"><circle cx="14" cy="14" r="13" fill="#fff" stroke="#c9d3e6" stroke-width="1.5"/><path d="M11.5 7h5v4.5H21v5h-4.5V21h-5v-4.5H7v-5h4.5z" fill="#e5283c"/></svg>';
const PH = {
  TO_SCENE: [
    "Driving to the patient",
    "The ambulance is on its way to the incident location.",
  ],
  AT_SCENE: [
    "At the scene",
    "Paramedics are treating the patient and loading them into the ambulance.",
  ],
  TO_HOSPITAL: [
    "Transporting patient",
    "Taking the patient to {h}. The hospital already has the AI report.",
  ],
  AT_HOSPITAL: [
    "At the hospital",
    "Handing the patient over to hospital staff.",
  ],
};
const Ic = ({ d }) => (
  <svg
    viewBox="0 0 24 24"
    width="17"
    height="17"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d={d} />
  </svg>
);
const IC = {
  heat: "M12 3c1 4 5 6 5 10a5 5 0 0 1-10 0c0-2 1-4 3-5 0 2 1 3 2 3 0-3-1-5 0-8z",
  play: "M7 4l12 8-12 8z",
  stop: "M6 6h12v12H6z",
  sound: "M3 10v4h4l5 4V6L7 10H3zM16 9a4 4 0 0 1 0 6",
  mute: "M3 10v4h4l5 4V6L7 10H3zM16 9l5 6M21 9l-5 6",
  moon: "M20 14A8 8 0 0 1 10 4a8 8 0 1 0 10 10z",
  gear: "M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M14 4v4M8 10v4M16 16v4",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5L17.5 6.5L19 5",
};
const fmt = (s) =>
  s == null
    ? "--:--"
    : String(Math.floor(s / 60)).padStart(2, "0") +
      ":" +
      String(Math.round(s % 60)).padStart(2, "0");
const nm = (s) => String(s || "").replaceAll("_", " ");
function Count({ v }) {
  const [n, setN] = useState(0),
    r = useRef(0);
  useEffect(() => {
    const a = r.current,
      s = performance.now();
    let id;
    const u = (t) => {
      const k = Math.min((t - s) / 500, 1);
      setN(Math.round(a + (v - a) * k));
      r.current = v * k + a * (1 - k);
      if (k < 1) id = requestAnimationFrame(u);
    };
    id = requestAnimationFrame(u);
    return () => cancelAnimationFrame(id);
  }, [v]);
  return n;
}
export default function Dashboard() {
  const { t, lang, setLang, theme, setTheme, sound, setSound } = usePrefs(),
    [heat, setHeat] = useState(false),
    [demo, setDemo] = useState(false),
    soundR = useRef(sound),
    incR = useRef({});
  soundR.current = sound;
  const [view, setView] = useState("live"),
    [on, setOn] = useState(false),
    [menu, setMenu] = useState(false),
    [inc, setInc] = useState({}),
    [amb, setAmb] = useState({}),
    [sel, setSel] = useState(null),
    [det, setDet] = useState(null),
    [toasts, setToasts] = useState([]),
    [live, setLive] = useState({}),
    [hospitalNotice, setHospitalNotice] = useState(null);
  const M = useRef({ hosp: {}, amb: {}, inc: {}, route: null }),
    selR = useRef(null),
    mapEl = useRef();
  const toast = (m, red) => {
    const id = Math.random();
    setToasts((t) => [...t, { id, m, red }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4500);
  };
  const refresh = async (id) => {
    if (id === selR.current) setDet(await api("/incidents/" + id));
  };
  const loadAmb = async () => {
    const a = await api("/ambulances");
    setAmb(Object.fromEntries(a.items.map((x) => [x.callSign, x])));
  };
  const drawRoute = (pts) => {
    const m = M.current;
    if (m.route) {
      m.map.removeLayer(m.route);
      m.route = null;
    }
    if (pts && pts.length > 1) {
      m.route = L.featureGroup([
        L.polyline(pts, { color: "#2a1a6b", weight: 10, opacity: 0.55 }),
        L.polyline(pts, {
          color: "#8b5cf6",
          weight: 5,
          opacity: 1,
          className: "route",
        }),
      ]).addTo(m.map);
      m.map.flyToBounds(m.route.getBounds(), {
        padding: [80, 80],
        duration: 1.4,
      });
    }
  };

  useEffect(() => {
    if (!menu) return;
    const f = (e) => {
      if (!e.target.closest(".menuwrap")) setMenu(false);
    };
    document.addEventListener("mousedown", f);
    return () => document.removeEventListener("mousedown", f);
  }, [menu]);
  useEffect(() => {
    // boot: map + data + socket
    const m = M.current;
    m.map = L.map(mapEl.current, { zoomControl: false }).setView(
      [32.0836, 72.6711],
      13,
    );
    L.control.zoom({ position: "bottomleft" }).addTo(m.map);
    const T = "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
      at = "© OpenStreetMap contributors";
    const osm = L.tileLayer(T, { maxZoom: 19, attribution: at }),
      night = L.tileLayer(T, {
        maxZoom: 19,
        className: "night-tiles",
        attribution: at,
      }),
      sat = L.tileLayer(
        "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
        { maxZoom: 19, attribution: "Tiles © Esri" },
      );
    m.osm = osm;
    m.night = night;
    (theme === "dark" ? night : osm).addTo(m.map);
    L.control
      .layers({ Street: osm, Night: night, Satellite: sat }, null, {
        position: "topright",
      })
      .addTo(m.map);
    (async () => {
      const [i, a, h] = await Promise.all([
        api("/incidents?active=true"),
        api("/ambulances"),
        api("/hospitals"),
      ]);
      h.items.forEach(
        (x) =>
          (m.hosp[x._id] = L.marker([x.lat, x.lng], {
            icon: L.divIcon({
              className: "",
              html: HOSP_SVG,
              iconSize: [28, 28],
            }),
          })
            .addTo(m.map)
            .bindTooltip(`${x.name} · ${x.availableBeds} beds`)),
      );
      a.items.forEach(
        (x) =>
          (m.amb[x.callSign] = L.marker([x.lat, x.lng], {
            icon: L.divIcon({
              className: "amb",
              html: "<div>" + AMB_SVG + "</div>",
              iconSize: [24, 44],
            }),
          })
            .addTo(m.map)
            .bindTooltip(x.callSign)),
      );
      setAmb(Object.fromEntries(a.items.map((x) => [x.callSign, x])));
      setInc(Object.fromEntries(i.items.map((x) => [x._id, x])));
    })().catch((e) => toast(e.message, 1));
    return () => {
      m.map.remove();
    };
  }, []);

  useEffect(() => {
    // socket (needs token from props via api module)
    const tk = window.__resqToken;
    const s = io(API, { auth: { token: tk } });
    s.on("connect", () => {
      setOn(true);
      toast("Live link established");
    });
    s.on("disconnect", () => setOn(false));
    s.on("incident:new", (d) => {
      if (soundR.current) alarm(d.priority);
      setInc((o) => ({ ...o, [d._id]: d }));
      toast(`🚨 New ${d.priority} incident`, 1);
    });
    s.on("incident:status", (e) => {
      loadAmb();
      setInc((o) =>
        o[e.incidentId]
          ? {
              ...o,
              [e.incidentId]: {
                ...o[e.incidentId],
                status: e.status,
                priority: e.priority || o[e.incidentId].priority,
              },
            }
          : o,
      );
      refresh(e.incidentId);
    });
    s.on("incident:note", (e) => refresh(e.incidentId));
    s.on("dispatch:assigned", (e) => {
      loadAmb();
      if (e.incidentId === selR.current) {
        drawRoute(e.route);
        setLive((o) => ({
          ...o,
          eta: e.etaSeconds,
          pct: e.leg === "TO_HOSPITAL" ? 0 : (o.pct ?? 0),
          phase: e.phase || o.phase,
        }));
      }
      toast(`${e.callSign} dispatched · ETA ${fmt(e.etaSeconds)}`);
    });
    s.on("ambulance:position", (e) => {
      const mk = M.current.amb[e.callSign];
      if (mk) {
        const from = mk.getLatLng(),
          to = L.latLng(e.lat, e.lng),
          start = performance.now(),
          duration = 900,
          key = "move_" + e.callSign,
          old = M.current[key];
        if (old) cancelAnimationFrame(old);
        const move = (now) => {
          const k = Math.min((now - start) / duration, 1),
            ease = k * k * (3 - 2 * k);
          mk.setLatLng([
            from.lat + (to.lat - from.lat) * ease,
            from.lng + (to.lng - from.lng) * ease,
          ]);
          if (k < 1) M.current[key] = requestAnimationFrame(move);
        };
        M.current[key] = requestAnimationFrame(move);
        const el = mk.getElement()?.firstChild;
        if (el) el.style.transform = `rotate(${e.heading || 0}deg)`;
      }
      setAmb((o) =>
        o[e.callSign] && o[e.callSign].status !== "BUSY"
          ? { ...o, [e.callSign]: { ...o[e.callSign], status: "BUSY" } }
          : o,
      );
      if (e.incidentId === selR.current)
        setLive({
          eta: e.etaSeconds,
          pct: e.progressPct,
          phase: e.phase,
          dwell: e.dwellRemainingS,
        });
    });
    s.on("dispatch:ended", (e) => {
      toast("Dispatch ended: " + e.reason, e.reason === "Breakdown");
      loadAmb();
      refresh(e.incidentId);
    });
    s.on("incident:escalated", (e) => toast("Escalated to " + e.station, 1));
    s.on("hospital:prearrival", (e) =>
      toast("🏥 " + e.hospitalName + " received pre-arrival report"),
    );
    s.on("hospital:notification", (e) => {
      const sent = e.status === "sent";
      setHospitalNotice({
        status: e.status,
        hospital: e.hospitalName,
        recipient: e.recipient,
        error: e.error,
        at: new Date(),
      });
      if (sent && e.incidentId === selR.current) refresh(e.incidentId);
    });
    s.on("connect_error", (e) => toast("Socket: " + e.message, 1));
    return () => s.close();
  }, []);

  useEffect(() => {
    Object.values(amb).forEach((a) => {
      const el = M.current.amb[a.callSign]?.getElement();
      if (el) {
        el.classList.toggle("busy", a.status === "BUSY");
        el.classList.toggle("broken", a.status === "BROKEN_DOWN");
      }
    });
  }, [amb]);
  useEffect(() => {
    // incident markers follow state
    const m = M.current;
    if (!m.map) return;
    Object.values(inc).forEach((x) => {
      if (!m.inc[x._id] && x.location && !TERM.includes(x.status))
        m.inc[x._id] = L.marker([x.location.lat, x.location.lng], {
          icon: L.divIcon({
            className: "",
            html: '<div class="inc"></div>',
            iconSize: [18, 18],
          }),
        })
          .addTo(m.map)
          .on("click", () => select(x._id));
      if (m.inc[x._id] && TERM.includes(x.status)) {
        m.map.removeLayer(m.inc[x._id]);
        delete m.inc[x._id];
      }
    });
  }, [inc]);

  async function select(id) {
    selR.current = id;
    setSel(id);
    setLive({});
    const x = incR.current[id];
    if (x?.location)
      M.current.map.flyTo([x.location.lat, x.location.lng], 14, {
        duration: 1.2,
      });
    const d = await api("/incidents/" + id);
    setDet(d);
    drawRoute(d.dispatch?.route);
  }
  const act = async (a) => {
    try {
      if (a === "assign") {
        const r = await post("/dispatches", { incidentId: sel });
        const n = r.notification;
        const hospital = r.incident?.dispatch?.hospital;
        if (n?.status === "sent")
          setHospitalNotice({
            status: "sent",
            hospital: hospital?.name,
            at: new Date(),
          });
        else if (n?.status === "failed")
          setHospitalNotice({
            status: "failed",
            hospital: hospital?.name,
            error: n.error,
            at: new Date(),
          });
        await refresh(sel);
      } else await post(`/incidents/${sel}/${a}`);
    } catch (e) {
      toast(e.message, 1);
    }
  };
  const scen = async (s) => {
    try {
      await post(
        `/dispatches/${det.dispatch.id}/scenario`,
        s === "traffic"
          ? { action: "traffic", factor: 0.4 }
          : s === "breakdown"
            ? { action: "breakdown", atPct: 0.3 }
            : { action: "clear" },
      );
      toast("Scenario: " + s);
    } catch (e) {
      toast(e.message, 1);
    }
  };
  const simulate = async () => {
    const r = Math.random,
      pick = (a) => a[Math.floor(r() * a.length)];
    try {
      const res = await fetch(API + "/api/v1/incidents", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-Key": DEV_KEY,
          "Idempotency-Key": "ui-" + Date.now(),
        },
        body: JSON.stringify({
          reporter: {
            name: pick(["Ali", "Sara", "Usman", "Hina"]),
            phone: "0300-0000000",
          },
          location: {
            lat: 32.0836 + (r() - 0.5) * 0.08,
            lng: 72.6711 + (r() - 0.5) * 0.08,
            address: "Simulated location",
          },
          victimCount: 1 + Math.floor(r() * 3),
          consciousness: "conscious",
          ai: {
            woundType: pick(["laceration", "fracture", "burn"]),
            severity: pick(["Mild", "Moderate", "Severe"]),
            confidence: 0.6 + r() * 0.38,
          },
        }),
      });
      if (!res.ok) throw new Error("API key rejected");
      const j = await res.json();
      const tk = JSON.parse(localStorage.tk || "{}");
      tk[j.id] = j.trackingToken;
      localStorage.tk = JSON.stringify(tk);
      return j.id;
    } catch (e) {
      toast(e.message, 1);
    }
  };

  incR.current = inc;
  useEffect(() => {
    const m = M.current;
    if (!m.map || !m.osm) return;
    const [a, b] = theme === "dark" ? [m.osm, m.night] : [m.night, m.osm];
    if (m.map.hasLayer(a)) {
      m.map.removeLayer(a);
      b.addTo(m.map);
    }
  }, [theme]);
  useEffect(() => {
    const m = M.current;
    if (!m.map) return;
    if (m.heat) {
      m.map.removeLayer(m.heat);
      m.heat = null;
    }
    if (!heat) return;
    let off = false;
    api("/incidents?limit=500")
      .then((r) => {
        if (off) return;
        const col = { P1: "#e5283c", P2: "#f59e0b", P3: "#22c55e" },
          rad = { P1: 34, P2: 28, P3: 22 };
        m.heat = L.layerGroup(
          r.items
            .filter((x) => x.location)
            .map((x) =>
              L.circleMarker([x.location.lat, x.location.lng], {
                radius: rad[x.priority] || 24,
                stroke: false,
                fillColor: col[x.priority] || "#f59e0b",
                fillOpacity: 0.3,
                className: "heatdot",
                interactive: false,
              }),
            ),
        ).addTo(m.map);
      })
      .catch(() => {});
    return () => {
      off = true;
    };
  }, [heat, Object.keys(inc).length]);
  useEffect(() => {
    if (!demo) return;
    let stop = false;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    (async () => {
      while (!stop) {
        try {
          toast("Demo: new emergency report");
          const id = await simulate();
          if (!id) break;
          await sleep(2500);
          if (stop) break;
          await select(id);
          await post(`/incidents/${id}/accept`);
          toast("Demo: dispatcher accepted");
          await sleep(2500);
          if (stop) break;
          await post("/dispatches", { incidentId: id });
          toast("Demo: nearest ambulance assigned");
        } catch (e) {
          toast(e.message, 1);
        }
        for (let i = 0; i < 45 && !stop; i++) await sleep(1000);
      }
    })();
    return () => {
      stop = true;
    };
  }, [demo]);
  const list = Object.values(inc).sort(
    (a, b) => new Date(b.createdAt) - new Date(a.createdAt),
  );
  const idx = det ? STEPS.indexOf(det.status) : -1,
    dp = det?.dispatch,
    ai = det?.ai || {},
    liveD = dp?.active;
  const acts = [];
  if (det) {
    if (det.status === "RECEIVED")
      acts.push(
        ["Accept", "accept", ""],
        ["Reject", "reject", "g"],
        ["False alarm", "false-alarm", "g"],
      );
    if (det.status === "ACCEPTED")
      acts.push(["🚑 Assign nearest", "assign", "b"]);
    if (!TERM.includes(det.status) && det.status !== "ARRIVED_AT_HOSPITAL")
      acts.push(["Cancel", "cancel", "g"]);
  }

  return (
    <div id="app">
      <header className="top">
        <div className="brand">
          <svg viewBox="0 0 28 28" width="26" height="26">
            <rect width="28" height="28" rx="7" fill="#e5283c" />
            <path
              d="M11.5 6h5v5.5H22v5h-5.5V22h-5v-5.5H6v-5h5.5z"
              fill="#fff"
            />
          </svg>
          <b>ResQ</b>
        </div>
        <nav className="tabs">
          <button
            className={view === "live" ? "on" : ""}
            onClick={() => setView("live")}
          >
            {t("Live map")}
          </button>
          <button
            className={view === "reports" ? "on" : ""}
            onClick={() => setView("reports")}
          >
            {t("Reports")}
          </button>
          <button
            className={view === "hospitals" ? "on" : ""}
            onClick={() => setView("hospitals")}
          >
            {t("Hospitals")}
          </button>
          <button
            className={view === "fleet" ? "on" : ""}
            onClick={() => setView("fleet")}
          >
            {t("Fleet")}
          </button>
        </nav>
        <div className="tools">
          {view === "live" && (
            <button
              className={"ibtn" + (heat ? " on" : "")}
              title={t("Heatmap")}
              onClick={() => setHeat(!heat)}
            >
              <Ic d={IC.heat} />
            </button>
          )}
          <button
            className={"ibtn pill" + (demo ? " on" : "")}
            onClick={() => setDemo(!demo)}
          >
            <Ic d={demo ? IC.stop : IC.play} />
            {t("Demo")}
          </button>
          <div className="menuwrap">
            <button
              className={"ibtn" + (menu ? " on" : "")}
              title={t("Settings")}
              onClick={() => setMenu(!menu)}
            >
              <Ic d={IC.gear} />
            </button>
            {menu && (
              <div className="menu">
                <button onClick={() => setSound(!sound)}>
                  <span>{t("Sound")}</span>
                  <i className={"sw" + (sound ? " on" : "")} />
                </button>
                <button
                  onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
                >
                  <span>{t("Dark")}</span>
                  <i className={"sw" + (theme === "dark" ? " on" : "")} />
                </button>
                <div>
                  <span>{lang === "ur" ? "زبان" : "Language"}</span>
                  <span className="seg2">
                    <b
                      className={lang === "en" ? "on" : ""}
                      onClick={() => setLang("en")}
                    >
                      EN
                    </b>
                    <b
                      className={lang === "ur" ? "on" : ""}
                      onClick={() => setLang("ur")}
                    >
                      اردو
                    </b>
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>
        <div className={"live " + (on ? "on" : "")}>
          <i />
          {t(on ? "LIVE" : "OFFLINE")}
        </div>
      </header>
      <section className="pn">
        <div className="hd">
          <span>{t("Incidents")}</span>
          <button className="btn s b" onClick={simulate}>
            {t("+ Simulate report")}
          </button>
        </div>
        <div className="stats">
          <div className="st">
            <b>
              <Count v={list.filter((x) => !TERM.includes(x.status)).length} />
            </b>
            <small>{t("ACTIVE")}</small>
          </div>
          <div className="st">
            <b>
              <Count
                v={
                  Object.values(amb).filter((x) => x.status === "AVAILABLE")
                    .length
                }
              />
            </b>
            <small>{t("FREE")}</small>
          </div>
          <div className="st">
            <b>
              <Count
                v={Object.values(amb).filter((x) => x.status === "BUSY").length}
              />
            </b>
            <small>{t("ON CALL")}</small>
          </div>
          <div className="st">
            <b>
              <Count v={list.filter((x) => x.status === "COMPLETED").length} />
            </b>
            <small>{t("DONE")}</small>
          </div>
        </div>
        <div className="fleetbar">
          <div className="seg">
            {[
              ["AVAILABLE", "#22c55e"],
              ["BUSY", "#ef4444"],
              ["BROKEN_DOWN", "#64748b"],
            ].map(([k, c]) => {
              const n = Object.values(amb).filter((x) => x.status === k).length;
              return n ? (
                <i key={k} style={{ flex: n, background: c }} />
              ) : null;
            })}
          </div>
          <span className="mu">
            {Object.values(amb).length} {t("Ambulance")}
          </span>
        </div>
        <div className="sc">
          {!list.length && (
            <div className="empty small">
              <b>{t("No incidents yet")}</b>
              <p className="mu">
                {t("Press Demo or Simulate report to create one.")}
              </p>
            </div>
          )}
          {list.map((x) => (
            <div
              key={x._id}
              className={"card" + (x._id === sel ? " sel" : "")}
              onClick={() => select(x._id)}
            >
              <div className="row">
                <b>{x.reporter?.name || "Unknown"}</b>
                <span className={"tag " + x.priority}>{x.priority}</span>
              </div>
              <div className="mu">
                {x.location?.address ||
                  `${x.location?.lat}, ${x.location?.lng}`}
              </div>
              <div className="row" style={{ marginTop: 8 }}>
                <span className="tag">{t(nm(x.status))}</span>
                <span className="mu">
                  {x.ai?.woundType} {x.ai?.severity}
                </span>
              </div>
            </div>
          ))}
        </div>
      </section>
      <div id="map" ref={mapEl} />
      <section className="pn">
        <div className="hd">
          <span>
            {det
              ? t("Case") + " " + String(det._id).slice(-6).toUpperCase()
              : t("Select an incident")}
          </span>
          <button className="btn s g" onClick={() => location.reload()}>
            {t("Log out")}
          </button>
        </div>
        <div className="dp">
          {!det ? (
            <div className="empty">
              <div className="pulse">
                <svg viewBox="0 0 28 28" width="30" height="30">
                  <path
                    d="M11.5 5h5v6.5H23v5h-6.5V23h-5v-6.5H5v-5h6.5z"
                    fill="#fff"
                  />
                </svg>
              </div>
              <b>{t("No case selected")}</b>
              <p className="mu">
                {t(
                  "Pick a case on the left or the map to see the AI report, live ETA and dispatch controls.",
                )}
              </p>
              <ol className="how">
                <li>{t("Accept")}</li>
                <li>{t("🚑 Assign nearest")}</li>
                <li>{t("Live tracking")}</li>
              </ol>
            </div>
          ) : (
            <>
              <div className="steps">
                {STEPS.map((_, i) => (
                  <i key={i} className={i <= idx ? "d" : ""} />
                ))}
              </div>
              <div className="row">
                <span className={"tag " + det.priority}>{det.priority}</span>
                <span className="tag">{t(nm(det.status))}</span>
              </div>
              {det.dispatch?.hospital && (
                <div
                  className="st"
                  style={{ textAlign: "left", borderColor: "#22c55e" }}
                >
                  <b style={{ fontSize: "0.95rem" }}>
                    🏥 Hospital assigned: {det.dispatch.hospital.name}
                  </b>
                  {det.dispatch.emailNotification?.status === "sent" ||
                  hospitalNotice?.status === "sent" ? (
                    <div
                      className="mu"
                      style={{ color: "#16a34a", marginTop: 5 }}
                    >
                      ✓ Email sent successfully
                      {/*{det.dispatch.emailNotification?.recipient &&
                        ` to ${det.dispatch.emailNotification.recipient}`}*/}
                    </div>
                  ) : det.dispatch.emailNotification?.status === "failed" ||
                    hospitalNotice?.status === "failed" ? (
                    <div
                      className="mu"
                      style={{ color: "#dc2626", marginTop: 5 }}
                    >
                      ✗ Email failed:{" "}
                      {det.dispatch.emailNotification?.error ||
                        hospitalNotice?.error ||
                        "Unknown error"}
                    </div>
                  ) : (
                    <div className="mu" style={{ marginTop: 5 }}>
                      Email notification pending…
                    </div>
                  )}
                </div>
              )}
              {liveD &&
                (() => {
                  const ph = live.phase || dp.phase,
                    I = PH[ph] || PH.TO_SCENE;
                  return (
                    <div className="now">
                      <div className="row">
                        <span className="nowt">{t(I[0])}</span>
                        <span className="mu">{dp.ambulance?.callSign}</span>
                      </div>
                      <p>
                        {t(I[1]).replace(
                          "{h}",
                          dp.hospital?.name || "the hospital",
                        )}
                      </p>
                      <div className="row">
                        <div>
                          <small>
                            {t(
                              ph === "AT_SCENE"
                                ? "LOADING"
                                : ph === "TO_HOSPITAL"
                                  ? "ARRIVING IN"
                                  : "ETA",
                            )}
                          </small>
                          <div className="eta">
                            {ph === "AT_SCENE"
                              ? fmt(live.dwell)
                              : fmt(live.eta ?? dp.etaSeconds)}
                          </div>
                        </div>
                        <div style={{ textAlign: "right" }}>
                          <small>
                            {t(
                              ph === "AT_SCENE" ? "PATIENT STATUS" : "PROGRESS",
                            )}
                          </small>
                          <div className="eta sm">
                            {ph === "AT_SCENE"
                              ? "Loading"
                              : (live.pct ?? 0) + "%"}
                          </div>
                        </div>
                      </div>
                      <div className="bar">
                        <i
                          style={{
                            width:
                              (ph === "AT_SCENE" ? 0 : (live.pct ?? 0)) + "%",
                          }}
                        />
                      </div>
                      {dp.hospital && (
                        <div className="mu">
                          {t("Destination")}: {dp.hospital.name}
                        </div>
                      )}
                    </div>
                  );
                })()}
              <div className="st" style={{ textAlign: "left" }}>
                <b style={{ fontSize: ".95rem" }}>{t("AI report")}</b>
                <div className="mu">
                  {ai.woundType || "—"} · {ai.severity || "—"}{" "}
                  {ai.confidence != null &&
                    `(${Math.round(ai.confidence * 100)}%)`}
                  {ai.bleeding && (
                    <>
                      {" "}
                      ·{" "}
                      {ai.bleeding === "Bleeding" ? "Bleeding" : "No bleeding"}
                    </>
                  )}
                  <br />
                  {det.victimCount} {t("victim(s)")} · {det.consciousness}
                  {ai.symptoms && (
                    <>
                      <br />
                      {ai.symptoms}
                    </>
                  )}
                  {ai.transcript && (
                    <>
                      <br />
                      <b>
                        Voice
                        {ai.detectedLanguage ? ` (${ai.detectedLanguage})` : ""}
                        :
                      </b>{" "}
                      <span dir="auto">{ai.transcript}</span>
                    </>
                  )}
                  {ai.transcriptEn && (
                    <>
                      <br />
                      <b>English:</b> {ai.transcriptEn}
                    </>
                  )}
                </div>
              </div>
              {det.reporter?.phone && (
                <div className="mu">
                  Reporter: {det.reporter.name} ·{" "}
                  <a href={"tel:" + det.reporter.phone}>{det.reporter.phone}</a>
                </div>
              )}
              {(det.media?.imageUrl ||
                det.media?.audioUrl ||
                ai.entities?.panicIndicators?.length > 0) && (
                <div className="st media">
                  {det.media?.imageUrl && (
                    <img
                      src={det.media.imageUrl}
                      alt="Scene"
                      onError={(e) => (e.target.style.display = "none")}
                    />
                  )}
                  {det.media?.audioUrl && (
                    <audio controls src={det.media.audioUrl} />
                  )}
                  {ai.entities?.panicIndicators?.map((p) => (
                    <span className="tag P2" key={p}>
                      {p}
                    </span>
                  ))}
                </div>
              )}
              {JSON.parse(localStorage.tk || "{}")[det._id] && (
                <a
                  className="mu"
                  href={
                    "#/track/" +
                    det._id +
                    "/" +
                    JSON.parse(localStorage.tk)[det._id]
                  }
                  target="_blank"
                  rel="noreferrer"
                >
                  {t("Open reporter tracking page")} ↗
                </a>
              )}
              <div className="acts">
                {acts.map((a) => (
                  <button
                    key={a[1]}
                    className={"btn s " + a[2]}
                    onClick={() => act(a[1])}
                  >
                    {t(a[0])}
                  </button>
                ))}
              </div>
              {liveD && (
                <div className="acts">
                  <button className="btn s g" onClick={() => scen("traffic")}>
                    {t("Traffic")}
                  </button>
                  <button className="btn s g" onClick={() => scen("breakdown")}>
                    {t("Breakdown")}
                  </button>
                  <button className="btn s g" onClick={() => scen("clear")}>
                    {t("Clear")}
                  </button>
                </div>
              )}
              <div className="tl">
                {(det.events || []).map((e, i) => (
                  <div key={i}>
                    <b>{t(nm(e.status))}</b>{" "}
                    <span className="mu">
                      {new Date(e.at).toLocaleTimeString()} · {e.actor}
                    </span>
                    <br />
                    <span className="mu">{e.note}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </section>
      {view === "fleet" && (
        <Fleet
          onLocate={(cs) => {
            setView("live");
            const q = M.current.amb[cs]?.getLatLng();
            if (q) M.current.map.flyTo(q, 16, { duration: 1.2 });
          }}
        />
      )}
      {view === "hospitals" && (
        <Hospitals
          onLocate={(la, ln) => {
            setView("live");
            M.current.map.flyTo([la, ln], 15, { duration: 1.2 });
          }}
        />
      )}
      {view === "reports" && (
        <Reports
          onLocate={(id) => {
            setView("live");
            select(id);
          }}
        />
      )}
      {hospitalNotice && (
        <div
          className={
            "hospital-alert " +
            (hospitalNotice.status === "failed" ? "failure" : "success")
          }
          role="alert"
        >
          <div className="hospital-alert-icon">
            {hospitalNotice.status === "failed" ? "!" : "✓"}
          </div>
          <div className="hospital-alert-copy">
            <b>
              {hospitalNotice.status === "failed"
                ? "Hospital notification failed"
                : "Hospital assigned successfully"}
            </b>
            <span>
              {hospitalNotice.status === "failed"
                ? hospitalNotice.error || "Unable to send the hospital email"
                : hospitalNotice.hospital + " was notified by email"}
            </span>
            {hospitalNotice.status === "sent" && hospitalNotice.recipient && (
              <small>{hospitalNotice.recipient}</small>
            )}
          </div>
          <button
            aria-label="Close notification"
            onClick={() => setHospitalNotice(null)}
          >
            ×
          </button>
        </div>
      )}
      <div id="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={"toast" + (t.red ? " r" : "")}>
            {t.m}
          </div>
        ))}
      </div>
    </div>
  );
}
