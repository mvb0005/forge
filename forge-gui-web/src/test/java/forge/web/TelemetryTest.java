package forge.web;

import static org.testng.Assert.assertEquals;
import static org.testng.Assert.assertFalse;
import static org.testng.Assert.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.WebSocket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.List;
import java.util.Map;
import java.util.Queue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;
import java.util.function.Supplier;
import java.util.zip.GZIPInputStream;

import org.testng.annotations.BeforeClass;
import org.testng.annotations.BeforeMethod;
import org.testng.annotations.Test;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.sun.net.httpserver.HttpServer;

import forge.game.undo.GameHistory;
import forge.gui.GuiBase;
import forge.localinstance.properties.ForgePreferences.FPref;
import forge.model.FModel;

/** What telemetry prints, exactly, and that nothing a browser sends it gets anywhere else. */
public class TelemetryTest {
    private static final Path REPO = Path.of("..").toAbsolutePath().normalize();
    private static final String TICKET = "0123456789abcdef0123456789abcdef";
    private static final String BOARD = String.join("\n", "turn=3", "activeplayer=p0", "activephase=MAIN1",
            "p0life=20", "p0hand=Lightning Bolt", "p0library=Mountain;Mountain;Mountain", "p0battlefield=Mountain",
            "p1life=20", "p1hand=Giant Spider", "p1library=Island;Island;Island", "p1battlefield=Island");

    private final List<String> lines = new CopyOnWriteArrayList<>();
    private final Queue<Runnable> edt = new ArrayDeque<>();
    private long now;
    private Telemetry telemetry;

    @BeforeClass
    public void initModel() {
        GuiBase.setInterface(new WebMain.HeadlessGui(REPO.resolve("forge-gui") + File.separator));
        FModel.initialize(null, prefs -> {
            prefs.setPref(FPref.LOAD_CARD_SCRIPTS_LAZILY, true);
            prefs.setPref(FPref.UI_LANGUAGE, "en-US");
            prefs.setPref(FPref.UI_RECORD_REPLAYS, false);
            prefs.setPref(FPref.UI_MATCHES_PER_GAME, "1");
            return null;
        });
    }

    @BeforeMethod
    public void fresh() {
        lines.clear();
        edt.clear();
        now = 0;
        telemetry = new Telemetry(lines::add, () -> now, () -> 300L << 20, edt::add, null);
    }

    private static final class Browser implements ClientChannel {
        final List<String> sent = new CopyOnWriteArrayList<>();

        @Override
        public void send(JsonObject m) {
            sent.add(m.toString());
        }

        @Override
        public void close(int code, String reason) {
        }

        boolean got(String text) {
            return sent.stream().anyMatch(m -> m.contains(text));
        }

        JsonObject first(String type) {
            return sent.stream().map(m -> JsonParser.parseString(m).getAsJsonObject())
                    .filter(m -> m.get("t").getAsString().equals(type)).findFirst().orElseThrow();
        }
    }

    private Browser seated(int seat) {
        Browser b = new Browser();
        telemetry.opened(b, seat);
        lines.clear();
        return b;
    }

    private static JsonObject json(String s) {
        return JsonParser.parseString(s.replace('\'', '"')).getAsJsonObject();
    }

    private static JsonObject events(String... events) {
        return json("{'t':'telemetry','events':[" + String.join(",", events) + "]}");
    }

    private void send(Browser b, JsonObject m) {
        assertTrue(telemetry.received(b, m.get("t").getAsString(), m));
    }

    private void printed(String... expected) {
        assertEquals(lines, List.of(expected).stream().map(s -> s.replace('\'', '"')).toList());
        lines.clear();
    }

    private void seconds(int n) {
        now += TimeUnit.SECONDS.toNanos(n);
    }

    // ---------------------------------------------------------------- what browsers send

