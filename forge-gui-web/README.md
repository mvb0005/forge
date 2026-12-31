# forge-gui-web

A web frontend for Forge: a Java server that runs the engine and a React UI that talks to it over
one WebSocket.

- [docs/PLAN.md](docs/PLAN.md): what we're building, in what order, open questions, architecture
  rules and performance budgets.
- [docs/DESIGN.md](docs/DESIGN.md): how the table looks and behaves.
- [PROTOCOL.md](PROTOCOL.md): the wire contract between server and UI.

## Layout

| Path | What |
|---|---|
| `src/main/java/forge/web/` | Server. `WebMain`, `WebServer`, `MatchHost`, `WebGuiGame` (the engine's GUI interface), `ViewProjector` (views to DTOs), `BoardFacts` (facts the views don't carry, read at decision points) |
| `src/main/java/forge/web/assist/` | Engine-computed help (`AssistProducer`): combat outcomes, legal blockers, open mana |
| `ui/src/` | React app: `protocol.ts`, `store.ts`, `net.ts` |
| `ui/src/table/` | The one card layer: per-mode layouts and structural signatures |
| `ui/src/look/` | Visual language: tokens, card frame, type line, shields, mana ribbon, keyword rail |
| `ui/src/board/` | Table, seats, combat lanes, zones. Cards are drawn only by the card layer |
| `ui/src/shell/` | Lobby, action plate, dialogs |
| `ui/src/popover/` | Hover peek and pinned inspect |
| `ui/src/bench/` | Performance page for the budgets in PLAN.md |
| `tools/smoke.mjs` | Plays a game against a running server and checks the wire |

## Dev pages

`/?preview` and `/?bench` work against the built UI. The others are dev-server only.

| URL | What |
|---|---|
| `/?preview` | Table from a fixture. `?preview=pod` picks one |
| `/?bench=pod` or `/?bench=commander` | Client performance budgets. Measure a production build, window focused |
| `/?look` | Every look component. `/?look=live&scene=main` drives the real table from a scene |
| `/?dialogs` | Every dialog |
| `/?peek` | The popover system |

## Build

Maven needs `-am` (the `${revision}` version only resolves with the upstream modules):

```
mvn -pl forge-gui-web -am package -DskipTests
cd forge-gui-web/ui && npm install && npm run build
```

## Run

The server must be started from `forge-gui` so it finds `res/`. Point `--pics` at an existing Forge
image cache; it's only read, never written.

```
cd forge-gui
java -jar ../forge-gui-web/target/forge-gui-web-<version>-jar-with-dependencies.jar --port 7777 --pics <Forge cache>/pics
```

The game server only runs games (docs/MULTIPLAYER.md): mtg-tracker's play module starts each match
through the control API (port 7790, PROTOCOL.md "Control API") and sends each player to the table
with a seat ticket. Without the tracker, start one yourself; it prints each seat's link:

```
node forge-gui-web/tools/start.mjs                                   # Commander, random precons, 3 AIs
node forge-gui-web/tools/start.mjs --deck reign-of-dragons.txt --curated neyali,jeleva
node forge-gui-web/tools/start.mjs --format constructed --deck random:RG
node forge-gui-web/tools/start.mjs --state token-pod-turn12.txt
```

The table is at http://127.0.0.1:7777/play/table/<match id>/?ticket=... (the server also answers at `/`). For UI
development, run `npm run dev` in `ui/` (port 5173, proxies `/ws` and `/img` to the server;
`FORGE=host:port` overrides it) and pass `--ui http://127.0.0.1:5173/` to `start.mjs`.

The players' port admits only seat tickets. The control API listens where the players' port does
(`--control-host` to change it) and refuses any address but loopback without `FORGE_CONTROL_SECRET`;
with it, every call carries `Authorization: Bearer <secret>`. `tools/start.mjs` and `tools/smoke.mjs`
send it from the environment.

