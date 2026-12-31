// The game tests, one after another against one server, with one summary. Exits non-zero if anything failed; nothing is
// retried, so a flaky failure shows.
// usage: node tools/run-tests.mjs --pod [--quick]                      this branch's dev pod (tools/dev.mjs up)
//        node tools/run-tests.mjs --port 7777 --control-port 7790 [--ui http://127.0.0.1:5173/] [--quick] [--logs DIR]
//   --quick   without the full random game (that one takes 0.5 to 6 minutes, the rest about 3)
//   --logs    keep each tool's output there (default: a new temp folder); a failed tool's output is printed as well.
//             The full game's messages are there too (full-game.jsonl), since its decks are random
// KNOWN in the summary counts bugs the tools know of and don't fail on (tools/protocol.mjs names them): look at them.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { controlHeaders, endMatch, exit } from "./finish.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : dflt;
};
const file = (name) => fileURLToPath(new URL(name, import.meta.url));
const stop = async (why) => { console.error(why); await exit(2); };

let port = Number(opt("port", 0)), controlPort = Number(opt("control-port", 0)), ui = opt("ui", null);
if (args.includes("--pod")) {
  const r = spawnSync(process.execPath, [file("dev.mjs"), "status"], { encoding: "utf8", windowsHide: true });
  const at = /UI (http:\/\/127\.0\.0\.1:(\d+)\/)/.exec(r.stdout);
  if (!at) await stop(`no dev pod for this branch (node tools/dev.mjs up): ${(r.stdout + r.stderr).trim()}`);
  const head = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", windowsHide: true }).stdout.trim();
  const commit = /^ {2}([0-9a-f]{7,}) /m.exec(r.stdout)?.[1];
  if (!/ {2}running\b/.test(r.stdout) || !commit || !head.startsWith(commit)) {
    await stop(`the pod isn't running this commit (${head.slice(0, 11)}) yet:\n${r.stdout}`);
  }
  // dev.mjs gives a pod three ports in a row: UI, http, control
  [ui, port, controlPort] = [at[1], Number(at[2]) + 1, Number(at[2]) + 2];
}
if (!port || !controlPort) await stop("say which server: --pod, or --port and --control-port");

const logs = opt("logs", null) ?? mkdtempSync(join(tmpdir(), "forge-tests-"));
mkdirSync(logs, { recursive: true });
const smoke = (state) => ({ name: `smoke ${state}`, run: ["smoke.mjs", "--turns", "5", "--state", `${state}.txt`], limit: 180 });
const TOOLS = [
  { name: "protocol", run: ["--test", "--test-reporter=tap", "protocol.test.mjs"], limit: 60, offline: true },
  { name: "lifecycle", run: ["lifecycle.mjs", ...(ui ? ["--ui", ui] : [])], limit: 180 },
  { name: "passahead", run: ["passahead.mjs"], limit: 180 },
  { name: "passahead --three", run: ["passahead.mjs", "--three"], limit: 180 },
  { name: "autopass", run: ["autopass.mjs"], limit: 180 },
  { name: "triggers", run: ["triggers.mjs"], limit: 180 },
  { name: "resolveall", run: ["resolveall.mjs"], limit: 180 },
  { name: "landdrop", run: ["landdrop.mjs"], limit: 180 },
  { name: "counter", run: ["counter.mjs"], limit: 180 },
  { name: "hidden", run: ["hidden.mjs"], limit: 180 },
  { name: "undo", run: ["undo.mjs"], limit: 180 },
  { name: "reconnect", run: ["reconnect.mjs"], limit: 180 },
  // the saved boards smoke has expected values for
  ...["blockers-evasion", "blockers-menace", "fields-badges", "stack-order", "targets-hexproof"].map(smoke),
  ...(args.includes("--quick") ? [] : [{ name: "smoke, a full game", run: ["smoke.mjs", "--save", join(logs, "full-game.jsonl")], limit: 660 }]),
];

const match = async () => (await fetch(`http://127.0.0.1:${controlPort}/match`, { headers: controlHeaders() })).json();
const before = await match().catch((e) => stop(`no game server on control port ${controlPort}: ${e.cause?.message ?? e.message}`));
if (before.state === "playing") {
  await stop(`match ${before.matchId} is being played there. End it first: curl -X DELETE http://127.0.0.1:${controlPort}/match/${before.matchId}`);
}

function play(tool) {
  return new Promise((done) => {
    const run = tool.run.map((a) => (a.endsWith(".mjs") ? file(a) : a));
    const child = spawn(process.execPath, [...run, ...(tool.offline ? [] : ["--port", String(port), "--control-port", String(controlPort)])], { windowsHide: true });
    let out = "", late = false;
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const timer = setTimeout(() => { late = true; child.kill(); }, tool.limit * 1000);
    child.on("close", (code) => { clearTimeout(timer); done({ out, code, late }); });
  });
}

const rows = [];
const t0 = Date.now();
let stuck = false;
for (const tool of TOOLS) {
  if (stuck) { rows.push({ name: tool.name, ok: 0, failed: 0, known: 0, skipped: 0, secs: 0, why: "NOT RUN: a match won't end" }); continue; }
  const from = Date.now();
  const { out, code, late } = await play(tool);
  const secs = (Date.now() - from) / 1000;
  const count = (re) => (out.match(re) ?? []).length;
  const row = { name: tool.name, ok: count(/^ok /gm), failed: count(/^(FAIL|not ok) /gm), known: count(/^KNOWN /gm), skipped: count(/^SKIP /gm), secs, why: "" };
  if (late) row.why = `TIMED OUT after ${tool.limit} s`;
  else if (code !== 0) row.why = `exit ${code}`;
  else if (row.failed) row.why = "FAIL lines, yet exit 0";
  else if (!row.ok && !row.skipped) row.why = "checked nothing";
  if (!tool.offline) {
    const left = await match().catch(() => null);
    if (!left) row.why ||= "the server is gone";
    else if (left.state === "playing") {
      row.why ||= "left its match running";
      if (!(await endMatch(controlPort, left.matchId))) stuck = true;
    }
  }
  rows.push(row);
  writeFileSync(join(logs, `${tool.name.replace(/[^\w-]+/g, "_")}.txt`), out);
  console.log(`${row.why ? "FAIL" : row.ok ? "ok  " : "skip"} ${row.name} (${secs.toFixed(0)} s)`);
  if (row.why) console.log(out.split("\n").map((l) => `     | ${l}`).join("\n"));
  else for (const l of out.match(/^(KNOWN|SKIP) .*/gm) ?? []) console.log(`     ${l}`);
}

const wide = Math.max(...rows.map((r) => r.name.length));
const line = (name, ...cells) => console.log(name.padEnd(wide) + cells.map((c) => String(c).padStart(8)).join(""));
const sum = (k) => rows.reduce((n, r) => n + r[k], 0);
console.log();
line("tool", "ok", "failed", "known", "skipped", "seconds");
for (const r of rows) {
  line(r.name, r.ok, r.failed, r.known, r.skipped, r.secs.toFixed(1), ...(r.why ? [`  ${r.why}`] : []));
}
const bad = rows.filter((r) => r.why);
line("total", sum("ok"), sum("failed"), sum("known"), sum("skipped"), ((Date.now() - t0) / 1000).toFixed(1));
console.log(`\n${bad.length ? `FAILED: ${bad.map((r) => r.name).join(", ")}` : "all passed"}; output in ${logs}`);
await exit(bad.length ? 1 : 0);