    @Test
    public void eachEventIsOneLineWithItsSeat() {
        Browser b = seated(2);
        send(b, events("{'ev':'fe.load','at_ms':1766700000000,'load_ms':812.4,'state_ms':1300,'build':'Bx12_a-9','w':1366,'h':768,'discord':false}"));
        printed("{'ev':'fe.load','msg':'fe.load','seat':2,'at_ms':1766700000000,'load_ms':812,'state_ms':1300,'build':'Bx12_a-9','w':1366,'h':768,'discord':false}");
        send(b, events("{'ev':'fe.ws_close','at_ms':1,'code':1006,'open_s':64,'hidden':true}", "{'ev':'fe.ws_open','at_ms':2,'down_s':3,'attempts':4}"));
        printed("{'ev':'fe.ws_close','msg':'fe.ws_close','seat':2,'at_ms':1,'code':1006,'open_s':64,'hidden':true}",
                "{'ev':'fe.ws_open','msg':'fe.ws_open','seat':2,'at_ms':2,'down_s':3,'attempts':4}");
        send(b, events("{'ev':'fe.min','at_ms':3,'clicks':9,'click_p50_ms':80,'click_p95_ms':700,'no_reply':0,'rtt_p95_ms':31,'long_ms':120}"));
        printed("{'ev':'fe.min','msg':'fe.min','seat':2,'at_ms':3,'clicks':9,'click_p50_ms':80,'click_p95_ms':700,'no_reply':0,'rtt_p95_ms':31,'long_ms':120}");
        send(b, events("{'ev':'fe.slow','at_ms':4,'ms':1800,'type':'selectCard','turn':7}", "{'ev':'fe.err','at_ms':5,'name':'TypeError','at':'index-Bx12_a.js:1:4821','build':'x1'}"));
        printed("{'ev':'fe.slow','msg':'fe.slow','seat':2,'at_ms':4,'ms':1800,'type':'selectCard','turn':7}",
                "{'ev':'fe.err','msg':'fe.err','seat':2,'at_ms':5,'name':'TypeError','at':'index-Bx12_a.js:1:4821','build':'x1'}");
        assertEquals(b.sent, List.of(), "telemetry is never answered");
    }

    @Test
    public void onlyKnownFieldsOfTheRightKindAreKept() {
        Browser b = seated(0);
        send(b, events("{'ev':'fe.ws_open','msg':'x','seat':3,'time':'now','ts':1,'chat':'hi','at_ms':'1','down_s':true,'attempts':{'a':1}}"));
        printed("{'ev':'fe.ws_open','msg':'fe.ws_open','seat':0}");
        send(b, events("{'ev':'fe.min','at_ms':1e300,'clicks':-5,'click_p50_ms':99999999999,'click_p95_ms':1e999,'no_reply':1e9,'rtt_p95_ms':null,'long_ms':NaN}"));
        printed("{'ev':'fe.min','msg':'fe.min','seat':0,'at_ms':4102444800000,'clicks':0,'click_p50_ms':3600000,'no_reply':100000}");
        send(b, events("{'ev':'fe.ws_close','code':70000,'open_s':1e12,'hidden':'yes'}"));
        printed("{'ev':'fe.ws_close','msg':'fe.ws_close','seat':0,'code':4999,'open_s':604800}");
    }

    @Test
    public void noTextOfAPlayersOwnIsPrinted() {
        Browser b = seated(0);
        for (String text : List.of(TICKET, "Bearer " + TICKET, "Giant Spider", "hello everyone", "https://x.test/play/table/1/?ticket=" + TICKET,
                TICKET + ".js:1:1", "a" + TICKET.toUpperCase() + ".js:1:1", "app.js?ticket=" + TICKET + ":1:1", "/src/app.js:1:1", "x".repeat(5) + "\\n{}", "Giant Spider Error")) {
            send(b, events("{'ev':'fe.load','build':'" + text + "'}", "{'ev':'fe.slow','type':'" + text + "'}",
                    "{'ev':'fe.err','name':'" + text + "','at':'" + text + "','build':'" + text + "'}"));
            printed("{'ev':'fe.load','msg':'fe.load','seat':0}", "{'ev':'fe.slow','msg':'fe.slow','seat':0,'type':'other'}",
                    "{'ev':'fe.err','msg':'fe.err','seat':0,'name':'other'}");
            seconds(60);
        }
        send(b, events("{'ev':'" + TICKET + "'}", "{'" + TICKET + "':1,'ev':'fe.err'}"));
        printed("{'ev':'fe.err','msg':'fe.err','seat':0}");
    }

