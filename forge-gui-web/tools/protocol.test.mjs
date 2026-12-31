// The checks in protocol.mjs, without a server: the list of messages can't drift, every type is checked, and a bad
// message or a hidden card given away is caught. usage: node --test tools/protocol.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Wire, loadProtocol } from "./protocol.mjs";

const ts = readFileSync(new URL("../ui/src/protocol.ts", import.meta.url), "utf8");
const md = readFileSync(new URL("../PROTOCOL.md", import.meta.url), "utf8");

const newer = loadProtocol().scrySendsRest; // the protocol of fix/server-small

const card = (id, over = {}) => ({
  id, zone: "battlefield", ownerId: 0, controllerId: 0, hidden: false, name: `Card ${id}`, img: "img/card/x", backImg: null, manaCost: "{R}", colors: "R",
  typeLine: "Creature — Bear", types: ["Creature"], text: "Trample", power: 2, toughness: 2, loyalty: null, defense: null, damage: 0, counters: {},
  keywords: [], tapped: false, sick: false, phasedOut: false, faceDown: false, token: false, attachedToId: null, attachedToPlayerId: null,
  attachmentIds: [], exiledWithId: null, heldExileIds: [], commander: false, sprocket: null, ...over,
});
const hidden = (id, over) => card(id, { hidden: true, name: "", img: null, manaCost: "", colors: "", typeLine: "", types: [], text: "", power: null, toughness: null, ...over });
const player = (id, zones, over = {}) => ({
  id, name: id ? "Ben" : "Ann", isAI: false, life: 20, poison: 0, counters: {}, mana: { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 }, handCount: zones.hand?.length ?? 0,
  libraryCount: 9, zones: { hand: [], battlefield: [], graveyard: [], exile: [], command: [], ...zones }, avatarImg: null, hasLost: false, ...over,
});
const hello = { t: "hello", version: 2, caps: [], inMatch: true, seat: 0, who: "Ann" };
// Ann: card 1 in play, card 2 in hand; Ben: card 3 in play, card 4 (hidden) in hand; item 7 on the stack
const board = {
  t: "state", seq: 1, full: true, logReset: true, logAppend: [], combat: null,
  game: { turn: 1, phase: "MAIN1", activePlayerId: 0, priorityPlayerId: 0, localPlayerIds: [0], gameOver: false, winner: null },
  players: [player(0, { battlefield: [1], hand: [2] }), player(1, { battlefield: [3], hand: [4] })],
  cards: [card(1), card(2, { zone: "hand" }), card(3, { ownerId: 1, controllerId: 1 }), hidden(4, { zone: "hand", ownerId: 1, controllerId: 1 })],
  stack: [{ id: 7, sourceCardId: 3, activatorId: 1, text: "Shock", isAbility: false, isTrigger: false, targets: [{ kind: "card", id: 1 }] }],
};
const label = { label: "OK", enabled: true };
const point = { id: 5, turn: 1, phase: "MAIN1", active: 0, priority: 0, after: [] };

/** A seat that has the board above, quietly. */
function seated() {
  const w = new Wire("test");
  for (const m of [hello, board]) w.receive(JSON.stringify(m));
  assert.equal(w.problems + w.leaks, 0, "the test's own board is clean");
  return w;
}
function sent(...messages) {
  const w = seated();
  const log = console.log;
  console.log = () => {};
  try {
    for (const m of messages) w.receive(typeof m === "string" ? m : JSON.stringify(m));
  } finally {
    console.log = log;
  }
  return w;
}

