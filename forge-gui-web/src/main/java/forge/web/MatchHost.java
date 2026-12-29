package forge.web;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import forge.deck.Deck;
import forge.deck.DeckUrlLoader;
import forge.game.Game;
import forge.game.GameRules;
import forge.game.GameState;
import forge.game.GameType;
import forge.game.player.Player;
import forge.game.player.RegisteredPlayer;
import forge.gamemodes.match.HostedMatch;
import forge.gui.control.FControlGameEventHandler;
import forge.gui.interfaces.IGuiGame;
import forge.item.PaperCard;
import forge.player.GamePlayerUtil;
import forge.player.LobbyPlayerHuman;
import forge.player.PlayerControllerHuman;
import forge.trackable.TrackableCollection;
import forge.web.assist.Assists;

import java.nio.file.Files;
import java.nio.file.Path;
import java.security.SecureRandom;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;

/**
 * The one table this game server hosts (docs/MULTIPLAYER.md D-M1). A match is started through the control
 * API from a spec; each human seat gets a ticket, and a browser takes its seat by connecting with it. Who the
 * people are, their decks and the game history belong to whoever called the control API (mtg-tracker).
 */
public final class MatchHost {
    /** This socket was closed because the same seat connected again. */
    static final int SEAT_REPLACED = 4001;
    /** No seat here for this ticket: no ticket, an old one, or a different match. */
    static final int NO_SEAT = 4004;
    static final int SPEC_VERSION = 1;
    static final int MAX_STATE_TEXT = 1 << 20;
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final Pattern MATCH_ID = Pattern.compile("[0-9a-f]{16}");
    /** A seat's picture is only ever a Discord avatar on Discord's CDN (the table shows it, proxied in Discord). */
    private static final Pattern AVATAR = Pattern.compile("https://cdn\\.discordapp\\.com/[A-Za-z0-9/_.?=-]{1,200}");
    private static final Pattern DISCORD_PERSON = Pattern.compile("discord:(\\d{1,25})");

    enum State { IDLE, PLAYING, FINISHED }

    /** A seat at the current match. Humans have a ticket and their own session; AIs have neither. */
    private static final class Seat {
        final int index;
        boolean human;
        final String name;
        final String person;
        final String deckName;
        final Map<String, Map<String, Integer>> cardStats;
        String ticket;
        WebGuiGame session;
        volatile ClientChannel channel;

        Seat(int index, boolean human, String name, String person, String deckName, Map<String, Map<String, Integer>> cardStats) {
            this.index = index;
            this.human = human;
            this.name = name;
            this.person = person;
            this.deckName = deckName;
            this.cardStats = cardStats;
            this.ticket = human ? HexFormat.of().formatHex(bytes(16)) : null;
        }

        private static byte[] bytes(int n) {
            byte[] b = new byte[n];
            RANDOM.nextBytes(b);
            return b;
        }
    }

    private final Path repoRoot;
    private final ResultsSender results;
    private final Telemetry telemetry;
    private final Object lock = new Object();
    // guarded by lock
    private State state = State.IDLE;
    private String matchId;
    private String format;
    private String returnUrl;
    private String resultsUrl;
    private String replayUrl;
    private String watchTicket;
    private WebGuiGame spectator;
    /** The never-connected session that records the match's replay, when it has a replayUrl (docs/REPLAYS.md D-R6). */
    private WebGuiGame table;
    private HostedMatch currentMatch;
    private Map<String, String[]> currentFaces = Map.of();
    private Instant startedAt;
    private List<Seat> seats = List.of();
    private JsonObject result;
    /** This match's stat events. The end event is written on the game thread when the outcome is set. */
    private CardStatLog cardStats = new CardStatLog();
    private boolean ending;
    private boolean abandoning;
    /** The game thread died with the game not over: it has no outcome. */
    private boolean broken;
    /** When this match was asked to end, or its game was first seen over or dead. Null while it plays. */
    private Instant closingSince;
    /** When a human was last at the table, or the match started. */
    private Instant lastSeen;
    private Instant finishedAt;
    /** The match is over, and its result and replay aren't all with {@link #results} yet. */
    private boolean handingOver;

    public MatchHost(Path repoRoot, ResultsSender results) {
        this(repoRoot, results, new Telemetry());
    }

