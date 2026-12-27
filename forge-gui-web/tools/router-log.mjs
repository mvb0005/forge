// The router's log must never hold a seat ticket. Runs the cluster's nginx image with the real deploy/k8s/router.conf
// in Docker (WSL's on Windows), next to a stub table server, sends requests that carry tickets, and reads both of
// nginx's output streams. No cluster and no game needed; about 15 s.
// usage: node tools/router-log.mjs [--conf FILE] [--show]
//   --conf  another config, e.g. an older one, to see the test fail
//   --show  print what nginx wrote
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const LIVE = "00000000000000aa", REFUSED = "00000000000000bb", GONE = "00000000000000cc";
const TABLES = "tables.forge.svc.cluster.local";
const NODE = "node:22-alpine";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// In the first container: a table that takes sockets, and refuses a bad ticket with 4004 as the real one does.
function stub() {
  const server = createServer((req, res) => {
    if (req.url.includes("/reset")) return req.socket.destroy();
    if (req.url.includes("/slow")) return;
    req.resume().on("end", () => res.end("table\n"));
  });
  server.on("upgrade", (req, socket) => {
    socket.on("error", () => {});
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
    if (req.url.includes("ticket=bad")) socket.end(Buffer.from([0x88, 2, 4004 >> 8, 4004 & 255]));
  });
  server.listen(7777, () => console.log("ready"));
}

const table = (id, rest = "/") => `/play/table/${id}${rest}`;
// What each request is, what it asks for, and the log line it must leave: path, status, upstream status.
function cases(secret) {
  const t = `ticket=${secret}`;
  const ws = "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\n";
  const at = (id, rest = "/") => ({ path: `${table(id, rest)}?${t}`, uri: table(id, rest) });
  return [
    { name: "live table", ...at(LIVE), status: "200", up: "200" },
    { name: "ticket in the referer", path: table(LIVE, "/app.js"), head: `Referer: https://x/play/table/${LIVE}/?${t}\r\nCookie: s=${secret}\r\nUser-Agent: ${secret}\r\n`, uri: table(LIVE, "/app.js"), status: "200", up: "200" },
    { name: "socket", ...at(LIVE, "/ws"), head: ws, status: "101", up: "101" },
    { name: "socket, bad ticket", path: `${table(LIVE, "/ws")}?ticket=bad${secret}`, uri: table(LIVE, "/ws"), head: ws, status: "101", up: "101" },
    { name: "table gone (no such name)", ...at(GONE), status: "302", up: "502" },
    { name: "socket to a gone table", ...at(GONE, "/ws"), head: ws, status: "302", up: "502" },
    { name: "table refuses", ...at(REFUSED), status: "302", up: "502" },
    { name: "table hangs up", ...at(LIVE, "/reset"), status: "302", up: "502" },
    { name: "browser leaves early", ...at(LIVE, "/slow"), leave: true, status: "499", up: "-" },
    { name: "replay, viewer down", ...at(LIVE, "/replay/"), status: "200", up: null },
    { name: "replay redirect", ...at(LIVE, "/replay"), status: "302", up: "" },
    { name: "not a table", path: `/play/table/nope?${t}`, uri: "/play/table/nope", status: "302", up: "" },
    { name: "encoded question mark", path: `${table(LIVE, "/ws")}%3F${t}`, uri: table(LIVE, "/ws"), status: "200", up: "200" },
    { name: "ticket as a path", path: table(LIVE, `/${secret}`), uri: table(LIVE), status: "200", up: "200" },
    { name: "line feed and quote in the path", path: `${table(LIVE, "/a%0A%22b")}?${t}`, uri: table(LIVE, '/a\n"b'), status: "200", up: "200" },
    { name: "long URL", path: `${table(LIVE)}?${t}&x=${"x".repeat(3000)}`, uri: table(LIVE), status: "200", up: "200" },
    { name: "URL over the limit", path: `${table(LIVE)}?${t}&x=${"x".repeat(40000)}`, uri: null, status: "414", up: "" },
    { name: "header over the limit", ...at(LIVE), head: `X-Long: ${secret}${"x".repeat(40000)}\r\n`, status: "400", up: "" },
    { name: "not HTTP", raw: `GET /play/table/${LIVE}/?${t} HTTP/9.x\r\n\r\n`, uri: null, status: "505", up: "" },
    { name: "disk full", ...at(LIVE), method: "POST", body: 400000, status: "500", up: "" },
    { name: "health check", path: `/healthz?${t}`, quiet: true, status: "200" },
  ];
}