// type -> [a good message, bad ones]
const always = { id: 1, card: "Bear", text: "Whenever Bear attacks, you may draw a card.", yes: true, cardIds: [1] };
const SAMPLES = {
  hello: [hello, { ...hello, version: 3 }, { ...hello, caps: undefined }],
  ended: [{ t: "ended", summary: "Ann won" }, { t: "ended", summary: 3 }],
  state: [{ t: "state", seq: 2, full: false, removedCards: [4], players: [player(1, { battlefield: [3] })] }, { t: "state", seq: 3, full: false }, { t: "state", seq: 2, full: false, removedCards: [99] },
    { t: "state", seq: 2, full: false, cards: [{ id: 1 }] }, { t: "state", seq: 2, full: false, players: [player(0, { battlefield: [99] })] }, { t: "state", seq: 2, full: false, extra: 1 }],
  prompt: [{ t: "prompt", playerId: 0, message: "Priority", cardId: 1 }, { t: "prompt", playerId: 0, message: "Priority" }, { t: "prompt", playerId: 9, message: "", cardId: null }, { t: "prompt", playerId: 0, message: "", cardId: 99 }],
  buttons: [{ t: "buttons", playerId: 0, ok: label, cancel: label, focusOk: true }, { t: "buttons", playerId: 0, ok: label, cancel: { label: "x" }, focusOk: true }, { t: "buttons", playerId: 0, ok: label, cancel: label, focusOk: true, trigger: 0 },
    { t: "buttons", playerId: 0, ok: { label: "OK", enabled: true }, cancel: label, focusOk: true, next: "LUNCH" }, { t: "buttons", playerId: 0, ok: { label: "Yes", enabled: true }, cancel: label, focusOk: true, next: "MAIN2" }],
  selectables: [{ t: "selectables", cardIds: [1], playerIds: [0], min: 1, max: 1 }, { t: "selectables", cardIds: [1], min: 1, max: 1 }, { t: "selectables", cardIds: [99], playerIds: [], min: 1, max: 1 }],
  highlight: [{ t: "highlight", entities: [{ kind: "card", id: 1 }], on: true }, { t: "highlight", entities: [{ kind: "player", id: 9 }], on: true }, { t: "highlight", entities: [{ kind: "zone", id: 1 }], on: true }],
  playable: [{ t: "playable", cardIds: [2] }, { t: "playable", cardIds: [99] }],
  notice: [{ t: "notice", level: "info", title: "", message: "Hi", stackId: 7 }, { t: "notice", level: "loud", title: "", message: "Hi" }],
  milestone: [{ t: "milestone", seat: 0, cardId: 1, card: "Bear", stat: "kills", value: 10 }, { t: "milestone", seat: 0, cardId: 1, card: "Bear", stat: "kills", value: 11 }, { t: "milestone", seat: 0, cardId: 1, card: "Bear", stat: "wit", value: 10 }],
  reveal: [{ t: "reveal", title: "", cardIds: [1] }, { t: "reveal", title: "", cardIds: [99] }],
  ask: [{ t: "ask", id: 1, kind: "option", title: "", message: "", options: ["a"], defaultIndex: 0 }, { t: "ask", id: 1, kind: "option", title: "", message: "", options: ["a"], defaultIndex: 1 }, { t: "ask", id: 1, kind: "guess" }],
  gameOver: [{ t: "gameOver", winner: null, summary: "A draw" }, { t: "gameOver", summary: "A draw" }],
  timer: [{ t: "timer", seconds: 10 }, { t: "timer" }, { t: "timer", seconds: 0 }, { t: "timer", seconds: "10" }],
  threat: [{ t: "threat", stackId: 7, cardIds: [1], targeting: null }, { t: "threat", cardIds: [1] }, { t: "threat", stackId: 7, cardIds: [3], targeting: null }, { t: "threat", stackId: 7, cardIds: [], targeting: null }],
  ahead: [{ t: "ahead", round: 1, open: true, passed: false }, { t: "ahead", round: 1, open: true }, { t: "ahead", round: 1.5, open: true, passed: false }],
  undoPoints: [{ t: "undoPoints", points: [point, { ...point, id: 4 }] }, { t: "undoPoints", points: [point, point] }, { t: "undoPoints", points: [{ ...point, priority: 9 }] }],
  undo: [{ t: "undo", request: { id: 5, by: 0, waiting: [1], approved: false } }, { t: "undo", request: { id: 5, by: 0, waiting: [0], approved: false } }, { t: "undo", request: { id: 5, by: 0, waiting: [1], approved: true } }],
  autopass: [{ t: "autopass", yield: { kind: "endStep", label: "Passing", playerId: 1 }, hold: false }, { t: "autopass", yield: { kind: "endStep", label: "Passing" }, hold: false }, { t: "autopass", yield: null }, { t: "autopass", yield: { kind: "forever", label: "x" }, hold: false }, { t: "autopass", yield: null, hold: false, stackId: 7 }],
  triggers: [{ t: "triggers", always: [always] }, { t: "triggers", always: [always, always] }, { t: "triggers", always: [{ ...always, cardIds: [99] }] }, { t: "triggers", always: [{ ...always, yes: "yes" }] }],
  assist: [{ t: "assist", kind: "mana", mana: null }, { t: "assist", kind: "mana", mana: { players: [{ id: 9, total: 0, open: {} }] } }, { t: "assist", kind: "luck", luck: null }],
  error: [null, { t: "error", message: "boom" }],
};

