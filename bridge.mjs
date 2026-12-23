import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

function log(...args) {
  const t = new Date().toISOString().slice(11, 19);
  console.log(`[${t}]`, ...args);
}

function readConfig() {
  const file = process.env.SOLARHUB_CONFIG || path.join(ROOT, "config.json");
  if (!fs.existsSync(file)) {
    log("config.json fehlt – nutze config.example.json. Bitte kopieren und anpassen:", file);
    return {};
  }
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    log("config.json ist kein gültiges JSON:", err.message);
    return {};
  }
}

const config = readConfig();
const PORT = Number(config.port || process.env.SOLARHUB_PORT || process.env.PORT || 8080);
const HOST = String(process.env.SOLARHUB_HOST || config.host || "0.0.0.0");
const TTL = Number(config.cacheSeconds ?? 4) * 1000;

function n(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(String(value).replace(",", "."));
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function pickPath(obj, dottedPath) {
  let cur = obj;
  for (const part of String(dottedPath).split(".")) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[part];
  }
  return cur;
}

function pickNumber(obj, paths) {
  for (const p of paths) {
    const v = n(pickPath(obj, p));
    if (v !== undefined) return v;
  }
  return undefined;
}

async function httpJson(url, options = {}, timeoutMs = 5000) {
  const res = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(timeoutMs),
    headers: { Accept: "application/json", ...(options.headers || {}) },
  });
  const text = await res.text();
  if (!res.ok) {
    const detail = text.replace(/\s+/g, " ").slice(0, 200);
    throw new Error(`HTTP ${res.status} für ${url}: ${detail}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Antwort von ${url} ist kein JSON: ${text.slice(0, 80)}`);
  }
}

function whToKwh(v) {
  return v === undefined ? undefined : Math.round(v / 100) / 10;
}

function parseFlatEm(em) {
  const phases = ["a", "b", "c"].map((k, i) => ({
    label: `L${i + 1}`,
    power: n(em[`${k}_act_power`]) ?? 0,
    voltage: n(em[`${k}_voltage`]),
    current: n(em[`${k}_current`]),
  }));
  const total = n(em.total_act_power) ?? phases.reduce((s, p) => s + p.power, 0);
  return {
    total,
    phases,
    energyImport: whToKwh(n(em.total_act_energy)),
    energyExport: whToKwh(n(em.total_act_ret_energy)),
  };
}

function parseShellyGen2(status) {
  const em = status["em:0"];
  if (em && em.a_act_power !== undefined) return parseFlatEm(em);
  const channels = [status["em1:0"], status["em1:1"], status["em1:2"]];
  if (channels.every((c) => c && c.act_power !== undefined)) {
    const phases = channels.map((c, i) => ({
      label: `L${i + 1}`,
      power: n(c.act_power) ?? 0,
      voltage: n(c.voltage),
      current: n(c.current),
    }));
    return {
      total: phases.reduce((s, p) => s + p.power, 0),
      phases,
      energyImport: whToKwh(channels.reduce((s, c) => s + (n(c.total_act_energy) || 0), 0)),
      energyExport: whToKwh(channels.reduce((s, c) => s + (n(c.total_act_ret_energy) || 0), 0)),
    };
  }
  return null;
}

function parseShellyGen1(status) {
  const emeters = status?.emeters;
  if (!Array.isArray(emeters)) return null;
  const phases = emeters.slice(0, 3).map((e, i) => ({
    label: `L${i + 1}`,
    power: n(e.power) ?? 0,
    voltage: n(e.voltage),
    current: n(e.current),
  }));
  return {
    total: n(status.total_power) ?? phases.reduce((s, p) => s + p.power, 0),
    phases,
    energyImport: whToKwh(emeters.reduce((s, e) => s + (n(e.total) || 0), 0)),
    energyExport: whToKwh(emeters.reduce((s, e) => s + (n(e.total_returned) || 0), 0)),
  };
}

