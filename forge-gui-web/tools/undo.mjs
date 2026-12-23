// Undo (docs/UNDO.md, PROTOCOL.md "undoPoints and undo") on tools/states/autopass.txt: Ann (active, four Shocks) and
// Ben (two Shocks), then Ann against a bot, then Ann and Ben with a bot between them.
// usage: node tools/undo.mjs [--port 7777] [--control-port 7790] [--verbose]
// 1. The history: newest first, the newest with nothing after it, the one before Ann's Shock saying what it did.
// 2. Ann asks to undo her Shock, Ben declines. 3. She asks again and withdraws. Both leave the board as it was.
// 4. Ben accepts: both boards are exactly what they were before the Shock, the log too, and a spectator's as well; Ann can play it again.
// 5. Ben asks while Ann is choosing a target: approved, it waits for her. 6. Ben leaves: he isn't waited for.
// 7. Against a bot it happens at once. 8. With a bot at the table only the person is asked.
import { cast, check, connect, finish, sleep, table, until } from "./seats.mjs";

/** What a rewind must bring back. Not the board facts and stats, which are read later (PROTOCOL.md "Board facts"). */
function boardOf(c) {
  const { turn, phase, activePlayerId, priorityPlayerId } = c.game();
  const players = [...c.wire.playersById.values()].map(({ colorIdentity, ...p }) => p);
  const cards = [...c.wire.cardsById.values()].map(({ basePower, baseToughness, counts, stats, keywordLabels, ...x }) => x);
  const sorted = (list) => list.sort((a, b) => a.id - b.id);
  return { game: { turn, phase, activePlayerId, priorityPlayerId }, players: sorted(players), cards: sorted(cards), stack: c.stack(), log: c.log };
}
/** The first thing that differs, "" if nothing does. */
function differs(was, is, path = "") {
  if (JSON.stringify(was) === JSON.stringify(is)) return "";
  if (was && is && typeof was === "object" && typeof is === "object") {
    for (const k of new Set([...Object.keys(was), ...Object.keys(is)])) {
      const d = differs(was[k], is[k], `${path}.${k}`);
      if (d) return d;
    }
  }
  return `${path}: ${JSON.stringify(was)?.slice(0, 100)} is now ${JSON.stringify(is)?.slice(0, 100)}`;
}
function same(clients, before, what) {
  const d = clients.map((c, i) => differs(before[i], boardOf(c)) && `${c.name}${differs(before[i], boardOf(c))}`).filter(Boolean);
  check(d.length === 0, `${what}${d.length ? `: ${d.join("; ")}` : ""}`);
}
const boards = (...clients) => clients.map(boardOf);
const newest = (c, t) => c.msgs.filter((m) => m.t === t).at(-1);
const told = (c, from, title) => c.msgs.slice(from).some((m) => m.t === "notice" && m.title === title);
async function history(c) {
  const from = c.msgs.length;
  c.send({ t: "undoPoints" });
  await until("the history", () => c.msgs.slice(from).some((m) => m.t === "undoPoints"));
  return newest(c, "undoPoints")?.points ?? [];
}
const idle = (c) => c.asked() && c.stack().length === 0;
/** Ann Shocks herself, everyone lets it resolve, and she has priority again. */
async function shockHerself(ann, others) {
  const life = ann.life("Ann");
  await cast(ann, "Shock", "Ann");
  await until("the Shock to resolve", () => {
    for (const c of others) if (c.asked() && c.stack().length) c.send({ t: "ok" });
    return ann.life("Ann") === life - 2 && idle(ann);
  });
  await sleep(300); // the last state of it
  return ann.life("Ann") === life - 2;
}
async function rewound(clients, from, what) {
  await until("the rewind", () => clients.every((c, i) => told(c, from[i], "Rewound") && !c.undo) && clients[0].asked());
  await sleep(300);
  clients.forEach((c, i) => {
    const after = c.msgs.slice(from[i]);
    check(told(c, from[i], "Rewound") && after.some((m) => m.t === "state" && m.full && m.logReset) && !c.undo, `${what}: ${c.name} gets a full state, "Rewound", and no request is left`);
  });
}
const marks = (...clients) => clients.map((c) => c.msgs.length);