test("every message type has a sample, and no other", () => {
  assert.deepEqual(Object.keys(SAMPLES).sort(), [...loadProtocol().messages.keys()].sort());
});
for (const [t, [good, ...bad]] of Object.entries(SAMPLES)) {
  test(`${t}: a good one passes, ${bad.length} bad ones don't`, () => {
    if (good) assert.equal(sent(good).problems, 0);
    for (const m of bad) assert.ok(sent(m).problems > 0, JSON.stringify(m).slice(0, 200));
  });
}
test("an unknown type and a broken frame are problems", () => {
  assert.equal(sent({ t: "surprise" }).unknown, 1);
  assert.ok(sent({ t: "surprise" }).problems > 0);
  assert.ok(sent("{").problems > 0);
});
test("a message pointing at a stack item that never comes is a problem; one that comes next isn't", () => {
  const threat = { t: "threat", stackId: 8, cardIds: [1], targeting: null };
  const state = (id) => ({ t: "state", seq: 2, full: false, stack: [{ ...board.stack[0], id }] });
  assert.equal(sent(threat, state(8)).problems, 0);
  assert.equal(sent(threat, state(9)).problems, 1);
});

test("a stack item's card may come a state late (known bug STACK), not three", () => {
  const stack = [{ ...board.stack[0], sourceCardId: 6 }];
  const next = { t: "state", seq: 3, full: false };
  const late = sent({ t: "state", seq: 2, full: false, stack }, { ...next, cards: [card(6, { zone: "stack" })] });
  assert.deepEqual([late.problems, late.known.STACK], [0, 1]);
  assert.equal(sent({ t: "state", seq: 2, full: false, stack }, next, { ...next, seq: 4 }, { ...next, seq: 5 }).problems, 1);
});

test("sending the stack again doesn't restart a missing card's count", () => {
  const stack = [{ ...board.stack[0], sourceCardId: 99 }];
  const again = [2, 3, 4, 5].map((seq) => ({ t: "state", seq, full: false, stack }));
  assert.equal(sent(...again.slice(0, 3)).problems, 0);
  assert.equal(sent(...again).problems, 1);
});

test("a card may be empty for a state or two (known bug BLANK), not three", () => {
  const blank = { t: "state", seq: 2, full: false, cards: [card(3, { zone: "other", ownerId: null, controllerId: null, name: "" })] };
  const whole = sent(blank, { t: "state", seq: 3, full: false, cards: [card(3, { zone: "graveyard" })] });
  assert.deepEqual([whole.problems, whole.known.BLANK], [0, 1]);
  const nothing = [3, 4, 5].map((seq) => ({ t: "state", seq, full: false }));
  assert.equal(sent(blank, ...nothing.slice(0, 2)).problems, 0);
  assert.equal(sent(blank, ...nothing).problems, 1);
  assert.ok(sent({ ...blank, cards: [card(3, { ownerId: null })] }).problems > 0, "a real card without an owner");
});

test("a playable naming the hand that left with us is fine once we've lost, not before", () => {
  const gone = (hasLost) => ({ t: "state", seq: 2, full: false, players: [player(0, {}, { hasLost })], removedCards: [1, 2] });
  assert.equal(sent(gone(true), { t: "playable", cardIds: [2] }).problems, 0);
  assert.equal(sent(gone(false), { t: "playable", cardIds: [2] }).problems, 1);
});

test("a defender that left is card -1 (known bug DEFENDER); any other unknown one is a problem", () => {
  const combat = (id) => ({ t: "state", seq: 2, full: false, combat: { bands: [{ attackerIds: [1], defender: { kind: "card", id }, blockerIds: [], plannedBlockerIds: [] }] } });
  assert.deepEqual([sent(combat(-1)).problems, sent(combat(-1)).known.DEFENDER], [0, 1]);
  assert.equal(sent(combat(99)).problems, 1);
});

