# Undo: rewind to an earlier point

Built 2026-11-11 (branch `undo/timeline`). Messages: PROTOCOL.md "`undoPoints` and `undo`".

## What it does

Undo (the menu, or Z) opens a dialog of the game's earlier points, newest first, grouped by turn. A point is the
moment before an action: it says whose turn it was, the step, who was about to act, and what happened after it. Pick
one ("Undo to here", Enter, or double-click) and the game goes back to exactly that board: stack, combat, life, hands
and library order as they were.

- **Against bots:** they always agree, so the game rewinds at once.
- **With other people:** every other human seat still in the game and at the table gets "Undo? … Accept / Decline".
  It happens once all of them accept; one decline cancels it (the asker gets "Undo declined"). The asker sees whom it
  waits for and can withdraw. A seat that leaves the table stops being waited for.
- **When:** at the game's next priority. Someone answering priority is bounced straight back for it; someone making
  another choice (blocks, a discard, a target) is waited for, and the request says so.
- **Not taken back:** a concession (it clears the history before it), the random generator (the library order comes
  back, so a redraw is the same card, but a new shuffle or coin flip can differ), and what lives outside the engine's
  game objects, like the AI's memory of cards. There is no redo.

## Engine (`forge-game/.../undo/`)

Upstream already had an in-place snapshot, `GameMemento`: a reflective copy of the `forge.game.*` object graph,
restored by writing the fields back into the live objects. Its quick undo (`UndoManager`) only works within one
player's phase, because barriers clear its history. The web table turns that quick undo off (`UI_UNDO_MODE` off) and
uses `GameHistory` instead:

- **Points** are taken at the top of `PhaseHandler.mainLoopStep`'s priority loop (the one hook in upstream code),
  when a person is about to act and the log has grown since the last point. What the AI did in between is undone
  with the point. If only step and turn lines went by since the previous point, that point folds into the new one, so
  each point is "just before the next action".
- **Only changes are stored.** The first point holds the whole state; every later one holds the objects whose
  snapshot changed since the point before (`Recorder.captureChanges`). A rewind composes the first point with the
  changes up to the target (`GameMemento.compose`), restores that, truncates the log, and reseeds the recorder from it
  so the next point is measured against the restored state.
- **Combat** keeps its attackers in Guava's `Suppliers.memoize` holders, which the walker used to skip (a point inside
  combat came back without attackers). It now walks into a memoizing supplier's value.
- **Budget:** an eighth of the heap. Past it, the oldest quarter of the points folds into one
  (`GameMemento.composeReachable`), keeping only the objects the game still reached then.

### Measured (sim, 4-player Commander precons, the first seat taking points as a person)

- **Time:** a point reads the whole game: 50 ms early, up to about 1 s on a late, crowded board. That is the same walk
  upstream's quick undo made at every human priority prompt, which web tables did until now. Same seeds, history
  against that quick undo: 434/510/855 points in 106/132/321 s against 434/510/855 checkpoints in 115/134/326 s, games
  148/177/420 s against 153/177/408 s. So undo costs what tables already paid. That cost is large (minutes of a long
  4-player game) and worth its own perf work: a cheaper walk would speed up every table.
- **Memory:** at the end of those games the history held 90 to 205 points in 119 to 134 MB, the heap 540 to 640 MB of
  1 GB. Before folding kept only reachable objects, one game's folded point held 150 MB on its own and another ran out
  of heap. The table heap is 1 GB (`deploy/k8s/table-pod.json`, pod limit 1.5 GiB).
- **Depth** shrinks late in long, crowded games: the oldest point holds the whole state, which on a late 4-player
  board takes most of the budget. One 1500-point game ended with 16 points kept (about the last turn); typical games
  kept 80 to 200. A cheaper representation of the oldest state, or a bigger budget once real heap use is known, would
  keep more.
- **Correctness:** 12 of 12 rewinds to random points up to 7 turns back restored the board exactly (`GameState` dump),
  including points inside combat (declare blockers, combat damage). 70 to 250 ms each. The games then played to a
  normal end. Folded points too: `-Dforge.history=true -Dforge.history.verify=true` on `sim` rewinds to the oldest
  (folded) point every 6 turns once folding started and compares the board: 10 of 10 the same, at turns 16 and 18.

- **Late in a long game** (2026-12-28; four bots with Commander precons, one real rewind by one point): a rewind of 1.14 million
  objects (turn 32, 170 points kept) took 8.0 s and one of 2.2 million (turn 41, 265 points) 25.4 s, almost all of it
  reseeding the recorder. Its identity map was filled in another map's order while it grew, which is quadratic. With
  the maps sized up front: 1.7 s and 2.7 s (3 GB heap). With the 1 GB heap, folding included, 11 rewinds of 1.0 to 1.8
  million objects took 0.8 to 1.6 s each. Most of those objects are layer tables the game no longer reaches (the
  board itself was 0.3 to 0.5 million), so composing only what is reachable would be the next step.

## Web (`forge-gui-web`)

- `Rewinds` (one per game, like `PassAhead`) turns the history on when the first seat opens its view, lists the
  points, runs the request (who is asked, accepted, withdrawn), and on a rewind tells every seat.
- On a rewind each seat drops its respond timer, yield, threat and pass-ahead state, resends the whole state (the log
  shrinks, so the client resets its timeline), shows "waiting" unless it is the one asked next, and gets a "Rewound"
  notice. A replay records these like any other message.
- While a rewind runs, `undo` says `running`: the UI shows "Rewinding…" and sends nothing, and the server drops input
  that arrives then, also what only gets its turn on WebEdt afterwards. An ask still open on WebEdt is let go.
  A `trigger` message is dropped too, "ask again" included: "always" answers the question on the screen, which is gone.
- What a seat answered with "always" (docs/AUTOPASS.md) is a setting, not part of the game: an undo neither takes it back
  nor brings back one taken back.
- `tm.rewind` (PROTOCOL.md) logs where the time of every rewind went, and `tm.point` that of a point which folded the
  history or took a second or more. The game waits for both.
- The tracker's card stats drop the events after the point (`CardStatLog.rewound`), so rewound plays don't count.

## Later, if needed

- Smaller points: skip the layer tables the engine recomputes anyway, and recompute them after a restore. Riskier
  (it must match exactly what the engine would have), so not done.
- Undo for spectators' view, redo, and a per-table setting to turn undo off.