    @Test
    public void aMalformedMessageIsTakenAndSaysNothing() {
        Browser b = seated(0);
        for (String m : List.of("{'t':'telemetry'}", "{'t':'telemetry','events':7}", "{'t':'telemetry','events':{'ev':'fe.min'}}", "{'t':'telemetry','events':[1,null,[],'fe.min',{},{'ev':3},{'ev':['fe.min']}]}",
                "{'t':'ping'}", "{'t':'ping','id':'1'}", "{'t':'ping','id':-1}", "{'t':'ping','id':1.5}", "{'t':'ping','id':1e999}", "{'t':'ping','id':1e17}", "{'t':'ping','id':[1]}", "{'t':'ping','id':null}")) {
            send(b, json(m));
        }
        printed();
        assertEquals(b.sent, List.of());
    }

    @Test
    public void aSeatHasThirtyEventsAMinuteHoweverItConnects() {
        telemetry.started(Instant.EPOCH);
        edt.remove().run();
        Browser b = seated(0);
        String[] ten = new String[10];
        java.util.Arrays.fill(ten, "{'ev':'fe.ws_open'}");
        for (int i = 0; i < 4; i++) {
            send(b, events(ten));
        }
        assertEquals(lines.size(), 30);
        telemetry.closed(b);
        Browser again = seated(0);
        send(again, events(ten));
        assertEquals(lines, List.of(), "a new socket for the same seat is no new budget");
        Browser other = seated(1);
        send(other, events("{'ev':'fe.ws_open'}", "{'ev':'fe.spy'}"));
        assertEquals(lines.size(), 1);
        send(other, events("{'ev':'fe.err','name':'" + "x".repeat(5000) + "'}"));
        assertEquals(lines.size(), 1, "over 4 KB");
        seconds(60);
        lines.clear();
        send(again, events(ten));
        assertEquals(lines.size(), 10);
        lines.clear();
        telemetry.tick();
        assertEquals(json(lines.get(0)).get("dropped").getAsInt(), 10 + 10 + 1 + 1);
    }

    @Test
    public void aPingIsAnsweredThirtyTimesAMinute() {
        Browser b = seated(0);
        for (int i = 0; i < 40; i++) {
            send(b, json("{'t':'ping','id':" + i + ",'x':'" + TICKET + "'}"));
        }
        assertEquals(b.sent.size(), 30);
        assertEquals(b.sent.get(29), "{\"t\":\"pong\",\"id\":29}");
        send(b, events("{'ev':'fe.ws_open'}"));
        assertEquals(lines.size(), 1, "pings don't use up the events");
        seconds(60);
        send(b, json("{'t':'ping','id':9007199254740991}"));
        assertEquals(b.sent.get(30), "{\"t\":\"pong\",\"id\":9007199254740991}");
    }

    @Test
    public void aSocketWithoutASeatIsIgnored() {
        Browser b = new Browser();
        send(b, events("{'ev':'fe.ws_open'}"));
        send(b, json("{'t':'ping','id':1}"));
        telemetry.closed(b);
        printed();
        assertEquals(b.sent, List.of());
        assertFalse(telemetry.received(b, "ok", json("{'t':'ok'}")), "the game's own messages go on to the game");
    }

    // ---------------------------------------------------------------- what the server says itself