It runs on the same minikube cluster as mtg-tracker (in WSL), in namespace `forge`: a game server
pod per game, made by mtg-tracker from the `forge-table` template, plus one warm spare
(docs/MULTIPLAYER.md D-M9). Each has card data from `forge-gui/res` and a read-only volume of card
images copied from the desktop's pics cache, and runs with `--one-match --linger 120` (it closes 2 minutes after
its game ends, or once the tracker has taken the result and replay if that is later, and ends a game no human
has been at for 10 minutes; `--linger` and `--abandon` are in seconds, 600 each when not given). The `forge-web` Service is the router: mtg-tracker's Cloudflare Tunnel connector
routes `^/play/table(/|$)` to `http://forge-web.forge.svc.cluster.local:80`, and the router sends
`/play/table/<id>/` to pod `<id>.tables.forge`; the rest of the hostname, `/play` included, is the
tracker, which reaches each pod's control API at `<id>.tables.forge.svc.cluster.local:7790`. From
WSL, after building the jar and the UI (`up` tags each build uniquely and builds with Windows'
`docker.exe` when the checkout is on the Windows drive):

```
deploy/minikube.sh secret             # once: the control API's shared secret (mtg-tracker gets the same value)
deploy/minikube.sh up                 # build the image and make it the table template; running games keep theirs
deploy/minikube.sh load-pics          # refresh the card images from the desktop cache
deploy/minikube.sh tables             # the table pods: spare, playing, done
deploy/minikube.sh forward            # the router at http://127.0.0.1:7781/play/table/<id>/
deploy/minikube.sh logs [ID]          # a table's log, or the router's
```

**A table that won't close.** A finished table whose log says "The tracker refuses this table's control secret"
started before the secret was changed. It keeps its result and replay and tries for 24 hours. To save them, put
the old secret back (`deploy/minikube.sh secret`, then restart mtg-tracker): the table delivers within a minute
and closes. To give them up, end the game from the Play page, which deletes the table two to three minutes
later. A game the page no longer lists has its result already and only lacks its replay: delete its pod by hand
(`kubectl --context mtg -n forge delete pod forge-table-<id>`).

A ship that changes the router (`router.yaml`, `router.conf`) starts a new one and leaves the old one
running, shown as `Terminating`, until the game sockets it holds have closed, for up to 4 hours: don't
force-delete it. Several can drain at once, and `up` waits for none of them. `node tools/router-drain.mjs`
checks this on a copy in `forge-dev` (about 75 s), and `node tools/router-log.mjs` that the router's log
holds no seat tickets (Docker only, 15 s): run both after changing the router. The first starts and stops several
pods on the live node, so not while a pod in `forge` has `forge/state=playing`.

Every `kubectl` and `minikube` call names the cluster's minikube profile (and kubectl context),
`MTG_MINIKUBE_PROFILE`, default `mtg`, so whichever context kubectl has selected never decides
where a deploy goes. `deploy/ship.sh` and `tools/dev.mjs` use it too; mtg-tracker's deploy shares it.

The server uses the normal Forge user profile (preferences, logs). To keep a development server
away from your real profile, start it with `APPDATA` and `LOCALAPPDATA` pointing at a scratch
folder.

## Dev pods

To run a branch, give it a dev pod rather than starting a server or Vite on Windows. Each branch gets its own pod
in the `forge-dev` namespace, so several can run side by side, and each pod stops at its TTL.

```
node forge-gui-web/tools/dev.mjs up [--branch B] [--ttl 4h]   # prints the UI URL; default branch: the current one
node forge-gui-web/tools/dev.mjs game [NAME] [start.mjs args]   # a match on the pod, with seat links into its Vite
node forge-gui-web/tools/dev.mjs ls | status | logs [dev|build|server|vite] | down [--all]
```

You commit; the pod follows. Each commit on the branch is pushed to a mirror of the repo on the minikube node.
The post-commit hook does this in the background; it writes `.git/dev-push.log`. The pod checks the commit out
within 0.2 s. What happens next depends on what changed:

