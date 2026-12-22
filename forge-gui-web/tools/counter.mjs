// A counterspell aimed at your spell (tools/states/counter.txt): Ann casts a Shock and passes until the stack
// resolves; Ben counters it. Ann's yield stops, she is told what threatens her and has no respond timer.
// usage: node tools/counter.mjs [--port 7777] [--control-port 7790] [--verbose]
// Needs the server of fix/server-small; with an older protocol.ts beside it, it says SKIP.
import { exit } from "./finish.mjs";
import { loadProtocol } from "./protocol.mjs";
import { answer, cast, check, finish, sleep, table, until } from "./seats.mjs";

if (!loadProtocol().scrySendsRest) {
  console.log("SKIP counterspells: this server doesn't stop you for one yet (protocol.ts has no targetStackIds)");
  await exit(0);
}
const t = await table("counter.txt", [{ kind: "human", name: "Ann" }, { kind: "human", name: "Ben" }]);
const [ann, ben] = t.clients;
// Ben picks what to counter: the only thing there
ben.onAsk = (m, c) => (m.kind === "choose" ? c.send({ t: "answer", id: m.id, value: [m.items[0].i] }) : answer(m, c));
await cast(ann, "Shock", "Ben");
await until("Ben's priority", () => ben.asked() && ben.stack().length === 1);
const shock = ann.stack()[0].id;
ann.send({ t: "yield", kind: "stack" });
const latest = (c, type) => c.msgs.filter((m) => m.t === type).at(-1);
await until("Ann's yield", () => latest(ann, "autopass")?.yield?.kind === "stack");
const from = ann.msgs.length;
await cast(ben, "Counterspell");
await until("Ann to be asked", () => ann.asked() && ann.stack().length === 2);
await sleep(500);
const auto = latest(ann, "autopass"), threat = latest(ann, "threat"), counter = ann.stack()[0];
check(counter?.targetStackIds?.join() === `${shock}` && ben.stack()[0]?.targetStackIds?.join() === `${shock}`, `both see the Counterspell point at the Shock (${counter?.targetStackIds})`);
check(auto?.yield === null && auto.stopped === "Ben cast Counterspell targeting your Shock" && auto.stackId === counter?.id, `Ann's yield stopped: "${auto?.stopped}"`);
check(threat?.targeting === "your Shock" && threat.stackId === counter?.id, `the threat is to "${threat?.targeting}"`);
check(!ann.msgs.slice(from).some((m) => m.t === "timer" && m.seconds), "she has no respond timer under it");
ann.send({ t: "ok" });
await until("the Shock to be countered", () => ann.stack().length === 0);
check(ann.life("Ben") === 20, `the Shock never resolves (Ben at ${ann.life("Ben")})`);
await t.close();
await finish();