    @Test
    public void socketsAndTheMatch() {
        Browser b = new Browser();
        telemetry.opened(b, -1);
        telemetry.moved(b, 2);
        seconds(75);
        telemetry.closed(b);
        telemetry.closed(b);
        telemetry.started(Instant.parse("2026-12-26T10:00:00Z"));
        telemetry.ended(Instant.parse("2026-12-26T10:00:00Z"), Instant.parse("2026-12-26T11:00:00Z"), "finished");
        printed("{'ev':'tm.ws_open','msg':'tm.ws_open','seat':-1}",
                "{'ev':'tm.ws_close','msg':'tm.ws_close','seat':2,'open_s':75}",
                "{'ev':'tm.match','msg':'tm.match','start':'2026-12-26T10:00:00Z','status':'playing'}",
                "{'ev':'tm.match','msg':'tm.match','start':'2026-12-26T10:00:00Z','end':'2026-12-26T11:00:00Z','status':'finished'}");
        edt.forEach(Runnable::run);
        seconds(120);
        telemetry.tick();
        printed();
    }

    @Test
    public void aMinuteOfAMatch() {
        telemetry.started(Instant.EPOCH);
        seconds(8); // setting it up on WebEdt isn't lag
        edt.remove().run();
        seated(0);
        telemetry.flush(1_240_000, 6, 40);
        telemetry.flush(18_300_000, 6, 55);
        telemetry.flush(900_000, 7, 50);
        telemetry.state(700);
        telemetry.state(52_000);
        telemetry.state(90);
        telemetry.tick();
        now += 340_000_000;
        edt.remove().run();
        seconds(59);
        telemetry.tick();
        printed();
        edt.remove().run();
        seconds(1);
        telemetry.tick();
        printed("{'ev':'tm.table','msg':'tm.table','turn':7,'cards':55,'sockets':1,'flushes':3,'flush_p95_ms':18.3,'flush_max_ms':18.3,'state_max_b':52000,'heap_mb':300,'edt_lag_max_ms':340.0,'dropped':0"
                + ",'waits':0,'wait_p50_ms':0.0,'wait_p95_ms':0.0,'wait_max_ms':0.0,'wait_in_turn_max_ms':0.0,'statics_max_ms':0.0,'point_max_ms':0.0,'fold_max_ms':0.0}");
        edt.remove().run();
        seconds(60);
        telemetry.tick();
        printed("{'ev':'tm.table','msg':'tm.table','turn':7,'cards':55,'sockets':1,'flushes':0,'flush_p95_ms':0.0,'flush_max_ms':0.0,'state_max_b':0,'heap_mb':300,'edt_lag_max_ms':0.0,'dropped':0"
                + ",'waits':0,'wait_p50_ms':0.0,'wait_p95_ms':0.0,'wait_max_ms':0.0,'wait_in_turn_max_ms':0.0,'statics_max_ms':0.0,'point_max_ms':0.0,'fold_max_ms':0.0}");
    }

    @Test
    public void aRewindSaysWhereItsTimeWent() {
        telemetry.rewound(new GameHistory.Cost(new GameHistory.Point(410, 32, "MAIN1", 0, 0, 900), 209, 10, 1_200_000, 700_000,
                3_600_000_000L, 800_000_000L, 400_040_000L, 60_000_000L, 2_100_000_000L, 5_000_000L));
        printed("{'ev':'tm.rewind','msg':'tm.rewind','turn':32,'points':209,'undone':10,'objects':1200000,'known':700000,'waited_ms':3600.0,"
                + "'compose_ms':800.0,'restore_ms':400.0,'refresh_ms':60.0,'seed_ms':2100.0,'told_ms':5.0,'total_ms':3365.0}");
    }

    private static GameHistory.Taken taken(int folded, long capture, long squash, long fold) {
        return new GameHistory.Taken(new GameHistory.Point(410, 32, "MAIN1", 0, 0, 900), 40_000, folded, 150, 1_200_000, 131L << 20, 97L << 20,
                capture, squash, fold);
    }