// In the second container: sends them one at a time, so the log's lines come in this order.
async function client(secret) {
  for (const c of cases(secret)) {
    const first = await new Promise((done) => {
      const s = connect(8080, "router");
      let got = "";
      s.on("data", (d) => (got += d)).on("error", () => {}).on("close", () => done(got.split("\r\n")[0]));
      const length = c.body ? `Content-Length: ${c.body}\r\n` : "";
      const close = /Upgrade/.test(c.head ?? "") ? "" : "Connection: close\r\n";
      s.write(c.raw ?? `${c.method ?? "GET"} ${c.path} HTTP/1.1\r\nHost: router\r\n${close}${length}${c.head ?? ""}\r\n`);
      if (c.body) s.write("b".repeat(c.body));
      setTimeout(() => s.destroy(), c.leave || !close ? 500 : 5000).unref();
    });
    console.log(JSON.stringify([c.name, first]));
    await sleep(100);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const here = dirname(fileURLToPath(import.meta.url));
  const k8s = join(here, "..", "deploy", "k8s");
  const conf = args.includes("--conf") ? resolve(args[args.indexOf("--conf") + 1]) : join(k8s, "router.conf");
  const image = /image: (\S*nginx\S*)/.exec(readFileSync(join(k8s, "router.yaml"), "utf8"))[1];
  // -e: no shell in between, which would expand the arguments.
  const [cmd, pre] = process.platform === "win32" ? ["wsl.exe", ["-d", "Ubuntu", "-e"]] : [null, []];
  const run = (argv, o = {}) => {
    const [exe, ...rest] = cmd ? [cmd, ...pre, ...argv] : argv;
    const r = spawnSync(exe, rest, { encoding: "utf8", windowsHide: true, ...o });
    if (r.status !== 0 && o.check !== false) throw new Error(`${argv.slice(0, 3).join(" ")}: ${r.stderr || r.error}`);
    return r;
  };
  const docker = (argv, o) => run(["docker", ...argv], o);
  const mount = cmd ? run(["wslpath", "-a", conf.replaceAll("\\", "/")]).stdout.trim() : conf;
  const self = readFileSync(fileURLToPath(import.meta.url), "utf8");

  const net = `router-log-${randomBytes(4).toString("hex")}`;
  const secret = randomBytes(16).toString("hex");
  let failed = 0;
  const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };
  try {
    for (const i of [image, NODE]) if (docker(["image", "inspect", i], { check: false }).status !== 0) docker(["pull", "-q", i]);
    docker(["network", "create", net]);
    const dns = ["--add-host", "kube-dns.kube-system.svc.cluster.local:127.0.0.11"];
    const alias = (n) => ["--network-alias", n];
    const table = spawn(cmd ?? "docker", [...(cmd ? [...pre, "docker"] : []), "run", "--rm", "-i", "--name", `${net}-table`, "--network", net,
      ...alias(`${LIVE}.${TABLES}`), ...alias(TABLES), NODE, "node", "--input-type=module", "-", "stub"], { windowsHide: true });
    table.stdin.end(self);
    await new Promise((ok, no) => { table.stdout.once("data", ok); table.once("exit", () => no(new Error("the stub table did not start"))); });
    // Its own name for the refusing table: nothing listens on 7777 there. The small /tmp fills up on a large upload.
    docker(["run", "-d", "--name", `${net}-nginx`, "--network", net, ...alias("router"), ...alias(`${REFUSED}.${TABLES}`), ...dns,
      "--user", "101:101", "--cap-drop", "ALL", "--tmpfs", "/tmp:size=64k,mode=1777", "-v", `${mount}:/etc/nginx/conf.d/default.conf:ro`, image]);
    const syntax = docker(["exec", `${net}-nginx`, "nginx", "-t"], { check: false });
    check(syntax.status === 0, `nginx -t${syntax.status ? `: ${syntax.stderr}` : ""}`);
    const sent = docker(["run", "--rm", "-i", "--network", net, NODE, "node", "--input-type=module", "-", "client", secret], { input: self });
    const answers = sent.stdout.trim().split("\n").map((l) => JSON.parse(l)[1]);
    await sleep(500);
    const { stdout, stderr } = docker(["logs", `${net}-nginx`]);
    if (args.includes("--show")) console.log(`--- stdout\n${stdout}--- stderr\n${stderr}---`);

    const all = cases(secret);
    all.forEach((c, i) => check(answers[i]?.startsWith(`HTTP/1.1 ${c.status}`) || c.leave, `${c.name}: answered ${answers[i] || "nothing"}`));
    for (const [name, text] of [["stdout", stdout], ["stderr", stderr]]) {
      const bad = text.split("\n").filter((l) => l.includes(secret) || /ticket/i.test(l));
      check(bad.length === 0, `no ticket in ${name} (${bad.length} of ${text.split("\n").length - 1} lines)`);
    }
    check(/start worker process/.test(stderr), "nginx's own messages still reach stderr");
    // The image's entrypoint prints a few lines of its own first.
    const lines = stdout.split("\n").filter((l) => l && !l.startsWith("/docker-entrypoint") && !/^\d+-.*\.sh: /.test(l));
    const logged = lines.map((l) => { try { return JSON.parse(l); } catch { return null; } });
    check(logged.every(Boolean), `every access line is JSON (${logged.filter(Boolean).length} of ${lines.length})`);
    const want = all.filter((c) => !c.quiet);
    check(logged.length === want.length, `one line per request, none for the health check (${logged.length} for ${want.length})`);
    want.forEach((c, i) => {
      const l = logged[i];
      const ok = l && String(l.status) === c.status && (c.uri === null || l.uri === c.uri) && (c.up === null || l.upstream_status === c.up)
        && l.ev === "rt.req" && l.msg === l.ev && !Number.isNaN(Date.parse(l.time));
      check(ok, `${c.name}: logged ${l ? JSON.stringify([l.uri, l.status, l.upstream_status]) : "nothing"}`);
    });
  } finally {
    docker(["rm", "-f", `${net}-nginx`, `${net}-table`], { check: false });
    docker(["network", "rm", net], { check: false });
  }
  console.log(failed ? `${failed} failed` : "all ok");
  process.exitCode = failed ? 1 : 0;
}

const mode = process.argv[2];
if (mode === "stub") stub();
else if (mode === "client") await client(process.argv[3]);
else await main();
