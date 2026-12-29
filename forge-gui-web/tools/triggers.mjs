// "Always yes" to an optional trigger (tools/states/triggers.txt): Ann has Quest for Renewal ("Whenever a creature you
// control becomes tapped, you may put a quest counter …") and attacks Ben with everything, three turns running.
// usage: node tools/triggers.mjs [--port 7777] [--control-port 7790] [--verbose]
// 1. The first attack asks, she says "always yes": it asks once, and every trigger puts its counter. Their order isn't
//    asked: they are all the same.
// 2. She reconnects: what is remembered is sent again, and the next attack asks nothing at all.
// 3. "Ask again": the attack after that asks once for each creature.
// A spectator is sent none of it, nor is Ben.
import { check, connect, finish, sleep, table, until } from "./seats.mjs";

const t = await table("triggers.txt", [{ kind: "human", name: "Ann" }, { kind: "human", name: "Ben" }]);
const [ann, ben] = t.clients;
const watcher = connect("a spectator", t.watchTicket);
const latest = (c, type) => c.msgs.filter((m) => m.t === type).at(-1);
const quest = () => [...ann.wire.cardsById.values()].find((c) => c.name === "Quest for Renewal");
const counters = () => Object.values(quest().counters)[0] ?? 0;
const tapped = () => [...ann.wire.cardsById.values()].filter((c) => c.zone === "battlefield" && c.types.includes("Creature") && c.controllerId === ann.id("Ann") && c.tapped && !c.keywords.includes("vigilance")).length;

/** Plays on to Ann's next attack with everything, answering its triggers with `say`, until that combat is over. */
async function attack(say) {
  const got = { asked: 0, priority: 0, creatures: 0 };
  const from = ann.msgs.length;
  const before = counters();
  let turn = null; // the attack's
  await until("the attack and its triggers", () => {
    const g = ann.game();
    if (turn !== null && (g.turn !== turn || !g.phase.startsWith("COMBAT_"))) return true;
    if (turn !== null) got.creatures = Math.max(got.creatures, tapped());
    for (const c of [ann, ben]) {
      if (/discard/i.test(c.prompt) && c.selCards.length && !c.buttons?.ok.enabled) c.send({ t: "selectCard", cardId: c.selCards[0], shift: false, button: 1 });
    }
    if (ben.buttons?.ok.enabled) ben.send({ t: "ok" });
    const b = ann.buttons;
    if (b?.cancel.label === "Alpha Strike") { turn = g.turn; ann.send({ t: "cancel" }); }
    else if (b?.trigger) { got.asked++; ann.buttons = null; say(b); }
    else if (b?.ok.enabled) {
      if (turn !== null && ann.stack().length) got.priority++;
      ann.send({ t: "ok" });
    }
    return false;
  }, 60000);
  return { ...got, put: counters() - before, dialogs: ann.msgs.slice(from).filter((m) => m.t === "ask").length };
}

const always = (b) => ann.send({ t: "trigger", id: b.trigger, answer: "yes" });
const first = await attack(always);
check(first.creatures === 7 && first.put === 7, `the first attack taps 7 creatures (Serra Angel has vigilance) and puts 7 counters (${first.creatures}, ${first.put})`);
check(first.asked === 1 && first.dialogs === 0, `with "always yes" it asked about the trigger once (${first.asked}; priority with triggers on the stack ${first.priority} times, other dialogs, such as their order, ${first.dialogs})`);
const told = latest(ann, "triggers")?.always;
check(told?.length === 1 && told[0].yes && told[0].card === "Quest for Renewal" && told[0].cardIds.join() === `${quest().id}`, `and she is told what is remembered (${JSON.stringify(told)?.slice(0, 160)})`);

ann.ws.close();
await sleep(500);
const from = ann.msgs.length;
ann.open();
await until("Ann's seat again", () => ann.msgs.slice(from).some((m) => m.t === "undo"));
check(JSON.stringify(ann.msgs.slice(from).find((m) => m.t === "triggers")?.always) === JSON.stringify(told), "a new socket is told the same");
const second = await attack(always);
check(second.asked === 0 && second.dialogs === 0 && second.priority === 0 && second.put === second.creatures && second.creatures === 7, `the next attack asks nothing at all and puts its counters (asked ${second.asked}, ${second.put} of ${second.creatures}; other dialogs ${second.dialogs})`);

ann.send({ t: "trigger", id: told[0].id, answer: "ask" });
await until("the list to empty", () => latest(ann, "triggers").always.length === 0);
const third = await attack(() => ann.send({ t: "ok" }));
check(third.asked === 7 && third.put === 7, `after "ask again" it asks for each (asked ${third.asked}, ${third.put} counters)`);

for (const c of [ben, watcher]) check(!c.msgs.some((m) => m.t === "triggers" || m.trigger), `${c.name} is sent nothing of it`);
check(!watcher.msgs.some((m) => m.t === "buttons"), "a spectator has no buttons at all");
watcher.ws.close();
await t.close();
await finish();
