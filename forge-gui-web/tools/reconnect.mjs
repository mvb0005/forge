// A player's socket drops and comes back while the table is fine (tools/states/pass-ahead.txt, search.txt and
// combat-ai-attacks.txt): with priority, choosing a target, answering a question, on the respond timer and while the AI
// acts, the seat gets back what it was looking at, and nothing was decided for it. Then two sockets for one seat at once.
// usage: node tools/reconnect.mjs [--port 7777] [--control-port 7790] [--verbose]
import { answer, cast, check, connect, finish, sleep, table, until } from "./seats.mjs";

const latest = (c, type, from = 0) => c.msgs.slice(from).filter((m) => m.t === type).at(-1);
const PENDING = ["prompt", "buttons", "selectables", "playable", "ask", "threat", "autopass", "triggers"];
// Nothing selectable is an empty message while it changes, and no message at all on a new socket.
const none = (m) => !m || (m.cardIds && !m.cardIds.length && !m.playerIds?.length) || (m.t === "threat" && m.stackId == null) || (m.t === "autopass" && !m.yield && !m.hold && !m.stopped) || (m.t === "triggers" && !m.always.length);
const pending = (c, from = 0) => Object.fromEntries(PENDING.map((t) => [t, latest(c, t, from)]).map(([t, m]) => [t, none(m) ? null : m]));
const closed = (c) => (c.ws.readyState === 3 ? Promise.resolve() : new Promise((r) => c.ws.addEventListener("close", r)));

async function away(c, ms) {
  c.ws.close();
  await closed(c);
  await sleep(ms);
}
/** Takes the seat again. The index of the first message on the new socket. */
async function back(c, what) {
  const from = c.msgs.length;
  c.open();
  await until(`${c.name}'s seat again ${what}`, () => latest(c, "undo", from)); // the last thing a new socket is sent
  await sleep(150);
  check(latest(c, "state", from)?.full === true, `${what}: the whole table is sent again`);
  return from;
}
/** A blip: what the seat was asked is the same before and after. */
async function blip(c, what, ms = 300) {
  await sleep(400); // whatever was on its way
  const before = pending(c);
  await away(c, ms);
  const from = await back(c, what);
  const after = pending(c, from);
  const lost = PENDING.filter((t) => JSON.stringify(before[t]) !== JSON.stringify(after[t]));
  check(lost.length === 0, `${what}: the same question is open after the drop${lost.length ? ` (${lost.map((t) => `${t}: ${JSON.stringify(before[t])} -> ${JSON.stringify(after[t])}`).join("; ").slice(0, 400)})` : ""}`);
  return from;
}