async function readShelly(cfg) {
  if (!cfg || !cfg.url) throw new Error("shelly.url fehlt in config.json");
  const base = String(cfg.url).replace(/\/+$/, "");

  try {
    const status = await httpJson(`${base}/rpc/Shelly.GetStatus`, {}, cfg.timeoutMs || 4000);
    const parsed = parseShellyGen2(status);
    if (parsed) return parsed;
  } catch {
    // Gerät antwortet nicht auf RPC – nächster Versuch
  }

  try {
    const em = await httpJson(`${base}/rpc/EM.GetStatus?id=0`, {}, cfg.timeoutMs || 4000);
    if (em && em.a_act_power !== undefined) return parseFlatEm(em);
  } catch {
    // kein Einzelstatus verfügbar
  }

  const status = await httpJson(`${base}/status`, {}, cfg.timeoutMs || 4000);
  const parsed = parseShellyGen1(status);
  if (parsed) return parsed;
  throw new Error("Shelly-Antwort nicht erkannt (weder Gen1 /status noch Gen2 RPC)");
}

async function readGoodweSems(cfg) {
  const base = String(cfg.base || "https://www.semsportal.com").replace(/\/+$/, "");
  const loginPath = cfg.loginPath || "/api/v2/Common/CrossLogin";
  const detailPath = cfg.detailPath || "/api/v2/PowerStation/GetMonitorDetailByPowerstationId";
  const headers = { "Content-Type": "application/json", token: cfg.loginToken || "1234567890" };

  const login = await httpJson(
    base + loginPath,
    { method: "POST", headers, body: JSON.stringify({ account: cfg.account, pwd: cfg.password }) },
    cfg.timeoutMs || 10000
  );
  const token = pickPath(login, "data.token");
  const uid = pickPath(login, "data.uid");
  if (!token) throw new Error("SEMS-Login ohne Token – Zugangsdaten prüfen");

  const detail = await httpJson(
    base + detailPath,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", token, uid: uid ?? "", "User-Agent": "SolarHub/2" },
      body: JSON.stringify({ powerStationId: cfg.plantId }),
    },
    cfg.timeoutMs || 10000
  );

  const inverter = pickPath(detail, "data.inverter.0") || pickPath(detail, "data") || {};
  const pv = pickNumber(inverter, ["in_pac", "pac", "pvPower", "power", "p"]);
  if (pv === undefined) throw new Error("SEMS-Antwort ohne PV-Leistung (Feld in_pac fehlt)");

  return {
    pv,
    day: pickNumber(inverter, ["e_day", "day_yield", "edaysum"]),
    total: pickNumber(inverter, ["e_total", "total_yield", "etotalsum"]),
    batterySoc: pickNumber(inverter, ["battery_soc", "soc", "batterySoc"]),
    batteryPower: pickNumber(inverter, ["battery_power", "pbattery"]),
  };
}

function encodePwd(value) {
  return Buffer.from(String(value ?? ""), "utf8").toString("base64");
}

function redact(obj, depth = 0) {
  if (depth > 3 || obj === null || typeof obj !== "object") return obj;
  if (Array.isArray(obj)) return obj.slice(0, 3).map((v) => redact(v, depth + 1));
  const out = {};
  for (const [key, value] of Object.entries(obj)) {
    if (/token|uid|session|secret|pwd|password|auth/i.test(key)) {
      out[key] = "***";
    } else if (value !== null && typeof value === "object") {
      out[key] = redact(value, depth + 1);
    } else {
      out[key] = value;
    }
  }
  return out;
}

