// How fast a big stack goes by when Ann isn't asked (tools/states/big-stack.txt): Storm Herd makes a Pegasus for each of
// her life, and Soul Warden triggers for each of them. A human and an idle AI.
// usage: node tools/resolveall.mjs [--port 7777] [--control-port 7790] [--verbose]
// 1. 20 triggers, with an instant in hand: she is asked, and says "resolve all".
// 2. 40 triggers with nothing left to do: the engine passes for her.
// Both ways every item must be seen on top, the first few as long as any other pass (0.4 s).
import { cast, check, finish, sleep, table, until } from "./seats.mjs";

const t = await table("big-stack.txt", [{ kind: "human", name: "Ann" }, { kind: "ai", name: "Bot" }]);
const [ann] = t.clients;
const states = ann.msgs;
let seen = 0; // messages already looked at
/** Waits for a stack of n to resolve, then says when each size was first seen, in ms from `start` (or from the full stack). */
async function drained(n, start) {
  const at = new Map();
  await until(`${n} items to resolve`, () => {
    for (; seen < states.length; seen++) {
      const m = states[seen];
      if (m.t !== "state" || !m.stack) continue;
      if ((m.stack.length === n || at.size) && !at.has(m.stack.length)) at.set(m.stack.length, stamps[seen]);
    }
    return at.has(n) && at.has(0);
  }, n * 1500 + 15000);
  const from = start ?? at.get(n);
  return new Map([...at].map(([size, ms]) => [size, ms - from]));
}
// when each message came
const stamps = [];
const push = states.push.bind(states);
states.push = (m) => { stamps[states.length] = performance.now(); return push(m); };

/** `slow`: which of the steps between items keep the usual pause. */
function report(what, n, at, slow) {
  const total = at.get(0);
  const sizes = Array.from({ length: n + 1 }, (_, i) => n - i);
  const steps = sizes.slice(1).map((s) => Math.round(at.get(s) - at.get(s + 1)));
  console.log(`     ${what}: ${n} items in ${(total / 1000).toFixed(1)} s; each: ${steps.join(" ")} ms`);
  check(sizes.every((s) => at.has(s)), `${what}: every item was seen on top`);
  check(steps.slice(...slow).every((ms) => ms >= 350), `${what}: the first few at the usual pace (${steps.slice(...slow).join(", ")} ms)`);
  check(total < n * 250, `${what}: the rest faster (${Math.round(total)} ms, the pauses alone used to be ${n * 400})`);
}

await cast(ann, "Storm Herd");
await until("Ann to be asked with 20 triggers", () => ann.asked() && ann.stack().length === 20);
seen = states.findLastIndex((m) => m.t === "state" && m.stack?.length === 20);
const start = performance.now();
ann.send({ t: "yield", kind: "stack" });
report("resolve all", 20, await drained(20, start), [1, 4]); // the yield answers the open prompt, so the first has no pause

await until("Ann's priority", () => ann.asked() && !ann.stack().length);
await cast(ann, "Holy Day");
await until("Ann's priority", () => ann.asked() && !ann.stack().length);
await sleep(300);
seen = states.length;
await cast(ann, "Storm Herd");
report("nothing to do", 40, await drained(40), [0, 2]); // Storm Herd itself was the first of the row

await t.close();
await finish();
