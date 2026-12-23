#!/usr/bin/env node
import readline from "node:readline";

const REGIONS = {
  eu: "https://eu-semsplus.goodwe.com",
  cn: "https://cn-semsplus.goodwe.com",
  au: "https://au-semsplus.goodwe.com",
  hk: "https://hk-semsplus.goodwe.com",
  us: "https://us-semsplus.goodwe.com",
};

const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf(`--${name}`);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
}

function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(question, (answer) => { rl.close(); resolve(answer.trim()); }));
}

function askHidden(question) {
  return new Promise((resolve) => {
    process.stdout.write(question);
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let value = "";
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") {
          if (wasRaw !== undefined) stdin.setRawMode(wasRaw);
          stdin.pause();
          stdin.removeListener("data", onData);
          process.stdout.write("\n");
          resolve(value);
          return;
        }
        if (ch === "\u0003") {
          process.stdout.write("\n");
          process.exit(1);
        }
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

function redact(value, depth = 0) {
  if (depth > 4 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.slice(0, 5).map((v) => redact(v, depth + 1));
  const out = {};
  for (const [key, val] of Object.entries(value)) {
    if (/token|uid|session|secret|pwd|password|auth|cookie/i.test(key)) out[key] = "(versteckt)";
    else if (val !== null && typeof val === "object") out[key] = redact(val, depth + 1);
    else out[key] = val;
  }
  return out;
}

function collectNumeric(node, prefix = "", out = [], depth = 0) {
  if (depth > 6 || node === null || typeof node !== "object") return out;
  for (const [key, value] of Object.entries(node)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "number") out.push([path, value]);
    else if (value !== null && typeof value === "object") collectNumeric(value, path, out, depth + 1);
  }
  return out;
}

function findStations(node, out = [], depth = 0) {
  if (depth > 6 || node === null || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const item of node) findStations(item, out, depth + 1);
    return out;
  }
  const id = node.stationId ?? node.station_id ?? node.sid;
  if (id && (node.stationName || node.name || node.station_name)) out.push(node);
  for (const value of Object.values(node)) {
    if (value !== null && typeof value === "object") findStations(value, out, depth + 1);
  }
  return out;
}

async function post(url, body, headers = {}) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* keine JSON-Antwort */ }
  return { status: response.status, ok: response.ok, json, text };
}

async function main() {
  console.log("SolarHub · SEMS+ Login-Test");
  console.log("Prüft nur die Anmeldung. Es wird nichts gespeichert und nichts gesendet ausser an GoodWe.\n");

  const region = arg("region", "eu");
  const base = arg("base", REGIONS[region] || REGIONS.eu);

  let email = arg("email", "");
  if (!email) email = await ask("SEMS-E-Mail: ");
  if (!email) {
    console.log("Ohne E-Mail geht es nicht. Abbruch.");
    process.exit(1);
  }

  let password = arg("password", process.env.SEMS_PASSWORD || "");
  if (!password) password = await askHidden("SEMS-Passwort (wird nicht angezeigt): ");
  if (!password) {
    console.log("Ohne Passwort geht es nicht. Abbruch.");
    process.exit(1);
  }

  console.log(`\nServer: ${base}`);
  console.log("1) Login …");

  const login = await post(`${base}/auth/cross-login`, {
    account: email,
    pwd: Buffer.from(password, "utf8").toString("base64"),
    rememberMe: true,
  });

  if (!login.ok || !login.json) {
    console.log(`\n✗ Login fehlgeschlagen (HTTP ${login.status}).`);
    console.log("  Antwort: " + login.text.replace(/\s+/g, " ").slice(0, 300));
    console.log("\nMögliche Ursachen: falsches Passwort, Konto liegt auf einer anderen Region");
    console.log("(dann --region cn/au/hk/us), oder das Konto existiert nur im alten SEMS-Portal.");
    process.exit(1);
  }

  const payload = login.json.data || login.json;
  const token = payload.token || payload.accessToken;
  const uid = payload.uid || payload.userId;
  if (!token) {
    console.log("\n✗ Antwort ohne Token.");
    console.log("  Antwort: " + JSON.stringify(redact(login.json)).slice(0, 400));
    process.exit(1);
  }
  console.log(`2) ✓ Login OK (Code ${login.json.code ?? "?"})`);

  console.log("3) Anlagen abfragen …");
  const headers = { token, ...(uid ? { uid } : {}) };
  let stations = await post(`${base}/stations/simple-query`, { pageIndex: 1, pageSize: 50 }, headers);
  if (!stations.ok) {
    stations = await post(`${base}/stations/simple-query`, {}, headers);
  }

  if (!stations.ok || !stations.json) {
    console.log(`\n✗ Anlagenabruf fehlgeschlagen (HTTP ${stations.status}).`);
    console.log("  Antwort: " + stations.text.replace(/\s+/g, " ").slice(0, 300));
    process.exit(1);
  }

  const found = findStations(stations.json);
  if (!found.length) {
    console.log("\n✗ Keine Anlage im Konto gefunden.");
    console.log("  Antwort: " + JSON.stringify(redact(stations.json)).slice(0, 500));
    process.exit(1);
  }

  console.log(`4) ✓ ${found.length} Anlage(n) gefunden:\n`);
  for (const station of found) {
    const id = station.stationId ?? station.station_id ?? station.sid;
    const name = station.stationName ?? station.name ?? station.station_name;
    console.log(`   Name: ${name}`);
    console.log(`   Plant-ID: ${id}`);
    const numbers = collectNumeric(station).slice(0, 25);
    if (numbers.length) {
      console.log("   Zahlenwerte (daraus wird die Kachel gespeist):");
      for (const [path, value] of numbers) console.log(`     ${path} = ${value}`);
    }
    console.log("");
  }

  const first = found[0];
  const firstId = first.stationId ?? first.station_id ?? first.sid;
  console.log("So sieht der passende Block für config.json aus:\n");
  console.log(JSON.stringify({
    goodwe: {
      mode: "semsplus",
      base,
      account: email,
      password: "DEIN-PASSWORT",
      plantId: firstId,
    },
  }, null, 2));
  console.log("\nSchick mir die Liste der Zahlenwerte (ohne Passwort) – dann setze ich das Mapping fest.");
}

main().catch((error) => {
  console.log("\n✗ Unerwarteter Fehler: " + (error && error.message ? error.message : error));
  process.exit(1);
});
