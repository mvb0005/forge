// A table with several people, for the tools that need more than one seat: starts a match on a saved board, connects
// each human seat, and checks every message they get (protocol.mjs). Used by hidden.mjs and undo.mjs.
import { readFileSync } from "node:fs";
import { controlHeaders, endMatch, exit, onCrash } from "./finish.mjs";
import { Wire, arranged } from "./protocol.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : dflt;
};
const port = Number(opt("port", 7777));
const controlPort = Number(opt("control-port", 7790));
const verbose = args.includes("--verbose");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
export const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
  return ok;
};

const tables = [];
const closeAll = async () => {
  for (const t of tables.splice(0)) await t.end();
};
onCrash(closeAll);
/** Ends what is still running and exits with the result. */
export async function finish() {
  await closeAll();
  console.log(failures ? `${failures} FAILED` : "all passed");
  await exit(failures ? 1 : 0);
}

export async function until(what, cond, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) if (cond()) return true;
  return check(false, `timed out waiting for: ${what} (${tables.flatMap((t) => t.clients).map((c) => `${c.name}: "${c.prompt.split("\n")[0]}"`).join(", ")})`);
}

/** One connection. `look` sees each frame before it's handled. */
export function connect(name, ticket, look) {
  const c = { name, ticket, wire: new Wire(name), msgs: [], log: [], prompt: "", buttons: null, selPlayers: [], selCards: [], undo: null };
  c.send = (o) => {
    if (verbose) console.log(`${name} >>`, JSON.stringify(o));
    if (o.t === "ok" || o.t === "cancel") c.buttons = null; // this prompt is answered: wait for the next one's
    c.ws.send(JSON.stringify(o));
  };
  c.open = () => {
    c.ws = new WebSocket(`ws://127.0.0.1:${port}/ws?ticket=${ticket}`);
    c.ws.onmessage = (ev) => {
      const raw = String(ev.data);
      if (verbose) console.log(`${name} <<`, raw.slice(0, 220));
      look?.(raw, c);
      const m = c.wire.receive(raw);
      if (!m) return;
      c.msgs.push(m);
      if (m.t === "state") c.log = [...(m.logReset ? [] : c.log), ...(m.logAppend ?? [])].slice(-200);
      else if (m.t === "prompt") c.prompt = m.message;
      else if (m.t === "buttons") c.buttons = m;
      else if (m.t === "selectables") { c.selPlayers = m.playerIds; c.selCards = m.cardIds; }
      else if (m.t === "undo") c.undo = m.request ?? null;
      else if (m.t === "ask") (c.onAsk ?? answer)(m, c);
    };
  };
  c.open();
  c.player = (who) => [...c.wire.playersById.values()].find((p) => p.name === who);
  c.id = (who) => c.player(who)?.id;
  c.life = (who) => c.player(who)?.life;
  c.game = () => c.wire.game;
  c.stack = () => c.wire.stack;
  /** Asked for priority, with OK to press. */
  c.asked = () => !!c.buttons?.ok.enabled && c.prompt.startsWith("Priority:");
  c.held = (card) => [...c.wire.cardsById.values()].find((x) => x.zone === "hand" && x.name === card && x.controllerId === c.id(name));
  return c;
}

/** The default answer: the one offered, as few as allowed, the order it came in. */
export function answer(m, c) {
  const value = m.defaultIndex ?? (m.kind === "choose" || m.kind === "order" ? m.items.slice(0, m.min).map((it) => it.i) : m.kind === "arrange" ? arranged(m) : null);
  c.send({ t: "answer", id: m.id, value });
}

/** Starts a match on a saved board and plays the opening questions, until the first seat has priority in main 1. */
export async function table(state, seats, look) {
  const stateText = readFileSync(new URL(`./states/${state}`, import.meta.url), "utf8"); // so a server without the file can play it
  const res = await fetch(`http://127.0.0.1:${controlPort}/match`, { method: "POST", headers: controlHeaders(), body: JSON.stringify({ version: 1, stateText, seats }) });
  const started = await res.json();
  if (res.status !== 201) {
    console.log("FAIL POST /match refused:", started.error);
    failures++;
    await finish();
  }
  const clients = started.seats.filter((s) => s.ticket).map((s) => connect(s.name, s.ticket, look));
  const t = {
    clients,
    watchTicket: started.watchTicket,
    async end() {
      if (!(await endMatch(controlPort, started.matchId))) check(false, "the match ends");
      for (const c of clients) c.ws.close();
    },
    /** Reports what the seats were sent, and ends the match. */
    async close() {
      tables.splice(tables.indexOf(t), 1);
      await t.end();
      for (const c of clients) c.wire.report(check);
    },
  };
  tables.push(t);
  const first = clients[0];
  const ready = () => first.asked() && first.game()?.phase === "MAIN1";
  for (const end = Date.now() + 30000; Date.now() < end && !ready(); await sleep(200)) {
    for (const c of clients) {
      if (/Who would you like to start/.test(c.prompt) && c.id(first.name) != null) c.send({ t: "selectPlayer", playerId: c.id(first.name), shift: false, button: 1 });
      else if (c.buttons?.ok.enabled && !c.prompt.startsWith("Priority:")) c.send({ t: "ok" });
    }
  }
  check(ready(), `${first.name} has priority in main phase 1 of ${state}`);
  return t;
}

/** Casts a card from hand, at a player if it asks for a target, paying automatically, until it's on the stack. */
export async function cast(c, card, at) {
  const before = c.stack().length;
  const from = c.msgs.length;
  const target = at && c.id(at);
  c.send({ t: "selectCard", cardId: c.held(card).id, shift: false, button: 1 });
  let aimed = false; // the only possible target is chosen without asking
  return until(`${card} on the stack`, () => {
    if (at && !aimed && c.selPlayers.includes(target)) { aimed = true; c.send({ t: "selectPlayer", playerId: target, shift: false, button: 1 }); }
    if (/Pay Mana Cost/.test(c.prompt) && c.buttons?.ok.enabled) c.send({ t: "ok" });
    return c.msgs.slice(from).some((m) => m.t === "state" && m.stack?.length > before); // it may have resolved by now
  });
}