{
  const t = await table("autopass.txt", [{ kind: "human", name: "Ann" }, { kind: "human", name: "Ben" }]);
  const [ann, ben] = t.clients;
  const watcher = connect("Spectator", t.watchTicket);
  t.clients.push(watcher);
  await until("the spectator's board", () => watcher.game());
  await sleep(300);
  const before = boards(ann, ben);
  const watched = boards(watcher);
  const now = (await history(ann))[0];
  check(now?.after.length === 0 && now.phase === "MAIN1" && now.priority === ann.id("Ann"), `1. the newest point is now, Ann to act (${JSON.stringify(now)})`);
  check(await shockHerself(ann, [ben]), "1. Ann Shocks herself");
  const points = await history(ann);
  const point = points.find((p) => p.id === now?.id);
  check(points[0].id > now.id && points[0].after.length === 0, "1. there is a newer point, with nothing after it");
  check(point?.after.some((e) => /Shock/.test(e.message)), `1. the point before the Shock says so: ${point?.after.map((e) => e.message).join(" | ").slice(0, 120)}`);

  const shocked = boards(ann, ben);
  let from = marks(ann, ben);
  ann.send({ t: "undoTo", id: point.id });
  await until("Ben to be asked", () => ann.undo && ben.undo);
  check([ann, ben].every((c) => c.undo?.id === point.id && c.undo.by === ann.id("Ann") && c.undo.waiting.join() === `${ann.id("Ben")}` && !c.undo.approved), `2. both see Ann's request, waiting for Ben (${JSON.stringify(ben.undo)})`);
  ann.send({ t: "undoAnswer", id: point.id, accept: true });
  await sleep(500);
  check(!!ben.undo && !told(ben, from[1], "Rewound"), "2. Ann can't accept for him");
  ben.send({ t: "undoAnswer", id: point.id, accept: false });
  await until("the request to close", () => !ann.undo && !ben.undo && told(ann, from[0], "Undo declined"));
  check(told(ann, from[0], "Undo declined") && !ann.undo && !ben.undo, `2. Ben declines, and Ann is told: "${newest(ann, "notice")?.message}"`);
  same([ann, ben], shocked, "2. the board is as it was");

  ann.send({ t: "undoTo", id: point.id });
  await until("the request", () => ben.undo);
  ann.send({ t: "undoWithdraw" });
  await until("the request to close", () => !ann.undo && !ben.undo);
  check(!ann.undo && !ben.undo, "3. Ann withdraws");
  ben.send({ t: "undoAnswer", id: point.id, accept: true });
  ann.send({ t: "undoTo", id: 999999 });
  await sleep(700);
  check(!ann.undo && !ben.undo, "3. a late accept and a point that doesn't exist do nothing");
  same([ann, ben], shocked, "3. the board is as it was");

  from = marks(ann, ben);
  ann.send({ t: "undoTo", id: point.id });
  await until("the request", () => ben.undo);
  ben.send({ t: "undoAnswer", id: point.id, accept: true });
  await rewound([ann, ben], from, "4. Ben accepts");
  same([ann, ben], before, "4. both boards and the log are exactly what they were before the Shock");
  same([watcher], watched, "4. and so are a spectator's");
  check((await history(ann))[0]?.id === point.id, "4. the history ends at that point");
  const own = ann.msgs.length;
  check(await shockHerself(ann, [ben]), "4. Ann plays the Shock again, and it resolves");
  check(!ann.msgs.slice(own).some((m) => m.t === "prompt" && /Stack: 1 to Resolve/.test(m.message)), "4. she isn't asked with her own spell on top, as before");

  from = marks(ann, ben);
  ann.send({ t: "selectCard", cardId: ann.held("Shock").id, shift: false, button: 1 });
  await until("Ann to be asked for a target", () => ann.selPlayers.includes(ann.id("Ben")));
  ben.send({ t: "undoTo", id: point.id });
  await until("Ann to be asked to undo", () => ann.undo?.waiting.includes(ann.id("Ann")));
  ann.send({ t: "undoAnswer", id: point.id, accept: true });
  await until("the approval", () => ben.undo?.approved);
  check(ben.undo?.approved && ben.undo.waitingOn === ann.id("Ann"), `5. approved, it waits for Ann's choice (${JSON.stringify(ben.undo)})`);
  await sleep(500);
  check(!told(ben, from[1], "Rewound"), "5. and doesn't happen before she's done");
  ann.send({ t: "cancel" });
  await rewound([ann, ben], from, "5. Ann backs out of the spell");
  same([ann, ben], before, "5. both boards are what they were before the Shock");

  check(await shockHerself(ann, [ben]), "6. Ann Shocks herself once more");
  from = marks(ann);
  ann.send({ t: "undoTo", id: point.id });
  await until("the request", () => ann.undo?.waiting.length === 1);
  ben.ws.close();
  await rewound([ann], from, "6. Ben leaves the table");
  same([ann], before, "6. Ann's board is what it was");
  await t.close();
}
{
  const t = await table("autopass.txt", [{ kind: "human", name: "Ann" }, { kind: "ai", name: "Bot" }]);
  const [ann] = t.clients;
  await sleep(300);
  const before = boards(ann);
  const now = (await history(ann))[0];
  check(await shockHerself(ann, []) || ann.life("Ann") < 20, "7. Ann Shocks herself against a bot");
  const from = marks(ann);
  ann.send({ t: "undoTo", id: now.id });
  await rewound([ann], from, "7. nobody to ask");
  check(!ann.msgs.slice(from[0]).some((m) => m.request?.waiting.length), "7. the bot was never waited for");
  same([ann], before, "7. the board is what it was");
  await t.close();
}
{
  const t = await table("pass-ahead-3.txt", [{ kind: "human", name: "Ann" }, { kind: "ai", name: "Cal" }, { kind: "human", name: "Ben" }]);
  const [ann, ben] = t.clients;
  await sleep(300);
  const before = boards(ann, ben);
  const now = (await history(ann))[0];
  check(await shockHerself(ann, [ben]), "8. Ann Shocks herself with a bot between her and Ben");
  const from = marks(ann, ben);
  ann.send({ t: "undoTo", id: now.id });
  await until("the request", () => ben.undo);
  check(ben.undo?.waiting.join() === `${ann.id("Ben")}`, "8. only Ben is asked");
  ben.send({ t: "undoAnswer", id: now.id, accept: true });
  await rewound([ann, ben], from, "8. Ben accepts");
  same([ann, ben], before, "8. both boards are what they were");
  await t.close();
}
await finish();