    @Test
    public void aPointSaysWhereItsTimeWentWhenItFoldedOrWasSlow() {
        telemetry.pointTaken(taken(0, 400_000_000L, 1_000_000L, 0));
        printed();
        telemetry.pointTaken(taken(51, 200_000_000L, 0, 8_700_000_000L));
        printed("{'ev':'tm.point','msg':'tm.point','turn':32,'objects':40000,'folded':51,'kept':150,'oldest':1200000,'before_mb':131,'after_mb':97,"
                + "'capture_ms':200.0,'squash_ms':0.0,'fold_ms':8700.0,'total_ms':8900.0}");
        telemetry.pointTaken(taken(0, 900_000_000L, 100_000_000L, 0));
        printed("{'ev':'tm.point','msg':'tm.point','turn':32,'objects':40000,'folded':0,'kept':150,'oldest':1200000,'before_mb':131,'after_mb':97,"
                + "'capture_ms':900.0,'squash_ms':100.0,'fold_ms':0.0,'total_ms':1000.0}");
    }

    /** The minute's `tm.table`, once it is over. */
    private JsonObject table() {
        lines.clear();
        telemetry.tick();
        JsonObject o = json(lines.get(lines.size() - 1));
        assertEquals(o.get("ev").getAsString(), "tm.table");
        edt.forEach(Runnable::run);
        edt.clear();
        return o;
    }

    private static void waits(JsonObject table, int count, double p50, double p95, double max, double inTurn) {
        assertEquals(table.get("waits").getAsInt(), count);
        assertEquals(table.get("wait_p50_ms").getAsDouble(), p50);
        assertEquals(table.get("wait_p95_ms").getAsDouble(), p95);
        assertEquals(table.get("wait_max_ms").getAsDouble(), max);
        assertEquals(table.get("wait_in_turn_max_ms").getAsDouble(), inTurn);
    }

    private void playing() {
        telemetry.started(Instant.EPOCH);
        edt.remove().run();
    }

    private void millis(long n) {
        now += TimeUnit.MILLISECONDS.toNanos(n);
    }

    @Test
    public void aWaitIsTheGamesTimeBetweenTwoPrompts() {
        playing();
        Object p = telemetry.prompted(6); // the first one ends no wait
        seconds(20);
        telemetry.answered(p, 6);
        millis(100);
        p = telemetry.prompted(6);
        seconds(5);
        telemetry.answered(p, 6);
        millis(7_400);
        p = telemetry.prompted(6);
        telemetry.answered(p, 6);
        millis(12_000); // the bots' turns
        p = telemetry.prompted(10);
        seconds(20);
        waits(table(), 3, 7400.0, 12000.0, 12000.0, 7400.0);
        seconds(50);
        telemetry.answered(p, 10);
        seconds(10);
        waits(table(), 0, 0, 0, 0, 0);
        millis(500); // it began last minute, and counts in the one it ends in
        telemetry.prompted(10);
        seconds(60);
        waits(table(), 1, 10500.0, 10500.0, 10500.0, 10500.0);
    }

    @Test
    public void whileAnyPlayerIsAskedNobodyWaitsForTheGame() {
        playing();
        Object ann = telemetry.prompted(6);
        Object bob = telemetry.prompted(6);
        telemetry.answered(ann, 6);
        seconds(30); // bob is thinking
        ann = telemetry.prompted(6);
        telemetry.answered(bob, 6);
        seconds(20);
        telemetry.answered(ann, 6);
        millis(300);
        telemetry.prompted(6);
        seconds(10);
        waits(table(), 1, 300.0, 300.0, 300.0, 300.0);
    }

