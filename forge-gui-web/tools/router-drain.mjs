// A router ship must not cut a game: puts a copy of the router (the real deploy/k8s/router.yaml and router.conf) in the
// forge-dev namespace with a stub table behind it, holds game sockets through its Service from inside the cluster,
// changes its config twice, and checks that open sockets go on, new connections reach the new router, and each old
// router exits soon after its last socket closes. About a minute and a half; removes everything it made. It starts and
// stops several pods on the live node: not while a pod in namespace forge has forge/state=playing.
// usage: node tools/router-drain.mjs [--manifest FILE] [--conf FILE] [--show]
//        node tools/router-drain.mjs --clean     delete what a killed run left behind
//   --manifest, --conf  other files, e.g. an older router.yaml, to see the test fail
//   --show              print the old routers' last log lines
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { Agent, createServer, get } from "node:http";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const NS = "forge-dev";
const PROFILE = process.env.MTG_MINIKUBE_PROFILE || "mtg";
const TABLE = "00000000000000aa";
const LABEL = "forge/tool=router-drain";
const LONGEST_GAME_S = 3 * 3600;
const DEFAULT_GRACE_S = 30; // what Kubernetes gives a pod that doesn't say: the held sockets must outlive it
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// In the helper pod: a table that answers each frame with the same frame.
async function stub() {
  const { createHash } = await import("node:crypto");
  const server = createServer((req, res) => res.end("table\n"));
  server.on("upgrade", (req, socket) => {
    const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.on("error", () => {});
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on("data", (d) => {
      if ((d[0] & 15) === 8) return socket.end(Buffer.from([0x88, 0]));
      const n = d[1] & 127, mask = d.subarray(2, 6);
      socket.write(Buffer.concat([Buffer.from([0x81, n]), d.subarray(6, 6 + n).map((b, i) => b ^ mask[i % 4])]));
    });
  });
  server.listen(7777, () => console.log("ready"));
}

// Also in the helper pod: does what it's told on stdin, one JSON line each way. Goes through the Service, as the
// tunnel does; a port-forward would stick to one pod.
function client(host) {
  const sockets = {}, polls = [];
  const kept = new Agent({ keepAlive: true, maxSockets: 1, timeout: 0 });
  let keptClosed = null;
  // Which config answers: the test numbers each one's health check.
  const router = (agent) => new Promise((done) => {
    const r = get({ host, path: "/healthz", agent, timeout: 3000 }, (res) => {
      let body = "";
      res.on("data", (d) => (body += d)).on("end", () => done(body.trim()));
    });
    if (agent === kept) r.on("socket", (s) => s.once("close", () => { keptClosed ??= Date.now(); }));
    r.on("timeout", () => r.destroy(new Error("timeout"))).on("error", (e) => done(`error: ${e.code ?? e.message}`));
  });
  const does = {
    open: ({ name }) => new Promise((done) => {
      const ws = new WebSocket(`ws://${host}/play/table/${TABLE}/ws`);
      const s = (sockets[name] = { ws, openedAt: Date.now(), closed: null });
      ws.onopen = () => done("open");
      ws.onclose = (e) => { s.closed = { code: e.code, after: Math.round((Date.now() - s.openedAt) / 1000) }; done(s.closed); };
    }),
    echo: ({ name }) => new Promise((done) => {
      const { ws, closed } = sockets[name];
      if (closed) return done({ closed });
      const word = `${name} ${Date.now()}`;
      setTimeout(() => done("no answer in 3 s"), 3000).unref();
      ws.onmessage = (e) => done(e.data === word ? "echo" : `wrong: ${e.data}`);
      ws.send(word);
    }),
    close: ({ name }) => { sockets[name].ws.close(); return "closing"; },
    router: () => router(false),
    // A new Service's address and the stub's name take a moment to work everywhere.
    settled: async () => {
      for (let i = 0; i < 100; i++, await sleep(100)) {
        const page = await fetch(`http://${host}/play/table/${TABLE}/`, { redirect: "manual" }).catch(() => null);
        if (page?.status === 200) return true;
      }
      return false;
    },
    keep: () => router(kept),
    keptClosed: () => keptClosed,
    // A new connection every 100 ms from here on, until `polled`.
    poll: () => { polls.length = 0; polls.timer = setInterval(async () => polls.push(await router(false)), 100); return "polling"; },
    polled: () => { clearInterval(polls.timer); return [...polls]; },
  };
  createInterface({ input: process.stdin }).on("line", async (line) => {
    const m = JSON.parse(line);
    console.log(JSON.stringify({ id: m.id, is: await does[m.do](m) }));
  }).on("close", () => process.exit());
}

