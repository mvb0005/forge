// After a land drop you keep priority, and auto-pass only takes it when the new land pays for nothing (docs/AUTOPASS.md).
// One human whose hand is a land and one spell, with nothing on the battlefield, against an idle AI; one match a case.
// usage: node tools/landdrop.mjs [--port 7777] [--control-port 7790] [--verbose]
import { controlHeaders, endMatch, exit, onCrash } from "./finish.mjs";
import { Wire } from "./protocol.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : dflt;
};
const port = Number(opt("port", 7777));
const controlPort = Number(opt("control-port", 7790));
const verbose = args.includes("--verbose");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
};

let matchId = null, ws = null;
async function cleanUp() {
  if (matchId) await endMatch(controlPort, matchId);
  ws?.close();
}
onCrash(cleanUp);

/** Plays the land. What happened then: "asked" (still main 1, naming what is playable) or "passed". */
async function landDrop(land, spell, { hold = false } = {}) {
  const stateText = ["turn=3", "activeplayer=p0", "activephase=MAIN1", "p0life=20", `p0hand=${land};${spell}`,
    "p0library=Mountain;Mountain;Mountain", "p1life=20", "p1hand=", "p1library=Mountain;Mountain;Mountain"].join("\n");
  const res = await fetch(`http://127.0.0.1:${controlPort}/match`, {
    method: "POST",
    headers: controlHeaders(),
    body: JSON.stringify({ version: 1, stateText, seats: [{ kind: "human", name: "Ann" }, { kind: "ai" }] }),
  });
  const started = await res.json();
  if (res.status !== 201) throw new Error(`POST /match refused: ${started.error}`);
  matchId = started.matchId;

  const wire = new Wire("Ann"), cards = new Map(), msgs = [];
  let game = null, prompt = "", buttons = null, playable = [];
  ws = new WebSocket(`ws://127.0.0.1:${port}/ws?ticket=${started.seats.find((s) => s.ticket).ticket}`);
  const send = (o) => ws.send(JSON.stringify(o));
  ws.onmessage = (ev) => {
    const m = wire.receive(String(ev.data));
    if (!m) return;
    msgs.push(m);
    if (verbose && m.t !== "state") console.log("<<", JSON.stringify(m).slice(0, 220));
    if (m.t === "state") {
      if (m.game) game = m.game;
      for (const c of m.cards ?? []) cards.set(c.id, c);
      for (const id of m.removedCards ?? []) cards.delete(id);
    } else if (m.t === "prompt") prompt = m.message;
    else if (m.t === "buttons") buttons = m;
    else if (m.t === "playable") playable = m.cardIds;
  };
  const until = async (cond, ms = 15000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (cond()) return true;
    return false;
  };
  const inHand = (name) => [...cards.values()].find((c) => c.zone === "hand" && c.name === name);
  const mine = () => buttons?.ok.enabled && prompt.startsWith("Priority:");

  if (!await until(() => mine() && game?.phase === "MAIN1" && inHand(land))) throw new Error(`no priority in main 1 ("${prompt}")`);
  if (hold) send({ t: "holdPriority", on: true });
  const turn = game.turn;
  buttons = null;
  send({ t: "selectCard", cardId: inHand(land).id, shift: false, button: 1 });
  const left = () => game.turn !== turn || game.phase !== "MAIN1";
  await until(() => left() || (mine() && [...cards.values()].some((c) => c.zone === "battlefield" && c.name === land)));
  const result = left() ? { what: "passed", at: `${game.phase} of turn ${game.turn}` }
    : { what: mine() ? "asked" : "neither", playable: playable.map((id) => cards.get(id)?.name) };
  if (verbose) console.log("  ", land, "+", spell, JSON.stringify(result));
  wire.report((ok, what) => { if (!ok) check(false, what); });
  await cleanUp();
  matchId = ws = null;
  return result;
}

const KNOWN = []; // lands wrongly counted as no mana: printed as KNOWN, not failed
for (const land of ["Island", "Darksteel Citadel", "Cascade Bluffs"]) {
  for (const hold of [false, true]) {
    const r = await landDrop(land, "Sol Ring", { hold });
    const what = `${land}, then Sol Ring${hold ? " (holding priority)" : ""}: asked, with Sol Ring playable (${JSON.stringify(r)})`;
    if (KNOWN.includes(land) && r.what === "passed") console.log(`KNOWN ${what}`);
    else check(r.what === "asked" && r.playable.includes("Sol Ring"), what);
  }
}
for (const land of ["Island", "Cascade Bluffs"]) {
  const r = await landDrop(land, "Counterspell");
  check(r.what === "passed", `${land}, then only a Counterspell: passed (${JSON.stringify(r)})`);
}
console.log(failures ? `${failures} FAILED` : "all passed");
await exit(failures ? 1 : 0);