    @Test
    public void aNewMatchKnowsNoWaitOfTheLastOne() {
        playing();
        Object left = telemetry.prompted(6); // never answered while the match lasts
        telemetry.answered(telemetry.prompted(6), 6);
        telemetry.ended(Instant.EPOCH, Instant.EPOCH, "stopped");
        telemetry.started(Instant.EPOCH);
        Object p = telemetry.prompted(1); // before WebEdt gets to measuring
        edt.remove().run();
        telemetry.answered(left, 6);
        seconds(5);
        telemetry.answered(p, 1);
        millis(200);
        telemetry.prompted(1);
        seconds(60);
        waits(table(), 1, 200.0, 200.0, 200.0, 200.0);
    }

    @Test
    public void theLongestOfEachMinute() {
        playing();
        telemetry.staticsChecked(4_000_000);
        telemetry.staticsChecked(410_000_000);
        telemetry.staticsChecked(9_000_000);
        telemetry.pointTaken(taken(0, 300_000_000L, 40_000_000L, 1_000));
        telemetry.pointTaken(taken(51, 200_000_000L, 0, 8_700_000_000L));
        seconds(60);
        JsonObject o = table();
        assertEquals(o.get("statics_max_ms").getAsDouble(), 410.0);
        assertEquals(o.get("point_max_ms").getAsDouble(), 340.0);
        assertEquals(o.get("fold_max_ms").getAsDouble(), 8700.0);
        seconds(60);
        o = table();
        assertEquals(o.get("statics_max_ms").getAsDouble() + o.get("point_max_ms").getAsDouble() + o.get("fold_max_ms").getAsDouble(), 0.0);
    }

    @Test
    public void aPlayersThinkingIsNotLag() {
        telemetry.started(Instant.EPOCH);
        edt.remove().run();
        telemetry.tick();
        now += TimeUnit.MILLISECONDS.toNanos(40); // the click that opens the question was slow
        telemetry.asking(true);
        for (int i = 0; i < 50; i++) {
            seconds(1);
            telemetry.tick();
        }
        telemetry.asking(false);
        now += TimeUnit.MILLISECONDS.toNanos(15); // and so was what it did with the answer
        edt.remove().run();
        seconds(10);
        telemetry.tick();
        assertEquals(json(lines.get(lines.size() - 1)).get("edt_lag_max_ms").getAsDouble(), 40.0);
    }

    /** Real sockets: the browser's code, the server's own, and none when the connection just breaks. */
    @Test
    public void aClosedSocketSaysItsCode() throws Exception {
        MatchHost host = new MatchHost(REPO, new ResultsSender(null), telemetry);
        JsonObject spec = json("{'version':1}");
        spec.addProperty("stateText", String.join("\n", "turn=3", "activeplayer=p0", "activephase=MAIN1", "p0life=20", "p0hand=",
                "p0library=Mountain;Mountain", "p0battlefield=Mountain", "p1life=20", "p1hand=", "p1library=Island;Island", "p1battlefield=Island"));
        JsonObject started = host.start(spec);
        String ticket = started.getAsJsonArray("seats").get(0).getAsJsonObject().get("ticket").getAsString();
        int port;
        try (ServerSocket free = new ServerSocket(0)) {
            port = free.getLocalPort();
        }
        WebServer server = new WebServer(port, null, host, null);
        server.start();
        try {
            URI ws = URI.create("ws://127.0.0.1:" + port + "/ws?ticket=" + ticket);
            HttpClient http = HttpClient.newHttpClient();
            Supplier<WebSocket> connect = () -> http.newWebSocketBuilder().buildAsync(ws, new WebSocket.Listener() { }).join();
            connect.get().sendClose(4321, "bye").join();
            closedWith(4321);
            connect.get().abort();
            closedWith(null);
            WebSocket first = connect.get();
            until("the socket never opened", () -> lines.stream().anyMatch(l -> l.contains("tm.ws_open")));
            connect.get(); // the seat's new window: the server closes the first one
            closedWith(4001);
            first.abort();
        } finally {
            host.end(started.get("matchId").getAsString());
        }
    }