async function main() {
  const args = process.argv.slice(2);
  const here = dirname(fileURLToPath(import.meta.url));
  const k8s = join(here, "..", "deploy", "k8s");
  const file = (flag, dflt) => readFileSync(args.includes(flag) ? resolve(args[args.indexOf(flag) + 1]) : join(k8s, dflt), "utf8").replaceAll("\r", "");
  const base = ["kubectl", "--context", PROFILE, "-n", NS];
  const [exe, pre] = process.platform === "win32" ? ["wsl.exe", ["-d", "Ubuntu", "-e", ...base]] : ["kubectl", base.slice(1)];
  const kubectl = (argv, { input, check = true } = {}) => {
    const r = spawnSync(exe, [...pre, ...argv], { input, encoding: "utf8", windowsHide: true });
    if (check && r.status !== 0) throw new Error(`kubectl ${argv.slice(0, 4).join(" ")}: ${r.stderr || r.error}`);
    return r.stdout;
  };
  // A short grace period of its own: a pod left draining would stay for hours.
  const clean = (label) => {
    kubectl(["delete", "deployment,service,configmap", "-l", label, "--ignore-not-found", "--wait=false"], { check: false });
    kubectl(["delete", "pod", "-l", label, "--ignore-not-found", "--grace-period=1", "--wait=true", "--timeout=60s"], { check: false });
  };
  if (args.includes("--clean")) return clean(LABEL);

  const name = `router-drain-${randomBytes(3).toString("hex")}`;
  const mine = `forge/run=${name}`;
  const labels = { "forge/tool": "router-drain", "forge/run": name };
  let failed = 0;
  const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };

  const manifest = file("--manifest", "router.yaml"), conf = file("--conf", "router.conf");
  const swap = (text, from, to) => {
    if (!text.includes(from)) throw new Error(`the router's files changed: no ${JSON.stringify(from)}`);
    return text.replaceAll(from, to);
  };
  const apply = (o) => kubectl(["apply", "-f", "-"], { input: typeof o === "string" ? o : JSON.stringify(o) });
  /** The router with its nth config, under this run's name. A new config is a new config map, as kustomize makes it. */
  const ship = (n) => {
    let c = swap(conf, "tables.forge.svc", `${name}.${NS}.svc`);
    c = swap(c, 'return 200 "ok\\n"', `return 200 "router ${n}\\n"`).replaceAll("viewer.forge.svc", `viewer-${name}.${NS}.svc`);
    apply({ apiVersion: "v1", kind: "ConfigMap", metadata: { name: `${name}-${n}`, labels }, data: { "default.conf": c } });
    let y = swap(manifest, "configMap:\n            name: forge-router", `configMap:\n            name: ${name}-${n}`);
    y = swap(y, "      labels:\n        app: forge-router\n", `      labels:\n        app: forge-router\n        forge/tool: router-drain\n        forge/run: ${name}\n`);
    apply(swap(swap(y, "name: forge-web", `name: ${name}-web`), "forge-router", name));
    kubectl(["label", "--overwrite", `deployment/${name}`, `service/${name}-web`, LABEL, mine]);
    const t = Date.now();
    kubectl(["rollout", "status", `deployment/${name}`, "--timeout=120s"]);
    return (Date.now() - t) / 1000;
  };
  /** This run's router pods: which config each has, and whether it is on its way out. */
  const routers = () => JSON.parse(kubectl(["get", "pods", "-l", `app=${name}`, "-o", "json"])).items.map((p) => ({
    pod: p.metadata.name, n: Number(p.spec.volumes.find((v) => v.configMap).configMap.name.split("-").pop()),
    leaving: !!p.metadata.deletionTimestamp, grace: p.spec.terminationGracePeriodSeconds,
  })).sort((a, b) => a.n - b.n);
  const shape = () => routers().map((r) => `${r.n}${r.leaving ? " draining" : ""}`).join(", ");
  const gone = async (n, ms) => {
    const t = Date.now();
    while (Date.now() - t < ms) {
      if (!routers().some((r) => r.n === n)) return (Date.now() - t) / 1000;
      await sleep(500);
    }
    return null;
  };

  let driver = null;
  for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => { clean(mine); process.exit(1); });
  try {
    apply({ apiVersion: "v1", kind: "ConfigMap", metadata: { name: `${name}-tool`, labels }, data: { "router-drain.mjs": readFileSync(fileURLToPath(import.meta.url), "utf8") } });
    apply({ apiVersion: "v1", kind: "Service", metadata: { name, labels }, spec: { clusterIP: "None", selector: { "forge/stub": name } } });
    apply({
      apiVersion: "v1", kind: "Pod", metadata: { name: `${name}-stub`, labels: { ...labels, "forge/stub": name } },
      spec: {
        hostname: TABLE, subdomain: name, activeDeadlineSeconds: 900, restartPolicy: "Never", automountServiceAccountToken: false,
        containers: [{
          name: "stub", image: "node:22-alpine", command: ["node", "/tool/router-drain.mjs", "stub"],
          readinessProbe: { httpGet: { path: "/", port: 7777 }, periodSeconds: 1 },
          resources: { requests: { cpu: "20m", memory: "64Mi" }, limits: { cpu: "500m", memory: "192Mi" } },
          volumeMounts: [{ name: "tool", mountPath: "/tool" }],
        }],
        volumes: [{ name: "tool", configMap: { name: `${name}-tool` } }],
      },
    });
    ship(1);
    kubectl(["wait", "--for=condition=Ready", `pod/${name}-stub`, "--timeout=120s"]);
    driver = spawn(exe, [...pre, "exec", "-i", `${name}-stub`, "--", "node", "/tool/router-drain.mjs", "client", `${name}-web`], { windowsHide: true, stdio: ["pipe", "pipe", "inherit"] });
    const waiting = new Map();
    createInterface({ input: driver.stdout }).on("line", (l) => { const m = JSON.parse(l); waiting.get(m.id)(m.is); waiting.delete(m.id); });
    let id = 0;
    const tell = (what, socket) => new Promise((done, no) => {
      waiting.set(++id, done);
      setTimeout(() => no(new Error(`the client pod didn't answer ${what}`)), 20000).unref();
      driver.stdin.write(`${JSON.stringify({ id, do: what, name: socket })}\n`);
    });
    const echoes = async (socket, when) => { const r = await tell("echo", socket); check(r === "echo", `socket ${socket} carries traffic ${when}${r === "echo" ? "" : `: ${JSON.stringify(r)}`}`); };
    /** Ships config n while new connections keep coming, and says what they met. */
    const shipUnderLoad = async (n) => {
      await tell("poll");
      const took = ship(n);
      const returned = shape();
      await sleep(3000);
      const polls = await tell("polled");
      const bad = polls.filter((p) => !/^router \d$/.test(p));
      check(bad.length === 0, `no new connection failed while config ${n} went out (${bad.length} of ${polls.length}${bad.length ? `: ${bad[0]}` : ""})`);
      const back = polls.lastIndexOf(`router ${n - 1}`) > polls.indexOf(`router ${n}`) + 20;
      check(polls.at(-1) === `router ${n}` && !back, `new connections reach router ${n} (the last says "${polls.at(-1)}")`);
      return { took, returned };
    };

    if (!(await tell("settled"))) throw new Error("the stub table never answered through the router");
    const [first] = routers();
    check(first.grace >= LONGEST_GAME_S, `a router may drain for a whole game (${first.grace} s, a game takes up to ${LONGEST_GAME_S})`);
    check((await tell("open", "A")) === "open", "socket A opens through router 1");
    check((await tell("keep")) === "router 1", "an idle keep-alive connection (the tunnel pools them) is held to router 1");
    await echoes("A", "before any ship");

    const one = await shipUnderLoad(2);
    const shipped = Date.now();
    check(one.returned === "1 draining, 2", `rollout status came back in ${one.took.toFixed(1)} s with router 1 still draining (${one.returned})`);
    await echoes("A", "after the ship");
    check((await tell("open", "B")) === "open", "socket B opens, through router 2");
    const two = await shipUnderLoad(3);
    check(two.returned === "1 draining, 2 draining, 3", `a second ship leaves both old routers draining, and waits for neither (${two.took.toFixed(1)} s: ${two.returned})`);
    await sleep(Math.max(0, shipped + (DEFAULT_GRACE_S + 15) * 1000 - Date.now()));
    await echoes("A", `${Math.round((Date.now() - shipped) / 1000)} s after its router was replaced`);
    await echoes("B", "too");
    check((await tell("keptClosed")) !== null, "the idle keep-alive connection was closed, not waited for");
    if (args.includes("--show")) for (const r of routers()) console.log(`--- router ${r.n}\n${kubectl(["logs", r.pod, "--tail=12"], { check: false })}---`);

    for (const [socket, n, left] of [["A", 1, "2 draining, 3"], ["B", 2, "3"]]) {
      await tell("close", socket);
      const s = await gone(n, 30000);
      check(s !== null && shape() === left, `router ${n} exits once socket ${socket} closes (${s === null ? "still there after 30 s" : `${s.toFixed(1)} s`}; left: ${shape()})`);
    }
  } finally {
    driver?.kill();
    clean(mine);
  }
  console.log(failed ? `${failed} failed` : "all ok");
  process.exitCode = failed ? 1 : 0;
}

const mode = process.argv[2];
if (mode === "stub") await stub();
else if (mode === "client") client(process.argv[3]);
else await main();