test("nobody won is null, not an empty name", () => {
  const w = sent({ t: "gameOver", winner: "", summary: "Over" });
  assert.deepEqual([w.problems, w.known.WINNER], newer ? [1, undefined] : [0, 1]);
});

test("a spell's targets on the stack are on it", { skip: !newer && "protocol.ts has no targetStackIds yet" }, () => {
  const stack = (...ids) => ({ t: "state", seq: 2, full: false, stack: [{ ...board.stack[0], id: 8, targets: [], targetStackIds: ids }, board.stack[0]] });
  assert.equal(sent(stack(7)).problems, 0);
  for (const ids of [[9], [8], []]) assert.equal(sent(stack(...ids)).problems, 1);
});

test("a type added to protocol.ts or PROTOCOL.md alone stops the tools", () => {
  const added = ts.replace("export type ServerMessage =", "export type ServerMessage =\n  | { t: 'surprise'; n: number }");
  assert.throws(() => loadProtocol(added, md), /"surprise", which tools\/protocol\.mjs doesn't check/);
  assert.throws(() => loadProtocol(ts, md.replace("### `timer`", "### `surprise`\n\n### `timer`")), /PROTOCOL\.md has the message "surprise"/);
  assert.throws(() => loadProtocol(ts.replace("| { t: 'timer'; seconds: number | null }", ""), md), /"timer"/);
  assert.throws(() => loadProtocol(ts.replace("kind: 'amount'", "kind: 'sum'"), md), /ask kind "sum"/);
});

test("hidden information", () => {
  const leaks = (...m) => sent(...m).leaks;
  const state = (...cards) => ({ t: "state", seq: 2, full: false, cards });
  const prompt = SAMPLES.prompt[0];
  const bensHand = card(4, { zone: "hand", ownerId: 1, controllerId: 1 });
  const top = card(5, { zone: "library" });
  assert.equal(leaks(state(hidden(4, { zone: "hand", ownerId: 1, controllerId: 1, text: "Trample" })), prompt), 1, "a hidden card with text");
  assert.equal(leaks(state(bensHand), prompt), 1, "a face in Ben's hand");
  assert.equal(leaks(state(bensHand), { t: "reveal", title: "", cardIds: [4] }, prompt), 0, "revealed");
  assert.equal(leaks(state(top), prompt), 1, "a library card's face");
  assert.equal(leaks(state(hidden(5, { zone: "library" })), prompt), 1, "a library card's id");
  const warp = (...cards) => ({ ...state(...cards), stack: [{ ...board.stack[0], targets: [{ kind: "card", id: 5 }] }] });
  const shuffledIn = hidden(5, { zone: "library", ownerId: 1, controllerId: 1 });
  const revealed = { t: "reveal", title: "", cardIds: [3] };
  assert.equal(leaks(warp(shuffledIn), revealed), 0, "Chaos Warp's target, shuffled in while the spell is still on the stack");
  assert.equal(leaks(warp({ ...shuffledIn, id: 6 }), revealed), 1, "another card of that library");
  assert.equal(leaks(warp(card(5, { zone: "library", ownerId: 1, controllerId: 1 })), revealed), 1, "the target's face, once it's in the library");
  assert.equal(leaks({ ...state(top), players: [{ ...board.players[0], libraryTop: 5 }] }, prompt), 0, "the top you may see");
  const scry = { t: "ask", id: 1, kind: "arrange", title: "Scry", cardIds: [5], manipulableIds: [5], toTop: true, toBottom: true, toAnywhere: false, ...(newer ? { rest: 8 } : {}) };
  assert.equal(leaks(state(top), scry), 0, "the card you scry");
  assert.equal(sent(state(top), scry).problems, 0);
  const b10 = sent(state(top, hidden(6, { zone: "library" })), { ...scry, cardIds: [5, 6] });
  if (newer) assert.ok(b10.leaks === 1 && b10.problems === 1, "the rest of the library in a scry is a leak");
  else assert.deepEqual([b10.leaks, b10.known.B10], [0, 1], "bug B10 is counted apart");
});