    private void closedWith(Integer code) throws Exception {
        until("the socket never closed", () -> lines.stream().anyMatch(l -> l.contains("tm.ws_close")));
        JsonObject o = json(lines.stream().filter(l -> l.contains("tm.ws_close")).findFirst().orElseThrow());
        assertEquals(o.has("code") ? (Integer) o.get("code").getAsInt() : null, code);
        lines.clear();
    }

    @Test
    public void aStuckEdtShowsWhileItIsStuck() {
        telemetry.started(Instant.EPOCH);
        edt.remove().run();
        telemetry.tick();
        for (int i = 0; i < 60; i++) {
            seconds(1);
            telemetry.tick();
        }
        assertEquals(edt.size(), 1, "one no-op waits, not sixty");
        assertEquals(json(lines.get(lines.size() - 1)).get("edt_lag_max_ms").getAsDouble(), 60_000.0);
    }

    // ---------------------------------------------------------------- on a real match

    private static void until(String what, BooleanSupplier done) throws InterruptedException {
        for (int i = 0; i < 1000 && !done.getAsBoolean(); i++) {
            Thread.sleep(20);
        }
        assertTrue(done.getAsBoolean(), what);
    }

    /** The replay is written line by line and never changed: with no line added, it is byte for byte what it was. */
    @Test
    public void pingsReachNeitherTheReplayNorAnyoneElse() throws Exception {
        Map<String, byte[]> posted = new ConcurrentHashMap<>();
        HttpServer tracker = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        tracker.createContext("/", x -> {
            posted.put(x.getRequestURI().getPath(), x.getRequestBody().readAllBytes());
            x.sendResponseHeaders(204, -1);
            x.close();
        });
        tracker.start();
        try {
            MatchHost host = new MatchHost(REPO, new ResultsSender(null), telemetry);
            JsonObject spec = new JsonObject();
            spec.addProperty("version", 1);
            spec.addProperty("stateText", BOARD);
            spec.addProperty("replayUrl", "http://127.0.0.1:" + tracker.getAddress().getPort() + "/replays");
            JsonObject started = host.start(spec);
            String id = started.get("matchId").getAsString();
            String ticket = started.getAsJsonArray("seats").get(0).getAsJsonObject().get("ticket").getAsString();
            String watch = started.get("watchTicket").getAsString();
            Browser seat = new Browser();
            Browser spectator = new Browser();
            Browser stranger = new Browser();
            host.onConnect(spectator, watch, null);
            host.onConnect(seat, ticket, null);
            host.onConnect(stranger, TICKET, null);
            until("the game never asked for priority", () -> seat.got("\"prompt\"") && seat.got("Priority"));
            assertTrue(seat.first("hello").getAsJsonArray("caps").toString().contains("\"telemetry\""));

            WebGuiGame table = recording(host);
            int[] still = {-1, 0};
            until("the table never settled", () -> {
                int n = table.recorder().lines() + seat.sent.size() + spectator.sent.size();
                still[1] = n == still[0] ? still[1] + 1 : 0;
                still[0] = n;
                return still[1] >= 25;
            });
            int recorded = table.recorder().lines();
            int toSeat = seat.sent.size();
            int toSpectator = spectator.sent.size();
            lines.clear();
            for (Browser b : List.of(seat, spectator, stranger)) {
                host.onMessage(b, json("{'t':'ping','id':77001}"));
                host.onMessage(b, json("{'t':'ping','id':'bad'}"));
                host.onMessage(b, events("{'ev':'fe.slow','ms':77002,'type':'" + ticket + "'}", "{'ev':'fe.spy'}"));
                host.onMessage(b, json("{'t':'telemetry','events':'" + "x".repeat(5000) + "'}"));
            }
            WebEdt.invokeAndWait(() -> { });
            Thread.sleep(300); // several flushes' time
            printed("{'ev':'fe.slow','msg':'fe.slow','seat':0,'ms':77002,'type':'other'}",
                    "{'ev':'fe.slow','msg':'fe.slow','seat':-1,'ms':77002,'type':'other'}");
            assertEquals(table.recorder().lines(), recorded, "nothing was added to the replay");
            assertEquals(seat.sent.subList(toSeat, seat.sent.size()), List.of("{\"t\":\"pong\",\"id\":77001}"));
            assertEquals(spectator.sent.subList(toSpectator, spectator.sent.size()), List.of("{\"t\":\"pong\",\"id\":77001}"));
            assertEquals(stranger.sent, List.of());

            Browser again = new Browser();
            host.onConnect(again, ticket, null);
            host.onDisconnect(seat); // replaced
            host.onDisconnect(spectator);
            host.onDisconnect(stranger);
            printed("{'ev':'tm.ws_open','msg':'tm.ws_open','seat':0}", "{'ev':'tm.ws_close','msg':'tm.ws_close','seat':0,'open_s':0}",
                    "{'ev':'tm.ws_close','msg':'tm.ws_close','seat':-1,'open_s':0}");

            assertTrue(host.end(id));
            until("the replay never came", () -> !posted.isEmpty());
            String replay = new String(new GZIPInputStream(new ByteArrayInputStream(posted.get("/replays/" + id))).readAllBytes(), StandardCharsets.UTF_8);
            for (String word : List.of("pong", "ping\"", "telemetry", "77001", "77002", "fe.slow")) {
                assertFalse(replay.contains(word), word + " in the replay");
            }
            JsonObject end = json(lines.get(lines.size() - 1));
            assertEquals(end.get("ev").getAsString(), "tm.match");
            assertEquals(end.get("status").getAsString(), "ended");
            for (String line : lines) {
                assertFalse(line.contains(ticket) || line.contains(watch) || line.contains("Giant Spider"), line);
            }
        } finally {
            tracker.stop(0);
        }
    }