function findStation(node, plantId, depth = 0) {
  if (depth > 6 || node === null || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findStation(item, plantId, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  const id = node.stationId ?? node.station_id ?? node.id ?? node.sid;
  if (plantId && id && String(id).toLowerCase() === String(plantId).toLowerCase()) return node;
  for (const value of Object.values(node)) {
    if (value !== null && typeof value === "object") {
      const hit = findStation(value, plantId, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

function firstList(node, depth = 0) {
  if (depth > 5 || node === null || typeof node !== "object") return null;
  for (const key of ["list", "records", "rows", "items", "data", "stations"]) {
    if (Array.isArray(node[key]) && node[key].length && typeof node[key][0] === "object") return node[key][0];
  }
  for (const value of Object.values(node)) {
    if (value !== null && typeof value === "object") {
      const hit = firstList(value, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

async function readGoodweSemsPlus(cfg) {
  const base = String(cfg.base || "https://eu-semsplus.goodwe.com").replace(/\/+$/, "");
  const loginPath = cfg.loginPath || "/auth/cross-login";
  const queryPath = cfg.queryPath || "/stations/simple-query";
  const timeout = cfg.timeoutMs || 12000;

  const loginBody = {
    account: cfg.account,
    pwd: encodePwd(cfg.password),
    rememberMe: true,
    ...(cfg.loginBody || {}),
  };

  const login = await httpJson(
    base + loginPath,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(loginBody) },
    timeout
  );
  const payload = login && login.data ? login.data : login;
  const token = payload && (payload.token || payload.accessToken || payload.access_token);
  const uid = payload && (payload.uid || payload.userId || payload.user_id);
  if (!token) {
    throw new Error("SEMS+ Login ohne Token. Antwort: " + JSON.stringify(redact(login)).slice(0, 400));
  }

  const headers = { "Content-Type": "application/json", token, ...(uid ? { uid } : {}), ...(cfg.headers || {}) };
  let list;
  try {
    list = await httpJson(
      base + queryPath,
      { method: "POST", headers, body: JSON.stringify({ pageIndex: 1, pageSize: 50, ...(cfg.queryBody || {}) }) },
      timeout
    );
  } catch (postError) {
    list = await httpJson(base + queryPath, { method: "GET", headers }, timeout);
  }

  const station = findStation(list, cfg.plantId) || firstList(list);
  if (!station) {
    throw new Error("SEMS+ Antwort ohne Anlage. Antwort: " + JSON.stringify(redact(list)).slice(0, 400));
  }

  const map = { pv: ["power", "currentPower", "pac", "pvPower", "pv_power"], day: ["todayEnergy", "dayEnergy", "e_day", "energyToday"], total: ["totalEnergy", "e_total", "energyTotal"], soc: ["batterySoc", "soc", "battery_soc"], ...(cfg.map || {}) };
  const out = {};
  for (const [key, paths] of Object.entries(map)) {
    const found = pickNumber(station, Array.isArray(paths) ? paths : [paths]);
    if (found !== undefined) out[key] = found;
  }

  if (out.pv === undefined) {
    throw new Error(
      "SEMS+ Anlage gefunden, aber keine Leistung gemappt. Felder: " +
        JSON.stringify(redact(station)).slice(0, 500)
    );
  }
  return out;
}

async function readGoodweModbus() {
  throw new Error("modbus-Modus ist noch nicht implementiert – nutze goodwe.mode = \"sems\"");
}

async function readGoodwe(cfg) {
  const mode = (cfg && cfg.mode) || "sems";
  if (mode === "sems") return readGoodweSems(cfg);
  if (mode === "semsplus") return readGoodweSemsPlus(cfg);
  if (mode === "modbus") return readGoodweModbus(cfg);
  if (mode === "custom") return readCustom(cfg);
  throw new Error(`unbekannter goodwe.mode: ${mode}`);
}

function mapFields(source, map) {
  const out = {};
  for (const [key, spec] of Object.entries(map || {})) {
    if (typeof spec === "number") {
      out[key] = spec;
      continue;
    }
    if (typeof spec === "string") {
      const value = n(pickPath(source, spec));
      if (value !== undefined) out[key] = value;
    }
  }
  return out;
}

async function readCustom(cfg) {
  if (!cfg || !cfg.url) throw new Error("custom-Quelle ohne URL");
  const json = await httpJson(cfg.url, { headers: cfg.headers || {} }, cfg.timeoutMs || 6000);
  const node = cfg.root ? pickPath(json, cfg.root) || json : json;
  const mapped = mapFields(node, cfg.map);
  if (Object.keys(mapped).length === 0) {
    throw new Error("Feldzuordnung (map) passt nicht zur Antwort");
  }
  return mapped;
}

const cache = new Map();

async function withCache(name, fn, force) {
  const entry = cache.get(name) || { value: null, at: 0 };
  const now = Date.now();
  if (!force && entry.value !== null && now - entry.at < TTL) {
    return { ok: true, age: Math.round((now - entry.at) / 1000), value: entry.value };
  }
  try {
    const value = await fn();
    cache.set(name, { value, at: Date.now() });
    return { ok: true, age: 0, value };
  } catch (err) {
    if (entry.value !== null) {
      cache.set(name, entry);
      return {
        ok: false,
        age: Math.round((now - entry.at) / 1000),
        value: entry.value,
        error: String(err.message || err),
      };
    }
    return { ok: false, age: null, value: null, error: String(err.message || err) };
  }
}

async function snapshot(force) {
  const [shelly, goodwe, anker] = await Promise.all([
    config.shelly ? withCache("shelly", () => readShelly(config.shelly, force), force) : { ok: false, value: null },
    config.goodwe ? withCache("goodwe", () => readGoodwe(config.goodwe), force) : { ok: false, value: null },
    config.anker ? withCache("anker", () => readCustom(config.anker), force) : { ok: false, value: null },
  ]);

  const sources = {
    shelly: { ok: shelly.ok, age: shelly.age, error: shelly.error },
    goodwe: { ok: goodwe.ok, age: goodwe.age, error: goodwe.error },
    anker: { ok: anker.ok, age: anker.age, error: anker.error },
  };

  const pvGoodwe = goodwe.value?.pv ?? 0;
  const pvAnker = anker.value?.pv ?? 0;
  const pv = pvGoodwe + pvAnker;
  const battW = anker.value?.power ?? goodwe.value?.batteryPower ?? 0;
  const grid = shelly.value?.total ?? 0;

  const body = {
    ts: Math.floor(Date.now() / 1000),
    demo: false,
    goodwe: { pv: Math.round(pvGoodwe), day: goodwe.value?.day, total: goodwe.value?.total },
    anker: {
      soc: anker.value?.soc ?? goodwe.value?.batterySoc ?? goodwe.value?.soc,
      power: Math.round(battW),
      pv: Math.round(pvAnker),
      capacityWh: anker.value?.capacityWh ?? 5120,
    },
    grid: shelly.value
      ? {
          total: Math.round((shelly.value.total || 0) * 10) / 10,
          phases: shelly.value.phases,
          energyImport: shelly.value.energyImport,
          energyExport: shelly.value.energyExport,
        }
      : { total: 0, phases: [] },
    house: Math.max(0, Math.round(pv - battW + grid)),
    sources,
  };

  const anySource = Object.values(sources).some((s) => s.ok);
  if (!anySource) {
    const failure = new Error("keine Datenquelle erreichbar");
    failure.sources = sources;
    throw failure;
  }
  return body;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

const STATIC = {
  "/manifest.webmanifest": ["manifest.webmanifest", "application/manifest+json; charset=utf-8"],
  "/sw.js": ["sw.js", "text/javascript; charset=utf-8"],
  "/icons/icon-192.png": ["icons/icon-192.png", "image/png"],
  "/icons/icon-512.png": ["icons/icon-512.png", "image/png"],
};

function sendFile(res, relative, type) {
  const file = path.join(ROOT, relative);
  if (!fs.existsSync(file)) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("not found");
    return;
  }
  const body = fs.readFileSync(file);
  res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-cache", "Content-Length": body.length });
  res.end(body);
}

function sendIndex(res) {
  const file = path.join(ROOT, "index.html");
  if (!fs.existsSync(file)) {
    res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("index.html fehlt im selben Verzeichnis wie bridge.mjs");
    return;
  }
  const body = fs.readFileSync(file);
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-cache",
    "Content-Length": body.length,
  });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "*",
      "Access-Control-Allow-Methods": "GET,OPTIONS",
    });
    res.end();
    return;
  }

  if (url.pathname === "/" || url.pathname === "/index.html") {
    sendIndex(res);
    return;
  }

  if (STATIC[url.pathname]) {
    sendFile(res, STATIC[url.pathname][0], STATIC[url.pathname][1]);
    return;
  }

  if (url.pathname === "/api/health") {
    sendJson(res, 200, { ok: true, uptime: Math.round(process.uptime()) });
    return;
  }

  if (url.pathname === "/api/solar") {
    try {
      const force = url.searchParams.get("force") === "1";
      sendJson(res, 200, await snapshot(force));
    } catch (err) {
      const sources = err.sources || {};
      for (const name of ["shelly", "goodwe", "anker"]) {
        if (sources[name]) continue;
        const entry = cache.get(name);
        sources[name] = {
          ok: false,
          age: entry && entry.at ? Math.round((Date.now() - entry.at) / 1000) : null,
          error: config[name] ? "nicht erreichbar" : "nicht konfiguriert",
        };
      }
      sendJson(res, 503, { ts: Math.floor(Date.now() / 1000), demo: false, error: String(err.message || err), sources });
    }
    return;
  }

  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("not found");
});

server.listen(PORT, HOST, () => {
  log(`SolarHub-Bridge läuft auf http://${HOST}:${PORT}`);
  log(`Quellen: ${Object.keys(config).filter((k) => ["shelly", "goodwe", "anker"].includes(k)).join(", ") || "keine konfiguriert"}`);
  log(`Cache: ${TTL / 1000} s`);
});

process.on("SIGINT", () => {
  log("beende");
  server.close(() => process.exit(0));
});