- **UI** (`ui/`): Vite reloads the browser. About 1.2 s from `git commit`.
- **Java**: the pod compiles the modules the branch changed since the deployed image's commit, and the ones after
  them, against that image's jar. Then it restarts the game server. A `forge-gui-web` change takes about 17 s, a
  `forge-game` change about 52 s. The server start is about 10 s of that.
- **`res/`**: the server restarts and reads the checkout's card scripts.
- **A commit that doesn't compile** leaves the last good server running; `dev logs build` shows why.

`dev setup` (run by `up`) builds the `forge-dev` image (`deploy/dev/`) and applies `deploy/dev/k8s.yaml`. That
file holds the namespace, the `forge-git` mirror and the cleanup CronJob. `setup` also adds the `dev` remote and
the hook. A new pod is ready in about 30 s. Dev pods don't touch the `forge` namespace or its tables.

## Test

```
cd forge-gui-web/ui && npx tsc -p tsconfig.app.json --noEmit && npm run test
mvn -o -pl forge-gui-web -am '-Dtest=AutoPassTest,CardCountsTest,CardStatsTest,WebGuiGameTest,ControlServerTest,MatchHostTest,TelemetryTest' -Dsurefire.failIfNoSpecifiedTests=false test   # real games on the engine (APPDATA/LOCALAPPDATA at a scratch folder)
node forge-gui-web/tools/run-tests.mjs --pod            # every game test, on this branch's dev pod (which must run your last commit)
node forge-gui-web/tools/run-tests.mjs --port 7777 --control-port 7790 [--ui URL]   # or on any server
```

`run-tests.mjs` runs the tools below one after another, ends a match one leaves behind, prints one table and exits
non-zero if anything failed. It retries nothing. A server keeps memory of every match it played, so a pod that has
run about 100 of them runs out (a game then stops with "no state for 120s"): bring it up again now and then. `--quick` leaves out the full
random game (0.5 to 6 minutes; the rest take about 3). Each
tool also runs alone, with `--port` and `--control-port`:

| Tool | What it checks |
|---|---|
| `node --test tools/protocol.test.mjs` | The wire checks themselves, without a server |
| `lifecycle.mjs [--ui URL]` | The control API: seats, tickets, 409, ending a match (`--ui`: a dev pod's Vite serves the page) |
| `passahead.mjs [--three]` | Passing ahead with two human seats |
| `autopass.mjs` | Passing after your own spell, "pass until …" yields and why they stop |
| `triggers.mjs` | "Always yes" to a "you may" trigger: a wide attack asks once, a reconnect keeps it, "ask again" asks, a spectator gets none of it |
| `resolveall.mjs` | A stack of 20 with "Resolve all" and one of 40 with nothing to do: every item is seen, the first few at the usual pace, the rest faster |
| `counter.mjs` | A counterspell at your spell stops your yield, shows as a threat and isn't timed |
| `hidden.mjs` | No seat, nor a spectator, is sent the name of a card it can't know |
| `undo.mjs` | Undo: ask, decline, withdraw, accept, a seat in a choice, a seat that left, bots; the board comes back exactly |
| `reconnect.mjs` | A dropped socket gets back what it was asked, at any moment; nothing is passed for a player who is away; two sockets at once |
| `smoke.mjs --turns 5 --state FILE` | The five saved boards smoke has expected values for |
| `smoke.mjs` | A full game with random decks against the AI |

**The wire.** Every tool passes each message through `tools/protocol.mjs`: its shape is what `ui/src/protocol.ts` says
(a field that isn't there is an error), its ids are ones the seat was sent, and it gives no hidden card away. A new
message type, or a new kind of `ask` or `assist`, needs its section in PROTOCOL.md, its type in `protocol.ts` and an
entry in `protocol.mjs`; until it has all three, every tool stops with what is missing. `KNOWN` lines are bugs the tools
have met and don't fail on, listed under `KNOWN` in that file: fix one, then delete its entry there.

More `smoke.mjs` games: `--format commander --tracker-deck reign-of-dragons.txt --curated neyali,jeleva` (tracker decklist
exports live in `tools/decks/`), `--state token-pod-turn12.txt` (saved boards live in `tools/states/`).
