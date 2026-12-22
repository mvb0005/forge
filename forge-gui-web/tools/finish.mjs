// How the game tools end: the match is over on the server (so the next tool isn't refused), and the exit code says
// whether the checks passed.

/**
 * Headers for a control API call. Connection: close, because the server closes after each answer without saying so,
 * and node's fetch then fails about one call in five on the connection it kept.
 */
export function controlHeaders() {
  const secret = process.env.FORGE_CONTROL_SECRET;
  return { "Content-Type": "application/json", Connection: "close", ...(secret ? { Authorization: `Bearer ${secret}` } : {}) };
}

/** Ends the match and waits until the server says it is over (DELETE only asks for it). True once it is. */
export async function endMatch(controlPort, matchId, ms = 20000) {
  const headers = controlHeaders();
  const base = `http://127.0.0.1:${controlPort}/match`;
  let problem = "";
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) {
    try {
      const st = await (await fetch(base, { headers })).json();
      if (st.matchId !== matchId || st.state !== "playing") return true;
      await (await fetch(`${base}/${matchId}`, { method: "DELETE", headers })).text();
    } catch (e) {
      problem = `: ${e.cause?.message ?? e.message}`;
    }
  }
  console.log(`match ${matchId} is still running${problem}`);
  return false;
}

/**
 * Exits with this code once the open sockets have closed; `await` it to stop there. process.exit() right after a fetch or a WebSocket aborts
 * node on Windows (libuv "UV_HANDLE_CLOSING", exit 127), so it's only the fallback.
 */
export function exit(code) {
  process.once("beforeExit", () => process.exit(code));
  setTimeout(() => process.exit(code), 5000).unref();
  return new Promise(() => {});
}

/** A tool that throws still ends its match, closes its sockets and fails. */
export function onCrash(cleanUp) {
  process.on("uncaughtException", async (e) => {
    console.log("FAIL the tool threw:", e.stack ?? e);
    await cleanUp();
    exit(1);
  });
}