{
  const t = await table("pass-ahead.txt", [{ kind: "human", name: "Ann" }, { kind: "human", name: "Ben" }]);
  const [ann, ben] = t.clients;
  await blip(ann, "holding priority");
  await blip(ben, "waiting for someone");

  ann.send({ t: "selectCard", cardId: ann.held("Shock").id, shift: false, button: 1 });
  await until("Ann's targets", () => ann.selPlayers.includes(ann.id("Ben")));
  await blip(ann, "choosing a target");
  // At herself: aimed at Ben it would be a threat to him, and those are never timed.
  ann.send({ t: "selectPlayer", playerId: ann.id("Ann"), shift: false, button: 1 });
  await until("the Shock to be paid for or cast", () => {
    if (/Pay Mana Cost/.test(ann.prompt) && ann.buttons?.ok.enabled) ann.send({ t: "ok" });
    return ann.stack().length === 1;
  });
  check(true, "the target chosen after the drop is the Shock's");

  // Ben may respond, against the clock.
  await until("Ben's priority, timed", () => ben.asked() && latest(ben, "timer")?.seconds > 0);
  await sleep(1000);
  await away(ben, 11000);
  check(ann.stack().length === 1 && ann.life("Ann") === 20, `away for 11 s with a 10 s timer: Ben's priority wasn't passed for him (stack ${ann.stack().length}, life ${ann.life("Ann")})`);
  let from = await back(ben, "on the respond timer");
  check(ben.asked(), `he is still asked: "${ben.prompt.split("\n")[0]}"`);
  check(latest(ben, "timer", from)?.seconds === 10, `and told of a whole new timer (${JSON.stringify(latest(ben, "timer", from))})`);
  ben.send({ t: "moreTime" });
  await until("the timer to stop", () => latest(ben, "timer", from)?.seconds === null);
  from = await blip(ben, "after “In response”");
  await sleep(500);
  check(!latest(ben, "timer", from)?.seconds, "a timer he stopped stays stopped");
  await sleep(10500);
  check(ann.stack().length === 1, "and nothing passes for him");
  ben.send({ t: "ok" });
  await until("the Shock to resolve", () => ann.life("Ann") === 18);

  // The seat's old socket is still open to the server when the new one comes (a laptop that slept, or a second tab).
  const old = ann.ws;
  let code = null;
  old.addEventListener("close", (e) => (code = e.code));
  await back(ann, "from a second window");
  await until("the old window to close", () => code !== null);
  check(code === 4001, `the window before it is closed with 4001 (${code})`);

  // Two at once, over and over: whichever the server keeps open must be the one that hears the game.
  let deaf = 0, both = 0;
  for (let i = 0; i < 25; i++) {
    const two = [connect("Ann", ann.ticket), connect("Ann", ann.ticket)];
    await Promise.all(two.map((c) => new Promise((r) => { c.ws.addEventListener("open", r); c.ws.addEventListener("close", r); })));
    await sleep(150);
    const open = two.filter((c) => c.ws.readyState === 1);
    if (open.length !== 1) both++;
    for (const c of open) {
      const n = c.msgs.length;
      c.send({ t: "undoPoints" }); // answered to the seat, wherever the session thinks it is
      await sleep(120);
      if (!c.msgs.slice(n).some((m) => m.t === "undoPoints")) deaf++;
      c.ws.close();
      await closed(c);
    }
  }
  check(both === 0, `two sockets at once leave exactly one open (${both} of 25 didn't)`);
  check(deaf === 0, `and the one left open hears the game (${deaf} of 25 deaf)`);
  await back(ann, "after the races");
  await t.close();
}

{
  const t = await table("search.txt", [{ kind: "human", name: "Ann" }, { kind: "ai", name: "Bot" }]);
  const [ann] = t.clients;
  ann.onAsk = () => {};
  await cast(ann, "Impulse");
  ann.send({ t: "ok" });
  await until("the question", () => latest(ann, "ask"));
  await blip(ann, "answering a question");
  ann.onAsk = answer;
  const ask = latest(ann, "ask"), n = ann.msgs.length;
  answer(ask, ann);
  await until("the answer to count", () => ann.msgs.slice(n).some((m) => m.t === "state"));
  check(!ann.msgs.slice(n).some((m) => m.t === "ask" && m.id === ask.id), "an answer after the drop counts");
  await t.close();
}

{
  const t = await table("combat-ai-attacks.txt", [{ kind: "human", name: "Ann" }, { kind: "ai", name: "Bot" }]);
  const [ann] = t.clients;
  // Ann's turn and the bot's go by with the socket dropped every few moments, whatever is happening.
  let drops = 0;
  const turn = ann.game()?.turn ?? 0;
  for (const end = Date.now() + 60000; Date.now() < end && (ann.game()?.turn ?? 0) < turn + 2 && !latest(ann, "gameOver");) {
    if (ann.buttons?.ok.enabled) ann.send({ t: "ok" });
    else if (/discard/.test(ann.prompt) && ann.selCards.length) ann.send({ t: "selectCard", cardId: ann.selCards[0], shift: false, button: 1 });
    await sleep(drops % 3 * 40);
    await away(ann, 0);
    const from = ann.msgs.length;
    ann.open();
    await until("the table while the AI plays", () => latest(ann, "state", from) || latest(ann, "ended", from));
    await sleep(60);
    drops++;
  }
  check((ann.game()?.turn ?? 0) >= turn + 2, `the game goes on through ${drops} drops at any moment (turn ${turn} to ${ann.game()?.turn})`);
  await t.close();
}
await finish();
