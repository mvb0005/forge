package forge.web;

import com.google.gson.JsonObject;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Posts a finished match's result, and its replay, to the URLs its spec named (the tracker), with the control
 * secret, so the tracker can tell they came from here. Tries until the tracker takes them: a table holds the only
 * copy of its replay, and doesn't exit while {@link #undelivered} (MatchHost.oneMatch). The tracker treats a result
 * as idempotent by matchId, and a second replay replaces the first.
 */
final class ResultsSender {
    /**
     * When to stop trying, so that a table can't stay for good (it asks for 1.5 GiB). A day outlasts a night with the
     * tracker down, and no new tables start in that time: only the tracker makes them.
     */
    private static final Duration GIVE_UP = Duration.ofHours(24);
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
    private final AtomicInteger undelivered = new AtomicInteger();
    private final AtomicBoolean saidWrongSecret = new AtomicBoolean();
    private final String secret;
    private final Duration firstWait;
    private final Duration maxWait;
    private final Duration giveUp;

    ResultsSender(String secret) {
        this(secret, Duration.ofSeconds(2), Duration.ofSeconds(60), GIVE_UP);
    }

    ResultsSender(String secret, Duration firstWait, Duration maxWait, Duration giveUp) {
        this.secret = secret;
        this.firstWait = firstWait;
        this.maxWait = maxWait;
        this.giveUp = giveUp;
    }

    /** Whether something is still on its way: not taken, not refused for good, not given up on. */
    boolean undelivered() {
        return undelivered.get() > 0;
    }

    void send(String url, JsonObject result) {
        send(url, result.toString().getBytes(StandardCharsets.UTF_8), "application/json");
    }

    void send(String url, byte[] body, String contentType) {
        undelivered.incrementAndGet();
        Thread t = new Thread(() -> {
            try {
                post(url, body, contentType);
            } finally {
                undelivered.decrementAndGet();
            }
        }, "results");
        t.setDaemon(true);
        t.start();
    }

    private void post(String url, byte[] body, String contentType) {
        long started = System.nanoTime(); // not the clock: that jumps when the machine wakes up
        Duration wait = firstWait;
        for (int tries = 1; ; tries++) {
            try {
                HttpRequest.Builder req = HttpRequest.newBuilder(URI.create(url))
                        .timeout(Duration.ofSeconds(30))
                        .header("Content-Type", contentType)
                        .POST(HttpRequest.BodyPublishers.ofByteArray(body));
                if (secret != null) {
                    req.header("Authorization", "Bearer " + secret);
                }
                int status = http.send(req.build(), HttpResponse.BodyHandlers.discarding()).statusCode();
                if (status / 100 == 2) {
                    System.out.println("POST " + url + ": delivered, " + body.length + " B" + (tries > 1 ? ", try " + tries : ""));
                    return;
                }
                if (status != 401) {
                    System.err.println("POST " + url + ": HTTP " + status);
                } else if (saidWrongSecret.compareAndSet(false, true)) {
                    System.err.println("The tracker refuses this table's control secret (HTTP 401): was it changed since the table started?"
                            + " This table keeps its result and replay and tries again for " + giveUp.toHours()
                            + " hours (forge-gui-web/README.md, \"A table that won't close\")");
                }
                if (status == 400) { // the tracker read it and won't have it: it never will
                    System.err.println("Refused, not sent again: " + url);
                    return;
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            } catch (Throwable e) { // out of memory too: the next try may have room
                System.err.println("POST " + url + ": " + e);
            }
            if (System.nanoTime() - started >= giveUp.toNanos()) {
                System.err.println("Gave up sending to " + url + " after " + tries + " tries");
                return;
            }
            try {
                Thread.sleep(wait.toMillis());
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
            wait = wait.multipliedBy(2);
            if (wait.compareTo(maxWait) > 0) {
                wait = maxWait;
            }
        }
    }
}
