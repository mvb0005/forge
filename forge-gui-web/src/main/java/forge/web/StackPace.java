package forge.web;

import java.util.function.LongConsumer;

/**
 * How long a seat that is passed for looks at each stack item. The engine pauses 0.4 s before every pass it makes for
 * you with something on the stack, so the table can be read; over a big stack that is most of the wait. So the first
 * few items in a row keep the engine's pause, and the ones after take a short one of ours. The row starts again when
 * the seat is asked, the stack empties, or someone casts or activates something. Game thread only.
 */
final class StackPace {
    /** Passes in a row that keep the engine's pause. */
    static final int FULL = 3;
    /** The pause after those. Longer than the state flush interval (33 ms), or items would go by unsent. */
    static final long SHORT_MS = 100;

    /** Pauses the game thread; tests put their own here. */
    LongConsumer pause = ms -> {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException e) {
            e.printStackTrace(); // go on, as the engine's own pause does
        }
    };
    private int row; // items passed on without asking, in a row
    private boolean deciding; // the seat has priority with something on the stack, and hasn't passed silently yet

    /** The seat gets priority, before the engine decides whether to ask: true when the engine shouldn't pause. */
    boolean priority(boolean stackEmpty) {
        if (deciding) { // still deciding from last time: it was asked then
            row = 0;
        }
        deciding = !stackEmpty;
        return row >= FULL;
    }

    /** The engine passed for the seat without asking, after its own pause if it made one. */
    void passed() {
        if (!deciding) {
            return;
        }
        deciding = false;
        if (row >= FULL) {
            pause.accept(SHORT_MS);
        } else {
            row++;
        }
    }

    /** The stack is empty, there is something new to look at, or the game was rewound. */
    void restart() {
        row = 0;
        deciding = false;
    }
}