    MatchHost(Path repoRoot, ResultsSender results, Telemetry telemetry) {
        this.repoRoot = repoRoot;
        this.results = results;
        this.telemetry = telemetry;
        Decks.warmUp();
        ScheduledExecutorService watch = Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "Match watch");
            t.setDaemon(true);
            return t;
        });
        watch.scheduleWithFixedDelay(() -> {
            try {
                closeStuck(CLOSE_WITHIN);
            } catch (RuntimeException e) {
                e.printStackTrace(); // an exception would stop the watch
            }
        }, 5, 5, TimeUnit.SECONDS);
    }

    /** How long a match may take from its end (asked for, or the game over) to its result. */
    private static final Duration CLOSE_WITHIN = Duration.ofSeconds(30);

    /**
     * A match normally ends on its game thread. When that one is stuck or dead the match would play on forever, its
     * table never freed: this closes a match that should have ended {@code within} ago without it.
     */
    void closeStuck(Duration within) {
        HostedMatch match = match();
        // read outside the lock: ending a game holds the game's own lock while its events come here
        boolean over = gameOver(match);
        String id;
        synchronized (lock) {
            if (state != State.PLAYING || currentMatch != match) {
                return;
            }
            Instant now = Instant.now();
            if (closingSince == null && over) {
                closingSince = now;
            }
            if (closingSince == null || now.isBefore(closingSince.plus(within))) {
                return;
            }
            id = matchId;
        }
        System.err.println("Match " + id + " should have ended " + within.toSeconds() + " s ago; closing it without its game thread");
        close(id);
    }

    /** On the game thread, as an error kills it. */
    private void crashed(String id, HostedMatch match) {
        boolean over = gameOver(match);
        synchronized (lock) {
            if (state != State.PLAYING || !id.equals(matchId)) {
                return;
            }
            broken = !over;
            if (closingSince == null) {
                closingSince = Instant.now();
            }
        }
        System.err.println("The game thread of match " + id + " died; closing the match");
        WebEdt.invokeLater(() -> close(id));
    }

    /** Ends the match for its players and reports it. Reads the game, which its thread may still be changing. */
    private void close(String id) {
        List<WebGuiGame> sessions = new ArrayList<>();
        CardStatLog log;
        synchronized (lock) {
            if (state != State.PLAYING || !id.equals(matchId)) {
                return;
            }
            for (Seat s : seats) {
                if (s.session != null) {
                    sessions.add(s.session);
                }
            }
            log = cardStats;
        }
        log.finish(); // first: finishGame leads to finished() on WebEdt, which sends the events
        for (WebGuiGame s : sessions) {
            try {
                s.finishGame();
            } catch (RuntimeException e) {
                e.printStackTrace();
            }
        }
        finished(id);
    }

    private static boolean gameOver(HostedMatch match) {
        Game game = match == null ? null : match.getGame();
        return game != null && game.isGameOver();
    }

    HostedMatch match() {
        synchronized (lock) {
            return currentMatch;
        }
    }

    /**
     * A table pod hosts one match (docs/MULTIPLAYER.md D-M9): no humans for {@code abandon} ends it as abandoned, and
     * {@code linger} after it's over (the board still viewable) the server exits, once the tracker has its result and
     * replay ({@link #closes}). Until a match starts it waits as a spare, for as long as it takes.
     */
    void oneMatch(Duration linger, Duration abandon, Duration joinWait) {
        oneMatch = true;
        ScheduledExecutorService tick = Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "One match");
            t.setDaemon(true);
            return t;
        });
        tick.scheduleWithFixedDelay(() -> {
            String id;
            Duration waited;
            synchronized (lock) {
                Instant now = Instant.now();
                if (closes(linger)) {
                    System.out.println("Match " + matchId + " is over; this table closes");
                    System.exit(0);
                }
                if (state != State.PLAYING || ending) {
                    return;
                }
                if (seats.stream().anyMatch(s -> s.human && s.channel != null)) {
                    lastSeen = now;
                    joined = true;
                    return;
                }
                // A game nobody ever sat down at (a start whose players never reached the table) frees its table
                // soon; one whose players left waits longer for them to come back.
                Duration wait = joined ? abandon : joinWait;
                if (!now.isAfter(lastSeen.plus(wait))) {
                    return;
                }
                abandoning = true;
                id = matchId;
                waited = wait;
            }
            System.out.println("Nobody has been at match " + id + " for " + waited.toSeconds() + " s; ending it");
            end(id);
        }, 15, 15, TimeUnit.SECONDS);
    }

    /** Whether this table is done: over for {@code linger}, and nothing it holds still has to reach the tracker. */
    boolean closes(Duration linger) {
        synchronized (lock) {
            return state == State.FINISHED && !handingOver && !results.undelivered() && Instant.now().isAfter(finishedAt.plus(linger));
        }
    }

    private volatile boolean oneMatch;
    private boolean joined; // guarded by lock: a human has been at this match's table

    // ---------------------------------------------------------------- players' sockets

    /** The optional features this server has (PROTOCOL.md "hello"). */
    private static JsonArray caps() {
        JsonArray caps = new JsonArray();
        for (String c : new String[] {"log.append", "selectables.players", "match.commander", "card.basePT", "card.keywordLabels", "card.counts",
                "card.stats", "milestone", "player.colorIdentity", "player.commander", "game.turnOrder", "timer.respond", "autopass", "triggers"}) {
            caps.add(c);
        }
        Assists.standard().caps().forEach(caps::add);
        return caps;
    }

    /** What a socket is told: {@link #caps}, and what only a live server does (a replay's header has the rest). */
    private static JsonArray liveCaps() {
        JsonArray caps = caps();
        caps.add("telemetry");
        return caps;
    }

    /** A seat's socket, or a spectator's. {@code table} is the match id from the page's path (/play/table/&lt;id&gt;/), or null at the bare path. */
    void onConnect(ClientChannel ch, String ticket, String table) {
        Seat seat;
        WebGuiGame watch = null;
        ClientChannel previous = null;
        State st;
        String back;
        synchronized (lock) {
            seat = ticket == null ? null : seats.stream().filter(s -> ticket.equals(s.ticket)).findFirst().orElse(null);
            boolean watching = seat == null && ticket != null && ticket.equals(watchTicket);
            if (table != null && !table.equals(matchId)) {
                ch.close(NO_SEAT, "That game isn't running here any more. Start or rejoin one from the tracker.");
                return;
            }
            if (seat == null && !watching) {
                ch.close(NO_SEAT, "There's no seat here for this link. Start a game from the tracker.");
                return;
            }
            if (seat != null) {
                previous = seat.channel;
                seat.channel = ch;
            } else {
                watch = spectator;
            }
            st = state;
            back = returnUrl;
        }
        telemetry.opened(ch, seat != null ? seat.index : -1);
        JsonObject hello = new JsonObject();
        hello.addProperty("t", "hello");
        hello.addProperty("version", 2);
        hello.addProperty("seat", seat != null ? seat.index : -1);
        hello.addProperty("who", seat != null ? seat.name : "Spectator");
        if (back != null) {
            hello.addProperty("returnUrl", back);
        }
        hello.add("caps", liveCaps());
        hello.addProperty("inMatch", st == State.PLAYING);
        ch.send(hello);
        WebGuiGame target = seat != null ? seat.session : watch;
        if (st == State.PLAYING && target != null) {
            if (seat == null) {
                target.onConnect(ch);
            } else {
                // Two sockets for one seat at once, on two network threads: only the one that has the seat now may
                // have the session, or the one left open would never hear the game.
                synchronized (seat) {
                    if (seat.channel == ch) {
                        target.onConnect(ch);
                    }
                }
            }
        } else if (st == State.FINISHED) {
            JsonObject over = new JsonObject();
            over.addProperty("t", "ended");
            synchronized (lock) {
                if (result != null && result.has("summary")) {
                    over.add("summary", result.get("summary"));
                }
            }
            ch.send(over);
        }
        if (previous != null && previous != ch) {
            previous.close(SEAT_REPLACED, "This seat connected in another window");
        }
    }

    void onDisconnect(ClientChannel ch) {
        telemetry.closed(ch);
        Seat seat = seatOf(ch);
        if (seat == null) {
            WebGuiGame watch;
            synchronized (lock) {
                watch = spectator;
            }
            if (watch != null) {
                watch.onDisconnect(ch);
            }
            return;
        }
        synchronized (lock) {
            if (seat.channel != ch) {
                return;
            }
            seat.channel = null;
        }
        WebGuiGame s = seat.session;
        if (s != null) {
            s.onDisconnect(ch);
        }
    }

    void onMessage(ClientChannel ch, JsonObject msg) {
        String t = msg.has("t") && msg.get("t").isJsonPrimitive() ? msg.get("t").getAsString() : "";
        if (telemetry.received(ch, t, msg)) {
            return;
        }
        Seat seat = seatOf(ch);
        WebGuiGame s = seat == null ? null : seat.session;
        if (s == null && t.equals("takeOver")) {
            int pid = msg.has("playerId") && msg.get("playerId").isJsonPrimitive() ? msg.get("playerId").getAsInt() : -1;
            WebEdt.invokeLater(() -> takeOver(ch, pid));
        } else if (s == null) {
            System.err.println("Ignoring " + t + " outside a match");
        } else if (t.equals("answer")) {
            if (!s.tooLate(t, s.arrival())) {
                s.onClientMessage(msg); // completes a blocked ask; never queued behind it on WebEdt
            }
        } else {
            int arrival = s.arrival(); // now: WebEdt may only get to it once a rewind is over
            WebEdt.invokeLater(() -> {
                if (s.tooLate(t, arrival)) {
                    return;
                }
                try {
                    s.onClientMessage(msg);
                } catch (Exception e) {
                    e.printStackTrace();
                    JsonObject o = new JsonObject();
                    o.addProperty("t", "error");
                    o.addProperty("message", "Error handling " + t + ": " + e);
                    ch.send(o);
                }
            });
        }
    }

    private Seat seatOf(ClientChannel ch) {
        synchronized (lock) {
            for (Seat s : seats) {
                if (s.channel == ch) {
                    return s;
                }
            }
        }
        return null;
    }

    /** A spectator takes over a living AI seat on WebEdt: swaps its controller to human and binds this socket to it. */
    private void takeOver(ClientChannel ch, int playerId) {
        HostedMatch match;
        WebGuiGame watch;
        Map<String, String[]> faces;
        String back;
        synchronized (lock) {
            if (state != State.PLAYING || ending || spectator == null || !spectator.hasChannel(ch)) {
                return;
            }
            match = currentMatch;
            watch = spectator;
            faces = currentFaces;
            back = returnUrl;
        }
        Game game = match == null ? null : match.getGame();
        if (game == null || game.isGameOver()) {
            return;
        }
        Player target = null;
        for (Player p : game.getPlayers()) {
            if (p.getId() == playerId) {
                target = p;
                break;
            }
        }
        if (target == null || target.hasLost() || !target.getController().isAI()) {
            return;
        }
        Seat seat = null;
        WebGuiGame session;
        synchronized (lock) {
            if (state != State.PLAYING || !spectator.hasChannel(ch)) {
                return;
            }
            for (Seat s : seats) {
                if (!s.human && s.name.equals(target.getName())) {
                    seat = s;
                    break;
                }
            }
            if (seat == null) {
                return;
            }
            seat.human = true;
            seat.ticket = HexFormat.of().formatHex(Seat.bytes(16));
            session = new WebGuiGame(match, watch.facts());
            session.telemetry(telemetry);
            session.faces(faces);
            session.watch(watch);
            if (table != null) {
                session.recordInto(table, seat.index);
            }
            seat.session = session;
            seat.channel = ch;
        }
        telemetry.moved(ch, seat.index);
        watch.onDisconnect(ch);
        LobbyPlayerHuman lp = new LobbyPlayerHuman(
                seat.name,
                target.getLobbyPlayer().getAvatarIndex(),
                target.getLobbyPlayer().getSleeveIndex());
        PlayerControllerHuman humanController = new PlayerControllerHuman(game, target, lp);
        humanController.setGui(session);
        session.setGameView(match.getGameView());
        session.setOriginalGameController(target.getView(), humanController);
        session.openView(new TrackableCollection<>(target.getView()));
        game.subscribeToEvents(new FControlGameEventHandler(humanController));
        match.getHumanControllers().add(humanController);
        target.dangerouslySetController(humanController);
        JsonObject hello = new JsonObject();
        hello.addProperty("t", "hello");
        hello.addProperty("version", 2);
        hello.addProperty("seat", seat.index);
        hello.addProperty("who", seat.name);
        hello.addProperty("ticket", seat.ticket);
        if (back != null) {
            hello.addProperty("returnUrl", back);
        }
        hello.add("caps", liveCaps());
        hello.addProperty("inMatch", true);
        ch.send(hello);
        session.onConnect(ch);
        List<WebGuiGame> others = new ArrayList<>();
        synchronized (lock) {
            for (Seat s : seats) {
                if (s.session != null && s.session != session) {
                    others.add(s.session);
                }
            }
        }
        for (WebGuiGame o : others) {
            o.flush();
        }
        watch.flush();
    }

    // ---------------------------------------------------------------- control API

    /** Thrown for a spec this server won't start; the message is written for the people at the table. */
    static final class Refused extends RuntimeException {
        final int status;

        Refused(int status, String message) {
            super(message);
            this.status = status;
        }
    }

    /** Starts a match from a spec (PROTOCOL.md "Control API"). Returns the match id and each seat's ticket. */
    JsonObject start(JsonObject spec) {
        JsonObject[] out = new JsonObject[1];
        RuntimeException[] failed = new RuntimeException[1];
        WebEdt.invokeAndWait(() -> {
            try {
                out[0] = startOnEdt(spec);
            } catch (RuntimeException e) {
                failed[0] = e;
            }
        });
        if (failed[0] != null) {
            throw failed[0];
        }
        return out[0];
    }

    private JsonObject startOnEdt(JsonObject spec) {
        synchronized (lock) {
            if (state == State.PLAYING) {
                throw new Refused(409, "A game is already running here");
            }
            if (oneMatch && state == State.FINISHED) {
                throw new Refused(409, "This table's game is over");
            }
        }
        String id = str(spec, "matchId", null);
        if (id == null) {
            id = HexFormat.of().formatHex(Seat.bytes(8));
        } else if (!MATCH_ID.matcher(id).matches()) {
            throw new Refused(400, "A match id is 16 lowercase hex characters");
        }
        int version = spec.has("version") ? spec.get("version").getAsInt() : -1;
        if (version != SPEC_VERSION) {
            throw new Refused(400, "Spec version " + version + " is not " + SPEC_VERSION);
        }
        String fmt = str(spec, "format", "commander");
        boolean commander = fmt.equals("commander");
        if (!commander && !fmt.equals("constructed")) {
            throw new Refused(400, "Unknown format " + fmt);
        }
        JsonArray seatSpecs = spec.has("seats") && spec.get("seats").isJsonArray() ? spec.getAsJsonArray("seats") : new JsonArray();
        String stateName = str(spec, "state", null);
        // stateText: a board given whole, such as one a replay saved (docs/REPLAYS.md D-R8: play from here)
        String stateText = str(spec, "stateText", null);
        // A replay's board is in seat order and holds every hand; the development states under `state` were written
        // for Forge's usual start (humans first, a coin toss and mulligans) and keep it
        boolean savedBoard = stateText != null;
        if (stateText != null && stateText.length() > MAX_STATE_TEXT) {
            throw new Refused(400, "That board is too big");
        }
        if (stateText != null) {
            stateName = "saved board";
        } else if (stateName != null) {
            stateText = readState(stateName);
        }
        GameState gameState = stateText == null ? null : parseState(stateName, stateText);
        if (gameState != null && seatSpecs.isEmpty()) {
            // A saved board with no seats named: you are its first player, AIs the rest.
            for (int i = 0; i < gameState.getPlayerCount(); i++) {
                JsonObject seat = new JsonObject();
                seat.addProperty("kind", i == 0 ? "human" : "ai");
                seatSpecs.add(seat);
            }
        }
        if (seatSpecs.size() < 2 || seatSpecs.size() > 4) {
            throw new Refused(400, "A game needs 2 to 4 seats");
        }
        if (gameState != null && gameState.getPlayerCount() != seatSpecs.size()) {
            throw new Refused(400, stateName + " has " + gameState.getPlayerCount() + " players, not " + seatSpecs.size());
        }
        if (gameState != null) {
            commander = stateText.contains("IsCommander"); // the board decides, as SimulateMatch -state does
        }

        Set<GameType> variants = commander ? EnumSet.of(GameType.Commander) : null;
        List<Seat> newSeats = new ArrayList<>();
        List<RegisteredPlayer> players = new ArrayList<>();
        Set<String> names = new HashSet<>();
        Set<String> preconsTaken = new HashSet<>();
        Map<String, String[]> faces = new HashMap<>();
        int humans = 0;
        for (int i = 0; i < seatSpecs.size(); i++) {
            JsonObject s = seatSpecs.get(i).getAsJsonObject();
            boolean human = "human".equals(str(s, "kind", ""));
            if (!human && !"ai".equals(str(s, "kind", ""))) {
                throw new Refused(400, "Seat " + (i + 1) + " is neither human nor ai");
            }
            humans += human ? 1 : 0;
            Opponents.Opponent curated = Opponents.byId(str(s, "opponent", ""));
            if (s.has("opponent") && curated == null) {
                throw new Refused(400, "Unknown opponent " + str(s, "opponent", ""));
            }
            Deck deck = gameState != null ? new Deck() : deckFor(s, human, commander, curated, preconsTaken, i);
            String name = str(s, "name", null);
            if (name == null || name.isBlank()) {
                name = curated != null ? curated.commander().split(",")[0] : human ? "Player " + (i + 1) : "AI " + i;
            }
            name = unique(name.trim(), names);

            RegisteredPlayer rp = commander && gameState == null
                    ? RegisteredPlayer.forVariants(seatSpecs.size(), variants, deck, null, false, null, null)
                    : new RegisteredPlayer(deck);
            if (human) {
                rp.setPlayer(new LobbyPlayerHuman(name));
            } else {
                String profile = curated != null ? curated.profile() : str(s, "profile", null);
                rp.setPlayer(profile == null ? GamePlayerUtil.createAiPlayer(name, i) : GamePlayerUtil.createAiPlayer(name, i, 0, null, profile));
            }
            if (gameState != null) {
                rp.setStartingHand(0);
            }
            players.add(rp);
            String deckName = gameState != null ? stateName : curated != null ? curated.precon() : Decks.shortName(deck);
            newSeats.add(new Seat(i, human, name, str(s, "person", null), deckName, CardStats.parseLifetime(s.get("cardStats"))));
            String avatar = str(s, "avatar", null);
            Matcher discord = DISCORD_PERSON.matcher(str(s, "person", ""));
            faces.put(name, new String[] {avatar != null && AVATAR.matcher(avatar).matches() ? avatar : null,
                    discord.matches() ? discord.group(1) : null});
        }
        if (humans == 0) {
            throw new Refused(400, "A game needs at least one human seat");
        }

        HostedMatch match = new HostedMatch();
        Map<RegisteredPlayer, IGuiGame> guis = new LinkedHashMap<>();
        WebGuiGame firstSession = null;
        for (int i = 0; i < newSeats.size(); i++) {
            Seat seat = newSeats.get(i);
            if (seat.human) {
                seat.session = new WebGuiGame(match);
                seat.session.telemetry(telemetry);
                seat.session.faces(faces);
                guis.put(players.get(i), seat.session.gui());
                if (firstSession == null) {
                    firstSession = seat.session;
                }
            }
        }
        WebGuiGame watchSession = new WebGuiGame(match, firstSession.facts());
        watchSession.telemetry(telemetry);
        watchSession.faces(faces);
        firstSession.watch(watchSession);
        String watchTok = HexFormat.of().formatHex(Seat.bytes(16));
        String started = id;
        synchronized (lock) {
            matchId = id;
            format = commander ? "commander" : "constructed";
            returnUrl = str(spec, "returnUrl", null);
            resultsUrl = str(spec, "resultsUrl", null);
            replayUrl = str(spec, "replayUrl", null);
            watchTicket = watchTok;
            spectator = watchSession;
            currentMatch = match;
            currentFaces = Map.copyOf(faces);
            startedAt = Instant.now();
            seats = List.copyOf(newSeats);
            result = null;
            ending = false;
            abandoning = false;
            broken = false;
            closingSince = null;
            lastSeen = startedAt;
            joined = false;
            state = State.PLAYING;
        }
        WebGuiGame tableSession = null;
        if (replayUrl != null) {
            JsonArray seatsOut = new JsonArray();
            List<String> seatNames = new ArrayList<>();
            for (Seat s : newSeats) {
                JsonObject j = new JsonObject();
                j.addProperty("index", s.index);
                j.addProperty("kind", s.human ? "human" : "ai");
                j.addProperty("name", s.name);
                j.addProperty("deck", s.deckName);
                seatsOut.add(j);
                seatNames.add(s.name);
            }
            JsonObject header = new JsonObject();
            header.addProperty("matchId", id);
            header.addProperty("version", 2);
            header.add("caps", caps());
            header.addProperty("format", commander ? "commander" : "constructed");
            header.addProperty("startedAt", startedAt.toString());
            header.add("seats", seatsOut);
            tableSession = new WebGuiGame(match, firstSession.facts());
            tableSession.telemetry(telemetry);
            tableSession.faces(faces);
            tableSession.table(new Recorder(header), seatNames);
            for (Seat s : newSeats) {
                if (s.session != null) {
                    s.session.recordInto(tableSession, s.index);
                }
            }
            synchronized (lock) {
                table = tableSession;
            }
        }
        CardStatLog log = new CardStatLog();
        Map<Integer, Map<String, Map<String, Integer>>> life = new HashMap<>();
        for (Seat s : newSeats) {
            if (!s.cardStats.isEmpty()) {
                life.put(s.index, s.cardStats);
            }
        }
        log.lifetime(life);
        CardStatLog previous;
        synchronized (lock) {
            previous = cardStats;
            cardStats = log;
        }
        previous.detach();
        GameState board = gameState;
        match.setStartGameHook(() -> {
            Game g = match.getGame();
            if (board != null) {
                board.applyToGameNow(g);
            }
            log.attach(g);
        });
        match.setEndGameHook(log::finish);
        match.setCrashHook(() -> crashed(started, match));
        match.setOnMatchOver(() -> finished(started));
        GameRules rules = new GameRules(commander ? GameType.Commander : GameType.Constructed);
        rules.setGamesPerMatch(1);
        rules.setFromSavedBoard(savedBoard);
        CardStatLog.setAnnouncer(this::milestones);
        Instant start = startedAt;
        telemetry.started(start);
        try {
            match.startMatch(rules, variants, players, guis, null);
        } catch (RuntimeException e) {
            telemetry.ended(start, Instant.now(), "failed");
            CardStatLog.setAnnouncer(null);
            synchronized (lock) {
                state = State.IDLE;
                seats = List.of();
                spectator = null;
                table = null;
                currentMatch = null;
            }
            watchSession.dispose();
            if (tableSession != null) {
                tableSession.dispose();
            }
            for (Seat s : newSeats) {
                if (s.session != null) {
                    s.session.dispose();
                }
            }
            throw e;
        }

        JsonObject o = new JsonObject();
        o.addProperty("matchId", id);
        o.addProperty("watchTicket", watchTok);
        JsonArray seatsOut = new JsonArray();
        for (Seat s : newSeats) {
            JsonObject j = new JsonObject();
            j.addProperty("index", s.index);
            j.addProperty("kind", s.human ? "human" : "ai");
            j.addProperty("name", s.name);
            if (s.person != null) {
                j.addProperty("person", s.person);
            }
            if (s.ticket != null) {
                j.addProperty("ticket", s.ticket);
            }
            seatsOut.add(j);
        }
        o.add("seats", seatsOut);
        return o;
    }

    private static Deck deckFor(JsonObject seat, boolean human, boolean commander, Opponents.Opponent curated, Set<String> preconsTaken, int index) {
        if (curated != null) {
            String id = "cmdr:precon:" + curated.precon();
            preconsTaken.add(id);
            return Decks.commanderDeck(id, !human);
        }
        JsonObject d = seat.has("deck") && seat.get("deck").isJsonObject() ? seat.getAsJsonObject("deck") : null;
        if (d == null) {
            throw new Refused(400, "Seat " + (index + 1) + " has no deck");
        }
        String list = str(d, "list", null);
        if (list != null) {
            try {
                return TrackerDeck.parse(str(d, "name", "Deck"), list);
            } catch (IllegalArgumentException e) {
                throw new Refused(400, e.getMessage());
            }
        }
        String id = str(d, "id", "");
        try {
            if (!commander) {
                return Decks.constructedDeck(id);
            }
            if (id.equals("cmdr:randomprecon")) {
                id = Decks.randomPrecon(preconsTaken);
            }
            preconsTaken.add(id);
            return Decks.commanderDeck(id, !human);
        } catch (IllegalArgumentException e) {
            throw new Refused(400, e.getMessage());
        }
    }

    private static String unique(String name, Set<String> taken) {
        String n = name;
        for (int k = 2; !taken.add(n.toLowerCase()); k++) {
            n = name + " " + k;
        }
        return n;
    }

    /** Checks a decklist without starting anything: null when Forge can play it, else what's wrong. */
    static String checkDeck(JsonObject body) {
        try {
            TrackerDeck.parse(str(body, "name", "Deck"), str(body, "list", ""));
            return null;
        } catch (IllegalArgumentException e) {
            return e.getMessage();
        }
    }

    /** Imports a Commander deck from a Moxfield, Archidekt, TappedOut or MTGGoldfish URL. */
    static JsonObject importUrl(JsonObject body) {
        String url = str(body, "url", "").trim();
        if (url.isEmpty()) {
            JsonObject err = new JsonObject();
            err.addProperty("ok", false);
            err.addProperty("error", "Enter a deck URL");
            return err;
        }
        try {
            Deck deck = DeckUrlLoader.loadDeck(url);
            List<PaperCard> cmds = deck.getCommanders();
            if (cmds == null || cmds.isEmpty()) {
                JsonObject err = new JsonObject();
                err.addProperty("ok", false);
                err.addProperty("error", deck.getName() + " has no commander.");
                return err;
            }
            PaperCard lead = cmds.get(0);
            var rules = lead.getRules();
            String manaCost = rules == null || rules.getManaCost() == null || rules.getManaCost().isNoCost()
                    ? "" : rules.getManaCost().toString();
            String typeLine = rules == null || rules.getType() == null
                    ? "" : rules.getType().toString().replace(" - ", " — ");
            String oracleText = rules == null || rules.getOracleText() == null ? "" : rules.getOracleText();
            String pt = rules != null && rules.getType() != null && rules.getType().isCreature()
                    ? rules.getPower() + "/" + rules.getToughness() : "";
            StringBuilder list = new StringBuilder("Commander\n");
            for (PaperCard c : cmds) {
                list.append("1 ").append(c.getName()).append('\n');
            }
            list.append("\nDeck\n");
            for (var e : deck.getMain()) {
                list.append(e.getValue()).append(' ').append(e.getKey().getName()).append('\n');
            }
            JsonObject out = new JsonObject();
            out.addProperty("ok", true);
            out.addProperty("name", deck.getName());
            out.addProperty("commander", lead.getName());
            out.addProperty("colors", Decks.commanderColors(cmds));
            out.addProperty("manaCost", manaCost);
            out.addProperty("typeLine", typeLine);
            out.addProperty("oracleText", oracleText);
            out.addProperty("pt", pt);
            out.addProperty("list", list.toString());
            out.addProperty("sourceUrl", deck.getSourceUrl() == null ? url : deck.getSourceUrl());
            return out;
        } catch (Exception e) {
            JsonObject err = new JsonObject();
            err.addProperty("ok", false);
            err.addProperty("error", e.getMessage() == null ? e.toString() : e.getMessage());
            return err;
        }
    }

    /**
     * Ends the match with this id for everyone, at the next moment the game thread is waiting on a player, or without
     * it when that doesn't come ({@link #closeStuck}).
     */
    boolean end(String id) {
        List<WebGuiGame> sessions = new ArrayList<>();
        synchronized (lock) {
            if (state != State.PLAYING || !id.equals(matchId)) {
                return false;
            }
            ending = true;
            if (closingSince == null) {
                closingSince = Instant.now();
            }
            for (Seat s : seats) {
                if (s.session != null) {
                    sessions.add(s.session);
                }
            }
        }
        for (WebGuiGame s : sessions) {
            WebEdt.invokeLater(s::endForHost);
        }
        return true;
    }

    JsonObject status() {
        synchronized (lock) {
            JsonObject o = new JsonObject();
            o.addProperty("state", state.name().toLowerCase());
            if (matchId != null) {
                o.addProperty("matchId", matchId);
                o.addProperty("format", format);
                o.addProperty("startedAt", startedAt.toString());
                if (watchTicket != null) {
                    o.addProperty("watchTicket", watchTicket);
                }
                JsonArray arr = new JsonArray();
                for (Seat s : seats) {
                    JsonObject j = new JsonObject();
                    j.addProperty("index", s.index);
                    j.addProperty("kind", s.human ? "human" : "ai");
                    j.addProperty("name", s.name);
                    if (s.person != null) {
                        j.addProperty("person", s.person);
                    }
                    j.addProperty("deck", s.deckName);
                    if (s.human) {
                        j.addProperty("connected", s.channel != null);
                        if (state == State.PLAYING && s.ticket != null) {
                            j.addProperty("ticket", s.ticket);
                        }
                    }
                    arr.add(j);
                }
                o.add("seats", arr);
            }
            if (result != null) {
                o.add("result", result);
            }
            return o;
        }
    }

    /** A milestone for every seat and the spectator. The card is one the table can already see. */
    private void milestones(JsonObject m) {
        List<WebGuiGame> to = new ArrayList<>();
        synchronized (lock) {
            for (Seat s : seats) {
                if (s.session != null) {
                    to.add(s.session);
                }
            }
            if (spectator != null) {
                to.add(spectator);
            }
        }
        for (WebGuiGame g : to) {
            g.deliver(m);
        }
    }

    /** The match is over: keep its result for GET /match, send it to resultsUrl and the match's replay to
     * replayUrl, and free the sessions. Once: a match closed without its game thread may still finish by itself. */
    private void finished(String id) {
        List<Seat> done;
        WebGuiGame watch;
        WebGuiGame recording;
        String url;
        String replays;
        JsonObject r;
        Instant start;
        Instant end;
        synchronized (lock) {
            if (state != State.PLAYING || !id.equals(matchId)) {
                return;
            }
            CardStatLog.setAnnouncer(null);
            done = seats;
            watch = spectator;
            recording = table;
            table = null;
            WebGuiGame any = done.stream().filter(s -> s.session != null).map(s -> s.session).findFirst().orElse(null);
            r = any == null ? new JsonObject() : any.outcome().deepCopy();
            r.addProperty("matchId", id);
            r.addProperty("status", abandoning ? "abandoned" : ending ? "ended" : !broken && r.has("gameOver") && r.get("gameOver").getAsBoolean() ? "finished" : "abandoned");
            r.remove("gameOver");
            if (broken && !ending) {
                r.addProperty("summary", "The game stopped after an error in the game server");
            }
            r.addProperty("startedAt", startedAt.toString());
            r.addProperty("endedAt", Instant.now().toString());
            // The tracker folds these. A replay's copy of the result drops them: they name every card in the deck.
            r.add("events", cardStats.events());
            result = r;
            state = State.FINISHED;
            currentMatch = null;
            finishedAt = Instant.now();
            handingOver = true;
            start = startedAt;
            end = finishedAt;
            url = resultsUrl;
            replays = replayUrl;
        }
        try {
            telemetry.ended(start, end, r.get("status").getAsString());
            // first: a replay too big to write must not keep the result here
            if (url != null) {
                JsonObject body = r.deepCopy();
                body.add("seats", status().get("seats"));
                results.send(url, body);
            }
            if (recording != null) {
                JsonObject replayResult = r.deepCopy();
                replayResult.remove("events");
                String last = null;
                try {
                    last = recording.snapshot();
                } catch (RuntimeException e) {
                    e.printStackTrace(); // a broken game's board may be half changed; the result still goes out
                }
                byte[] file = recording.recorder().finish(last, replayResult);
                System.out.println("Replay of match " + id + ": " + recording.recorder().lines() + " lines, " + file.length + " B");
                results.send(replays + "/" + id, file, "application/gzip");
                recording.dispose();
            }
            for (Seat s : done) {
                if (s.session != null) {
                    s.session.dispose();
                }
            }
            if (watch != null) {
                watch.dispose();
            }
        } finally {
            synchronized (lock) {
                handingOver = false;
            }
        }
    }

    // ---------------------------------------------------------------- saved boards (development)

    private List<Path> stateFiles() {
        Map<String, Path> found = new LinkedHashMap<>();
        // bench boards, then the web UI's own small fixtures (tools/states)
        for (Path dir : List.of(repoRoot.resolve("bench").resolve("states"), repoRoot.resolve("forge-gui-web").resolve("tools").resolve("states"))) {
            if (!Files.isDirectory(dir)) {
                continue;
            }
            try (Stream<Path> s = Files.list(dir)) {
                s.filter(Files::isRegularFile).sorted().forEach(p -> found.putIfAbsent(p.getFileName().toString(), p));
            } catch (Exception e) {
                e.printStackTrace();
            }
        }
        Path extra = repoRoot.resolve("bench").resolve("token-pod-turn12.txt");
        if (Files.isRegularFile(extra)) {
            found.putIfAbsent(extra.getFileName().toString(), extra);
        }
        return new ArrayList<>(found.values());
    }

    private Path stateFile(String name) {
        for (Path p : stateFiles()) {
            if (p.getFileName().toString().equals(name)) {
                return p;
            }
        }
        throw new Refused(400, "Unknown state " + name);
    }

    private String readState(String name) {
        try {
            return Files.readString(stateFile(name));
        } catch (java.io.IOException e) {
            throw new Refused(400, "Can't read state " + name);
        }
    }

    private static GameState parseState(String name, String text) {
        GameState gs = new GameState();
        try {
            gs.parse(List.of(text.split("\\r?\\n")));
        } catch (Exception e) {
            throw new Refused(400, "Can't read state " + name + ": " + e.getMessage());
        }
        return gs;
    }

    static String str(JsonObject o, String key, String dflt) {
        JsonElement e = o.get(key);
        return e != null && e.isJsonPrimitive() ? e.getAsString() : dflt;
    }
}
