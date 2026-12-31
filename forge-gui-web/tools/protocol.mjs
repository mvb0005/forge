// The wire checks every game tool shares: each message a seat gets has the shape ui/src/protocol.ts gives it, means
// something on the board that seat was sent, and gives away no hidden card.
//
// Shapes are read from protocol.ts, so a changed field is checked as soon as it's written there. What a message means
// is MEANING below, one entry per type: loadProtocol() throws when a type is in protocol.ts or PROTOCOL.md and not
// here (or the other way round), so a new message can't go unchecked.
import { readFileSync } from "node:fs";

const TS = new URL("../ui/src/protocol.ts", import.meta.url);
const MD = new URL("../PROTOCOL.md", import.meta.url);

// In protocol.ts and on the wire, with no section in PROTOCOL.md. Take a name out once it has one.
const UNDOCUMENTED = new Set(["threat"]);

// ---------------------------------------------------------------- protocol.ts

/** The exported types of a protocol.ts, as { name: type }. Covers the TypeScript that file uses, and throws on more. */
export function parseTypes(source) {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const tokens = text.match(/'[^']*'|"[^"]*"|\d+|[A-Za-z_$][\w$]*|\S/g) ?? [];
  let at = 0;
  const peek = () => tokens[at];
  const take = (want) => {
    const t = tokens[at++];
    if (want && t !== want) throw new Error(`protocol.ts: expected ${want}, got ${t} after "${tokens.slice(Math.max(0, at - 8), at - 1).join(" ")}"`);
    return t;
  };
  const list = (sep, item) => {
    if (peek() === sep) take(sep);
    const all = [item()];
    while (peek() === sep) { take(sep); all.push(item()); }
    return all;
  };
  const union = () => { const of = list("|", both); return of.length > 1 ? { k: "union", of } : of[0]; };
  const both = () => { const of = list("&", postfix); return of.length > 1 ? { k: "and", of } : of[0]; };
  const postfix = () => {
    let t = primary();
    while (peek() === "[") { take("["); take("]"); t = { k: "array", of: t }; }
    return t;
  };
  const primary = () => {
    const t = take();
    if (t === "(") { const u = union(); take(")"); return u; }
    if (t === "{") return object();
    if (/^['"]/.test(t)) return { k: "literal", value: t.slice(1, -1) };
    if (/^\d/.test(t)) return { k: "literal", value: Number(t) };
    if (t === "true" || t === "false") return { k: "literal", value: t === "true" };
    if (t === "null") return { k: "literal", value: null };
    if (["string", "number", "boolean", "unknown"].includes(t)) return { k: t };
    if (t === "keyof") return { k: "keyof", of: postfix() };
    if (!/^[A-Za-z_$]/.test(t ?? "")) throw new Error(`protocol.ts: can't read the type at ${t}`);
    if (peek() !== "<") return { k: "ref", name: t };
    take("<");
    const args = list(",", union);
    take(">");
    return { k: t, args };
  };
  const object = () => {
    const fields = {};
    while (peek() !== "}") {
      const name = take().replace(/^['"]|['"]$/g, "");
      const optional = peek() === "?" && !!take("?");
      take(":");
      fields[name] = { type: union(), optional };
      while (peek() === ";" || peek() === ",") take();
    }
    take("}");
    return { k: "object", fields };
  };
  const types = {};
  while (at < tokens.length) {
    take("export");
    take("type");
    const name = take();
    take("=");
    types[name] = union();
  }
  return types;
}

/** The plain objects a type can be (its unions spread out, its intersections merged). */
function alternatives(types, t) {
  if (t.k === "ref") {
    if (!types[t.name]) throw new Error(`protocol.ts: no type ${t.name}`);
    return alternatives(types, types[t.name]);
  }
  if (t.k === "union") return t.of.flatMap((x) => alternatives(types, x));
  if (t.k === "and") {
    return t.of.map((x) => alternatives(types, x)).reduce((all, next) =>
      all.flatMap((a) => next.map((b) => ({ k: "object", fields: { ...a.fields, ...b.fields } }))));
  }
  if (t.k !== "object") throw new Error(`protocol.ts: expected an object type, got ${t.k}`);
  return [t];
}

const show = (v) => (JSON.stringify(v) ?? "undefined").slice(0, 80);

/** What is wrong with the value for this type, as "path: problem" lines. */
function mismatch(types, t, v, path) {
  switch (t.k) {
    case "unknown": return [];
    case "string": case "boolean": return typeof v === t.k ? [] : [`${path}: ${show(v)} is no ${t.k}`];
    case "number": return Number.isFinite(v) ? [] : [`${path}: ${show(v)} is no number`];
    case "literal": return v === t.value ? [] : [`${path}: ${show(v)} isn't ${show(t.value)}`];
    case "array": return Array.isArray(v) ? v.flatMap((x, i) => mismatch(types, t.of, x, `${path}[${i}]`)) : [`${path}: ${show(v)} is no array`];
    case "keyof": return alternatives(types, t.of).some((o) => v in o.fields) ? [] : [`${path}: ${show(v)} is no key`];
    case "Partial": case "Record": {
      const [keys, of] = t.k === "Record" ? t.args : t.args[0].args; // Partial<Record<K, V>> is the only Partial here
      if (v === null || typeof v !== "object" || Array.isArray(v)) return [`${path}: ${show(v)} is no object`];
      return Object.entries(v).flatMap(([k, x]) => [...mismatch(types, keys, k, `${path} key`), ...mismatch(types, of, x, `${path}.${k}`)]);
    }
    case "ref":
      if (!types[t.name]) throw new Error(`protocol.ts: no type ${t.name}`);
      return mismatch(types, types[t.name], v, path);
    case "union": {
      const tries = t.of.map((x) => mismatch(types, x, v, path));
      return tries.some((p) => !p.length) ? [] : tries.length > 2 || v === null || typeof v !== "object" ? [`${path}: ${show(v)} is none of the choices`] : tries[0];
    }
    case "and": case "object": {
      if (v === null || typeof v !== "object" || Array.isArray(v)) return [`${path}: ${show(v)} is no object`];
      const [{ fields }] = alternatives(types, t);
      return [
        ...Object.entries(fields).flatMap(([k, f]) => (k in v ? mismatch(types, f.type, v[k], `${path}.${k}`) : f.optional ? [] : [`${path}.${k} is missing`])),
        ...Object.keys(v).filter((k) => !(k in fields)).map((k) => `${path}.${k} isn't in protocol.ts`),
      ];
    }
    default: throw new Error(`protocol.ts: can't check ${t.k}`);
  }
}

/** The types with a section under "Server to client" in PROTOCOL.md. */
export function documentedTypes(md) {
  const part = md.split(/^## /m).find((s) => s.startsWith("Server to client")) ?? "";
  return new Set([...part.matchAll(/^### (.+)$/gm)].flatMap((h) => [...h[1].matchAll(/`(\w+)`/g)].map((x) => x[1])));
}

/** The answer to an arrange (scry) that keeps every card on top in its order: before `rest`, the whole pile. */
export const arranged = (m) => ("rest" in m ? { top: m.cardIds, bottom: [] } : m.cardIds);

/** Reads the protocol and checks this file knows all of it. */
export function loadProtocol(ts = readFileSync(TS, "utf8"), md = readFileSync(MD, "utf8")) {
  const types = parseTypes(ts);
  const messages = new Map(); // type -> its shapes (ask and assist have one per kind)
  for (const o of alternatives(types, { k: "ref", name: "ServerMessage" })) {
    const t = o.fields.t.type.value;
    messages.set(t, [...(messages.get(t) ?? []), o]);
  }
  const documented = documentedTypes(md);
  const wrong = [];
  for (const t of messages.keys()) {
    if (!MEANING[t]) wrong.push(`protocol.ts has the message "${t}", which tools/protocol.mjs doesn't check: add it to MEANING`);
    if (!documented.has(t) && !UNDOCUMENTED.has(t)) wrong.push(`protocol.ts has the message "${t}", PROTOCOL.md has no section for it`);
  }
  for (const t of documented) if (!messages.has(t)) wrong.push(`PROTOCOL.md has the message "${t}", protocol.ts doesn't`);
  for (const t of Object.keys(MEANING)) if (!messages.has(t)) wrong.push(`tools/protocol.mjs checks "${t}", which protocol.ts doesn't have`);
  for (const [t, known] of Object.entries(KINDS)) {
    const kinds = (messages.get(t) ?? []).map((o) => o.fields.kind.type.value);
    for (const k of kinds) if (!known[k]) wrong.push(`protocol.ts has the ${t} kind "${k}", which tools/protocol.mjs doesn't check: add it to KINDS`);
    for (const k of Object.keys(known)) if (!kinds.includes(k)) wrong.push(`tools/protocol.mjs checks the ${t} kind "${k}", which protocol.ts doesn't have`);
  }
  if (wrong.length) throw new Error(`the tools and the protocol disagree:\n  ${wrong.join("\n  ")}`);
  // The server that knows this protocol.ts (fix/server-small: a scry sends only its own cards) has fixed some of KNOWN.
  const scrySendsRest = "rest" in messages.get("ask").find((o) => o.fields.kind.type.value === "arrange").fields;
  return { types, messages, scrySendsRest };
}

// ---------------------------------------------------------------- what the messages mean

const TIERS = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000]; // PROTOCOL.md "milestone"

const items = (w, m) => m.items.forEach((it, i) => { w.ref(it.ref, `ask ${m.kind} row ${i}`); w.is(it.i === i, `ask ${m.kind}: row ${i} is numbered ${it.i}`); });
const range = (w, m) => w.is(0 <= m.min && m.min <= m.max && m.max <= m.items.length, `ask ${m.kind}: ${m.min} to ${m.max} of ${m.items.length}`);
const pick = (w, m) => w.is(m.defaultIndex >= 0 && m.defaultIndex < m.options.length, `ask ${m.kind}: default ${m.defaultIndex} of ${m.options.length}`);

/** Per kind of ask and assist, as MEANING per type. */
const KINDS = {
  ask: {
    confirm: (w, m) => { pick(w, m); w.card(m.cardId, "ask confirm"); },
    option: pick,
    input: () => {},
    choose: (w, m) => { items(w, m); range(w, m); w.is(m.selected.every((i) => m.items[i]), `ask choose: selected ${m.selected} of ${m.items.length}`); },
    order: (w, m) => { items(w, m); range(w, m); w.card(m.cardId, "ask order"); w.is("stack" in m, "ask order without stack"); },
    ability: (w, m) => { w.card(m.cardId, "ask ability"); m.items.forEach((it) => w.ref(it.ref, "ask ability")); },
    damage: (w, m) => { w.cards([m.attackerId, ...m.blockerIds], "ask damage"); w.ref(m.defender, "ask damage"); w.is(m.damage > 0, `ask damage: ${m.damage}`); },
    amount: (w, m) => { w.card(m.sourceCardId, "ask amount"); items(w, m); w.is(m.amount > 0, `ask amount: ${m.amount}`); },
    arrange(w, m) {
      w.cards(m.cardIds, "ask arrange");
      if (protocol.scrySendsRest) w.is("rest" in m && m.cardIds.join() === m.manipulableIds.join(), `ask arrange: ${m.cardIds.length} cards, ${m.manipulableIds.length} to move, rest ${m.rest}`);
      else w.is(m.manipulableIds.every((id) => m.cardIds.includes(id)), "ask arrange: a movable card isn't in the pile");
    },
  },
  assist: {
    combat: (w, { combat: c }) => { if (c) { w.cards([...c.attackers, ...c.blockers].map((x) => x.id), "assist combat"); w.players(c.players.map((x) => x.id), "assist combat"); } },
    blockers: (w, { blockers: b }) => b?.attackers.forEach((e) => w.cards([e.attackerId, ...e.canBlock, ...e.cannotBlock.map((x) => x.id)], "assist blockers")),
    mana: (w, { mana }) => { if (mana) w.players(mana.players.map((x) => x.id), "assist mana"); },
  },
};

/** Per type: what must hold beyond the shape. `w` is the seat's Wire; ids are checked against what it was sent. */
const MEANING = {
  hello(w, m) {
    w.is(m.version === 2, `hello.version ${m.version}`);
    w.is(Array.isArray(m.caps) && typeof m.who === "string" && Number.isInteger(m.seat), "hello without caps, who or seat");
    w.seat = m.seat;
    w.greeted = true;
  },
  ended() {},
  state: (w, m) => w.state(m),
  prompt(w, m) { w.player(m.playerId, "prompt"); w.card(m.cardId, "prompt"); },
  buttons(w, m) {
    w.player(m.playerId, "buttons");
    if ("trigger" in m) w.is(m.trigger > 0 && m.ok.enabled && m.cancel.enabled, `buttons: trigger ${m.trigger} without a yes and a no`);
    if ("next" in m) w.is(m.ok.label === "OK" && m.ok.enabled && !("trigger" in m), `buttons: next ${m.next} on a question that isn't priority`);
  },
  selectables(w, m) {
    w.is(Array.isArray(m.playerIds), "selectables without playerIds");
    w.cards(m.cardIds, "selectables");
    w.players(m.playerIds ?? [], "selectables");
  },
  highlight(w, m) { m.entities.forEach((e) => w.ref(e, "highlight")); },
  // after we concede, the old playable can come again, naming the hand that left with us
  playable(w, m) { if (!w.game?.gameOver && !w.hasLost()) w.cards(m.cardIds, "playable"); },
  notice(w, m) { if (m.stackId != null) w.onStack(m.stackId, "notice"); },
  milestone(w, m) {
    w.card(m.cardId, "milestone");
    w.is(TIERS.includes(m.value), `milestone: ${m.value} is no tier`);
    w.is(m.card !== "" && m.seat >= 0, `milestone for seat ${m.seat}, card "${m.card}"`);
  },
  reveal(w, m) { w.cards(m.cardIds, "reveal"); },
  ask(w, m) {
    w.is(m.id >= w.askId, `ask ${m.id} after ask ${w.askId}`);
    w.askId = m.id;
    KINDS.ask[m.kind](w, m);
  },
  gameOver(w, m) { w.is(m.summary !== "", "gameOver without a summary"); w.winner(m.winner, "gameOver"); },
  timer(w, m) { w.is(m.seconds === null || (Number.isInteger(m.seconds) && m.seconds > 0), `timer: ${m.seconds} seconds`); },
  threat(w, m) {
    if (m.stackId == null) return w.is(!m.cardIds && !m.targeting, "threat: no stackId, yet it threatens something");
    if (!w.is(Array.isArray(m.cardIds) && "targeting" in m, "threat without cardIds or targeting")) return;
    w.is(m.cardIds.length > 0 || m.targeting, "threat to nothing");
    w.cards(m.cardIds, "threat");
    for (const id of m.cardIds) w.is(!w.cardsById.has(id) || w.isMine(w.cardsById.get(id).controllerId), `threat: ${w.nameOf(id)} isn't ours`);
    w.onStack(m.stackId, "threat");
  },
  ahead(w, m) {
    w.is(Number.isInteger(m.round) && m.round >= w.round, `ahead: round ${m.round} after ${w.round}`);
    w.round = m.round;
  },
  undoPoints(w, m) {
    m.points.forEach((p, i) => {
      w.is(i === 0 || p.id < m.points[i - 1].id, `undoPoints: ${p.id} isn't older than ${m.points[i - 1]?.id}`);
      w.is(i === 0 || p.turn <= m.points[i - 1].turn, `undoPoints: turn ${p.turn} is after ${m.points[i - 1]?.turn}`);
      w.players([p.active, p.priority], "undoPoints");
    });
  },
  undo(w, { request: r }) {
    if (!r) return;
    w.players([r.by, ...r.waiting, ...(r.waitingOn != null ? [r.waitingOn] : []), ...(r.active != null ? [r.active, r.priority] : [])], "undo");
    w.is(!r.waiting.includes(r.by), "undo: waits for the seat that asked");
    w.is(r.waiting.every((id) => !w.playersById.get(id)?.isAI), "undo: waits for a bot");
    w.is(r.approved === (r.waiting.length === 0), `undo: approved ${r.approved}, waiting for ${r.waiting.length}`);
    w.is(r.waitingOn == null || r.approved, "undo: waitingOn before it was approved");
  },
  autopass(w, m) {
    if (m.yield) {
      w.is(m.yield.label !== "", "autopass: a yield without a label");
      w.is(m.yield.kind !== "endStep" || m.yield.playerId != null, "autopass: endStep without playerId");
      if (m.yield.playerId != null) w.player(m.yield.playerId, "autopass");
      w.is(m.stopped == null, "autopass: stopped while a yield is running");
    }
    w.is(m.stopped !== "", "autopass: stopped is empty");
    if (m.stackId != null) { w.is(m.stopped != null, "autopass: stackId without stopped"); w.onStack(m.stackId, "autopass"); }
  },
  triggers(w, m) {
    w.is(new Set(m.always.map((a) => a.id)).size === m.always.length, "triggers: an id twice");
    for (const a of m.always) {
      w.is(a.id > 0 && a.card !== "" && a.text !== "", `triggers: ${show(a)}`);
      w.cards(a.cardIds, "triggers");
    }
  },
  assist: (w, m) => KINDS.assist[m.kind](w, m),
  error(w, m) { w.problem(`error from the server: ${m.message}`); },
};

// ---------------------------------------------------------------- one seat's connection

// Bugs the tools meet and don't fail on. Fixed: delete the entry and make its knownBug() a leak() or a problem().
const KNOWN = {
  WINNER: "the winner is an empty string when nobody won",
  B10: "scry and the like send the ids of the whole library, in order (WebGuiGame.manipulateCardList)",
  DEFENDER: "combat names the card -1 as defender once the battle (or planeswalker) under attack has left the battlefield",
  BLANK: "a state holds an empty card with no owner (mostly one that just died), the next ones bring the real one (the flush reads the views while the game writes them)",
  STACK: "a state's stack names a card the state doesn't hold, the next ones bring it (ViewProjector.stackCards is read before stack)",
};

let protocol = null;

const LATE = 3; // states that BLANK and STACK may take to come right: the game can be mid-change for more than one

/** A card sent while the game was still making it (known bug BLANK): nobody's, nowhere and nameless, though not hidden. */
const isBlank = (c) => c.ownerId === null && c.controllerId === null && c.zone === "other" && c.name === "";

/** Checks everything one connection is sent. Feed it each frame's text; it keeps the board as the client would. */
export class Wire {
  constructor(name = "seat") {
    protocol ??= loadProtocol();
    this.name = name;
    this.counts = {};
    this.problems = 0; // shapes, ids, sequence
    this.unknown = 0; // of those, unknown message types
    this.leaks = 0; // hidden information
    this.known = {}; // bugs we know of, counted apart: see KNOWN
    this.cardsById = new Map();
    this.playersById = new Map();
    this.game = null;
    this.stack = [];
    this.seq = null;
    this.greeted = false;
    this.askId = 0;
    this.round = 0;
    this.blankCards = new Map(); // sent empty (known bug BLANK): card id -> how many states ago
    this.lateCards = new Map(); // cards the stack named before we had them (known bug STACK), the same way
    this.awaitedStackIds = []; // [id, what]: must be on the stack at the next state
    this.shown = new Map(); // card id -> the zone it was in when a reveal or an ask showed it to us
    this.suspects = new Map(); // card id -> why it looks like a leak, until the next message can explain it
  }

  problem(what) {
    this.problems++;
    if (this.problems <= 20) console.log(`WIRE ${this.name}: ${what}`);
  }
  /** A bug that is reported and not failed on, until it's fixed (each has its name and reason where it's counted). */
  knownBug(name, what) {
    this.known[name] = (this.known[name] ?? 0) + 1;
    if (this.known[name] <= 3) console.log(`     known ${name}, ${this.name}: ${what}`);
  }
  /** Nobody won: null, not "" (known bug WINNER until the server of fix/server-small). */
  winner(name, what) {
    if (name !== "") return;
    if (protocol.scrySendsRest) this.problem(`${what}: the winner is "", not null`);
    else this.knownBug("WINNER", what);
  }
  is(ok, what) {
    if (!ok) this.problem(what);
    return ok;
  }
  leak(what) {
    this.leaks++;
    if (this.leaks <= 20) console.log(`LEAK ${this.name}: ${what}`);
  }
  nameOf(id) { return this.cardsById.get(id)?.name || `#${id}`; }
  hasLost() { return [...this.playersById.values()].some((p) => p.hasLost && this.isMine(p.id)); }
  isMine(playerId) { return !!this.game?.localPlayerIds.includes(playerId); }
  card(id, what) { if (id != null) this.is(this.cardsById.has(id), `${what}: unknown card ${id}`); }
  cards(ids, what) { ids.forEach((id) => this.card(id, what)); }
  player(id, what) { if (id != null) this.is(this.playersById.has(id), `${what}: unknown player ${id}`); }
  players(ids, what) { ids.forEach((id) => this.player(id, what)); }
  ref(r, what) { if (r) (r.kind === "card" ? this.card(r.id, what) : this.player(r.id, what)); }
  /** A card the stack names, as a source or a target. */
  onStackNow(id) { return this.stack.some((s) => s.sourceCardId === id || s.targets.some((r) => r.kind === "card" && r.id === id)); }
  /** A stack item it points at: on the stack now, or (a threat goes out before its state) in the next state. */
  onStack(id, what) { if (!this.stack.some((s) => s.id === id)) this.awaitedStackIds.push([id, what]); }

  /** Checks one frame and returns the message, null if it isn't JSON. */
  receive(raw) {
    let m;
    try {
      m = JSON.parse(raw);
    } catch {
      this.problem(`not JSON: ${raw.slice(0, 80)}`);
      return null;
    }
    this.counts[m.t] = (this.counts[m.t] ?? 0) + 1;
    const shapes = protocol.messages.get(m.t);
    if (!shapes) {
      this.unknown++;
      this.problem(`unknown message type ${show(m.t)}: ${raw.slice(0, 120)}`);
      return m;
    }
    const shape = shapes.length === 1 ? shapes[0] : shapes.find((o) => o.fields.kind?.type.value === m.kind);
    if (!shape) {
      this.unknown++;
      this.problem(`unknown ${m.t} kind ${show(m.kind)}`);
      return m;
    }
    const bad = mismatch(protocol.types, shape, m, m.t).filter((b) => {
      const c = m.t === "state" && m.cards?.[/^state\.cards\[(\d+)\]\.(ownerId|controllerId):/.exec(b)?.[1]];
      return !(c && isBlank(c)); // known bug BLANK: state() sees that the next one brings it
    });
    if (bad.length) {
      const about = (b) => { const c = m.t === "state" && m.cards?.[/^state\.cards\[(\d+)\]/.exec(b)?.[1]]; return c ? ` (${c.name || "hidden"}, ${c.zone}, card ${c.id}${c.token ? ", token" : ""})` : ""; };
      bad.slice(0, 5).forEach((b) => this.problem(b + about(b)));
      if (m.t !== "state") return m; // its meaning can't be read
    }
    this.is(this.greeted || m.t === "hello" || m.t === "error", `${m.t} before hello`);
    if (m.t !== "state") this.explain(m);
    try {
      MEANING[m.t](this, m);
    } catch (e) {
      if (!bad.length) throw e;
    }
    return m;
  }

  late(id) {
    if (!this.lateCards.has(id)) this.lateCards.set(id, 0);
  }

  /** What an earlier state got wrong: a known bug once a later one puts it right, a problem if LATE states don't. */
  settle(cards, bug, wrong, what, came = () => true) {
    for (const [id, states] of cards) {
      if (!wrong(id)) { cards.delete(id); this.knownBug(bug, `card ${id}, ${came(id) ? "put right" : "gone, never sent,"} ${states + 1} states later`); }
      else if (states + 1 >= LATE) { cards.delete(id); this.problem(`card ${id} ${what}, ${LATE} states on`); }
      else cards.set(id, states + 1);
    }
  }

  state(m) {
    this.is(m.full || m.seq === this.seq + 1, `state ${m.seq} after ${this.seq}`);
    this.seq = m.seq;
    if (m.full) {
      this.is(m.game && m.players && m.cards && m.stack && "combat" in m && m.logReset, "a full state without everything");
      this.cardsById.clear();
      this.playersById.clear();
    } else this.is(!m.logReset, "logReset on a state that isn't full");
    if (m.game) { this.game = m.game; this.winner(m.game.winner, "game"); }
    for (const p of m.players ?? []) this.playersById.set(p.id, p);
    for (const c of m.cards ?? []) this.cardsById.set(c.id, c);
    for (const id of m.removedCards ?? []) {
      this.is(this.cardsById.delete(id), `removedCards: unknown card ${id}`);
      this.shown.delete(id);
      this.suspects.delete(id);
    }
    if (m.stack) this.stack = m.stack;
    this.settle(this.blankCards, "BLANK", (id) => this.cardsById.has(id) && isBlank(this.cardsById.get(id)), "is empty");
    this.settle(this.lateCards, "STACK", (id) => !this.cardsById.has(id) && this.onStackNow(id), "is on the stack but was never sent", (id) => this.cardsById.has(id));

    if (m.game) this.players([m.game.activePlayerId, m.game.priorityPlayerId, ...m.game.localPlayerIds, ...(m.game.turnOrder ?? [])], "game");
    for (const p of m.players ?? []) {
      this.cards(Object.values(p.zones).flat(), `zones of ${p.name}`);
      this.card(p.libraryTop, `libraryTop of ${p.name}`);
      this.cards([...(p.commanders ?? []), ...(p.commanderDamage ?? [])].map((e) => e.cardId), `commanders of ${p.name}`);
      this.is(p.handCount === p.zones.hand.length, `${p.name}: handCount ${p.handCount}, ${p.zones.hand.length} cards in hand`);
    }
    for (const c of m.cards ?? []) {
      if (isBlank(c)) { if (!this.blankCards.has(c.id)) this.blankCards.set(c.id, 0); continue; }
      this.players([c.ownerId, c.controllerId, c.attachedToPlayerId], c.name || `card ${c.id}`);
      this.checkHidden(c);
    }
    for (const s of m.stack ?? []) {
      if (s.sourceCardId != null && !this.cardsById.has(s.sourceCardId)) this.late(s.sourceCardId);
      this.player(s.activatorId, "stack");
      if (s.targetStackIds) this.is(s.targetStackIds.length > 0 && s.targetStackIds.every((id) => id !== s.id && m.stack.some((o) => o.id === id)), `"${s.text.slice(0, 40)}" targets stack items ${s.targetStackIds}, which aren't there`);
      for (const r of s.targets) {
        if (r.kind === "card" && !this.cardsById.has(r.id)) this.late(r.id);
        else this.ref(r, `target of "${s.text.slice(0, 40)}"`);
      }
    }
    for (const b of m.combat?.bands ?? []) {
      this.cards([...b.attackerIds, ...b.blockerIds, ...b.plannedBlockerIds], "combat");
      if (b.defender?.kind === "card" && b.defender.id === -1) this.knownBug("DEFENDER", `attacked by ${b.attackerIds.map((id) => this.nameOf(id)).join(", ")}`);
      else this.ref(b.defender, "combat");
    }
    const awaited = this.awaitedStackIds;
    this.awaitedStackIds = [];
    for (const [id, what] of awaited) this.is(this.stack.some((s) => s.id === id), `${what}: stack item ${id} isn't on the stack`);
  }

  // ---- hidden information. Only a seat has secrets kept from it that we can judge; a spectator (seat -1) has no hand.

  /**
   * A card in the state: a hidden one says nothing, and a face in a hand or a library is one we may see. The bare id
   * of a library card is fine while the stack names it: Chaos Warp's target, shuffled in as the spell resolves.
   */
  checkHidden(c) {
    if (c.hidden) {
      const said = Object.entries({
        name: c.name, img: c.img, backImg: c.backImg, manaCost: c.manaCost, colors: c.colors, typeLine: c.typeLine, types: c.types.length,
        text: c.text, power: c.power, toughness: c.toughness, basePower: c.basePower, loyalty: c.loyalty, defense: c.defense,
        keywords: c.keywords.length, keywordLabels: c.keywordLabels, counts: c.counts, stats: c.stats,
      }).filter(([, v]) => v);
      if (said.length) this.leak(`hidden card ${c.id} in ${c.zone} says ${said.map(([k, v]) => `${k} ${show(v)}`).join(", ")}`);
    }
    this.suspects.delete(c.id);
    if (this.shown.has(c.id) && this.shown.get(c.id) !== c.zone) this.shown.delete(c.id);
    if (this.shown.has(c.id)) return;
    const owner = this.playersById.get(c.ownerId)?.name ?? c.ownerId;
    if (c.zone === "hand" && !c.hidden && !this.isMine(c.controllerId)) {
      this.suspects.set(c.id, `${c.name} in ${owner}'s hand`);
    } else if (c.zone === "library") {
      const players = [...this.playersById.values()];
      if (players.some((p) => p.libraryTop === c.id || (c.hidden && p.commanders?.some((e) => e.cardId === c.id))) || (c.hidden && this.onStackNow(c.id))) return;
      this.suspects.set(c.id, `${c.hidden ? `the id of card ${c.id}` : c.name} in ${owner}'s library`);
    }
  }

  /**
   * The message after a state: what the state showed of a hand or a library must be what this message is about. A
   * reveal or a question shows its cards. Only the ones you may move belong in an arrange (scry); the rest of the
   * library in it is bug B10, counted apart where protocol.ts has no arrange.rest yet, and a leak where it does.
   */
  explain(m) {
    if (m.t === "reveal" || m.t === "ask" || m.t === "selectables" || m.t === "highlight" || m.t === "prompt") {
      const ids = [...(m.cardIds ?? []), ...(m.items ?? []).map((it) => it.ref?.kind === "card" && it.ref.id),
        ...(m.entities ?? []).map((e) => e.kind === "card" && e.id), m.cardId].filter((id) => Number.isInteger(id));
      const fixed = m.kind === "arrange" && !protocol.scrySendsRest ? ids.filter((id) => !m.manipulableIds.includes(id) && this.cardsById.get(id)?.hidden) : [];
      for (const id of ids) {
        if (!this.cardsById.has(id) || (m.kind === "arrange" && protocol.scrySendsRest && this.cardsById.get(id).hidden)) continue;
        this.shown.set(id, this.cardsById.get(id).zone);
        this.suspects.delete(id);
      }
      if (fixed.length) this.knownBug("B10", `"${m.title}" lists ${fixed.length} hidden cards of the library in order, besides the ${m.manipulableIds.length} to arrange`);
    }
    for (const what of this.suspects.values()) this.leak(`${what}, and ${m.t} doesn't show it`);
    this.suspects.clear();
  }

  /** One line per kind of check, for the tool's report; true if nothing failed. */
  report(check) {
    const n = Object.values(this.counts).reduce((a, b) => a + b, 0);
    for (const what of this.suspects.values()) this.leak(`${what}, and nothing showed it`);
    this.suspects.clear();
    for (const id of this.lateCards.keys()) this.problem(`stack: unknown card ${id}, and no state brought it`);
    for (const id of this.blankCards.keys()) this.problem(`card ${id} was empty, and no state brought it`);
    check(n > 0 && this.problems === 0, `${this.name}: ${n} messages follow the protocol (${this.problems} problems, ${this.unknown} of unknown type)`);
    check(this.leaks === 0, `${this.name}: no hidden card given away (${this.leaks} leaks)`);
    for (const [name, times] of Object.entries(this.known)) console.log(`KNOWN ${name}, ${times} times for ${this.name}: ${KNOWN[name]}`);
    const never = [...protocol.messages.keys()].filter((t) => !this.counts[t]);
    console.log(`     ${this.name} received ${JSON.stringify(this.counts)}; never ${never.join(", ") || "none"}`);
  }
}