    private static WebGuiGame recording(MatchHost host) throws Exception {
        var f = MatchHost.class.getDeclaredField("table");
        f.setAccessible(true);
        return (WebGuiGame) f.get(host);
    }

    @Test
    public void aGameGoesOnWhenTelemetryFails() throws Exception {
        Telemetry broken = new Telemetry(line -> {
            throw new IllegalStateException("a test");
        }, () -> {
            throw new IllegalStateException("a test");
        }, () -> 0, r -> {
            throw new IllegalStateException("a test");
        }, null) {
            @Override
            synchronized void flush(long tookNanos, int turn, int cards) {
                throw new IllegalStateException("a test");
            }

            @Override
            synchronized void state(int bytes) {
                throw new IllegalStateException("a test");
            }

            @Override
            void pointTaken(GameHistory.Taken c) {
                throw new IllegalStateException("a test");
            }

            @Override
            synchronized void staticsChecked(long tookNanos) {
                throw new IllegalStateException("a test");
            }

            @Override
            synchronized Object prompted(int turn) {
                throw new IllegalStateException("a test");
            }

            @Override
            synchronized void answered(Object prompt, int turn) {
                throw new IllegalStateException("a test");
            }
        };
        MatchHost host = new MatchHost(REPO, new ResultsSender(null), broken);
        JsonObject spec = new JsonObject();
        spec.addProperty("version", 1);
        spec.addProperty("stateText", BOARD);
        JsonObject started = host.start(spec);
        JsonArray seats = started.getAsJsonArray("seats");
        Browser b = new Browser();
        host.onConnect(b, seats.get(0).getAsJsonObject().get("ticket").getAsString(), null);
        until("the game never asked for priority", () -> b.got("Priority"));
        host.onMessage(b, json("{'t':'ping','id':1}"));
        host.onMessage(b, events("{'ev':'fe.ws_open'}"));
        broken.tick();
        int before = b.sent.size();
        host.onMessage(b, json("{'t':'ok'}"));
        until("the game stopped", () -> b.sent.size() > before);
        host.onDisconnect(b);
        assertTrue(host.end(started.get("matchId").getAsString()));
        until("the match never ended", () -> host.status().get("state").getAsString().equals("finished"));
    }
}
