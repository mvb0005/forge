// Hidden information, with two people and a spectator on tools/states/hidden.txt, where every card in a hand or a
// library has a name of its own: no frame may hold a name its seat can't know, in any field (a card's name, text or
// image, a log line, a label, a notice). protocol.mjs checks the ids and the hidden cards' fields as well.
// usage: node tools/hidden.mjs [--port 7777] [--control-port 7790] [--verbose]
// 1. The opening. 2. Ann casts Opt: she sees the card she scries, then draws it. 3. Ann casts Duress: Ben's hand is
// shown. 4. Ann casts Chaos Warp: its target goes into Ben's library while the spell still names it. Where protocol.ts has no arrange.rest yet, bug B10 (scry sends the whole library's ids in order) is KNOWN here.
import { loadProtocol } from "./protocol.mjs";
import { answer, cast, check, connect, finish, sleep, table, until } from "./seats.mjs";

const ANN = { hand: ["Opt", "Duress", "Serra Angel", "Wind Drake", "Chaos Warp"], library: ["Giant Spider", "Hill Giant", "Giant Growth", "Grizzly Bears", "Llanowar Elves"] };
const BEN = { hand: ["Shock", "Lightning Bolt", "Raging Goblin"], library: ["Craw Wurm", "Air Elemental", "Scathe Zombies", "Healing Salve", "Counterspell"] };
const all = [...ANN.hand, ...ANN.library, ...BEN.hand, ...BEN.library];
const secrets = {
  Ann: new Set([...ANN.library, ...BEN.hand, ...BEN.library]),
  Ben: new Set([...BEN.library, ...ANN.hand, ...ANN.library]),
  Spectator: new Set(all),
};
const everyone = Object.values(secrets);
const publish = (...names) => everyone.forEach((s) => names.forEach((n) => s.delete(n)));

const told = [];
let step = "the opening";
function look(raw, c) {
  const text = raw.replace(/(%[0-9A-Fa-f]{2})+/g, (x) => { try { return decodeURIComponent(x); } catch { return x; } });
  for (const name of secrets[c.name]) {
    const at = text.indexOf(name);
    if (at < 0) continue;
    told.push(`${c.name} is told of ${name} during ${step}: ${text.slice(Math.max(0, at - 80), at + 60)}`);
    secrets[c.name].delete(name); // once is enough
  }
}
function quiet(what) {
  told.forEach((t) => console.log(`     ${t}`));
  check(told.length === 0, `${what}: nobody was sent a name they can't know (${told.length} were)`);
  told.length = 0;
}

const t = await table("hidden.txt", [{ kind: "human", name: "Ann" }, { kind: "human", name: "Ben" }], look);
const [ann, ben] = t.clients;
const watcher = connect("Spectator", t.watchTicket, look);
t.clients.push(watcher);
await until("the spectator's board", () => watcher.game());
await sleep(500);
const names = (c, zone, who) => [...c.wire.cardsById.values()].filter((x) => x.zone === zone && x.ownerId === c.id(who)).map((x) => x.name).sort();
check(names(ann, "hand", "Ann").join() === [...ANN.hand].sort().join(), "1. Ann sees her own hand");
check(names(ann, "hand", "Ben").join() === ",,", "1. and three blank cards in Ben's");
check(names(watcher, "hand", "Ann").join() === ",,,,", "1. the spectator sees blank hands");
check([ann, ben, watcher].every((c) => names(c, "library", "Ann").length + names(c, "library", "Ben").length === 0), "1. nobody is sent a card of a library");
quiet("1. the opening");

step = "Opt";
publish("Opt");
secrets.Ann.delete("Giant Spider"); // the top card: she scries it, keeps it and draws it
let scry = null;
ann.onAsk = (m) => {
  scry ??= m;
  answer(m, ann);
};
await cast(ann, "Opt");
await until("Ben's priority", () => ben.asked() && ben.stack().length === 1);
ben.send({ t: "ok" });
await until("Ann to draw", () => ann.held("Giant Spider"));
check(scry?.kind === "arrange" && scry.manipulableIds.length === 1, `2. Ann scries one card (${scry?.kind}, ${scry?.manipulableIds?.length} to move, ${scry?.cardIds?.length} listed)`);
if (loadProtocol().scrySendsRest) check(scry?.cardIds.length === 1 && scry.rest === 4, `2. and is told of the rest only that there are 4 (${scry?.rest})`);
check(!!ann.held("Giant Spider"), "2. and draws it");
await until("Ann's priority", () => ann.asked() && ann.stack().length === 0);
quiet("2. Opt");

step = "Duress";
publish("Duress", ...BEN.hand); // Duress reveals the hand
await cast(ann, "Duress", "Ben");
await until("Ben's priority", () => ben.asked() && ben.stack().length === 1);
ben.send({ t: "ok" });
const shownTo = () => ann.msgs.filter((m) => m.t === "reveal" || (m.t === "ask" && m.kind === "choose")).length;
const discarded = () => names(ann, "graveyard", "Ben").length === 1;
await until("Duress to resolve", () => {
  if (ann.buttons?.ok.enabled && !ann.asked()) ann.send({ t: "ok" });
  else if (ann.stack().length && ann.selCards.length) ann.send({ t: "selectCard", cardId: ann.selCards.shift(), shift: false, button: 1 });
  return discarded() && ann.stack().length === 0;
});
check(shownTo() > 0, "3. Ann is shown Ben's hand");
check(discarded(), `3. and Ben discards ${names(ann, "graveyard", "Ben")}`);
for (const c of [ann, ben]) c.send({ t: "undoPoints" }); // the log, as the undo dialog tells it
await until("the history", () => [ann, ben].every((c) => c.msgs.some((m) => m.t === "undoPoints")));
quiet("3. Duress and the history");

step = "Chaos Warp";
publish("Chaos Warp", ...BEN.library); // it reveals the top card of Ben's shuffled library, whichever that is
const wall = [...ann.wire.cardsById.values()].find((c) => c.name === "Wall of Stone").id;
const wallIs = () => ann.wire.cardsById.get(wall);
await until("Ann's priority again", () => ann.asked() && ann.stack().length === 0);
ann.send({ t: "selectCard", cardId: ann.held("Chaos Warp").id, shift: false, button: 1 });
let aimed = false;
await until("Chaos Warp on the stack", () => {
  if (!aimed && ann.selCards.includes(wall)) { aimed = true; ann.send({ t: "selectCard", cardId: wall, shift: false, button: 1 }); }
  if (/Pay Mana Cost/.test(ann.prompt) && ann.buttons?.ok.enabled) ann.send({ t: "ok" });
  return ann.stack().length === 1;
});
await until("Ben's priority", () => ben.asked() && ben.stack().length === 1);
ben.send({ t: "ok" });
await until("Chaos Warp to resolve", () => ann.stack().length === 0 && names(ann, "graveyard", "Ann").includes("Chaos Warp"));
check(!wallIs() || wallIs().zone === "battlefield", `4. the target's id is gone with the spell, or it came back as the top card (${wallIs()?.zone ?? "gone"})`);
quiet("4. Chaos Warp");
check(ben.msgs.every((m) => m.t !== "ask" || m.kind !== "arrange"), "Ben was never asked about Ann's library");

await t.close();
await finish();
