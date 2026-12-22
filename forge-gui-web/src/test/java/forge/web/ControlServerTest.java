package forge.web;

import static org.testng.Assert.assertTrue;

import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;

import org.testng.annotations.Test;

/** The control API's HTTP, over a real socket. */
public class ControlServerTest {
    private static String get(int port, String path) throws Exception {
        try (Socket s = new Socket("127.0.0.1", port)) {
            s.setSoTimeout(10_000);
            s.getOutputStream().write(("GET " + path + " HTTP/1.1\r\nHost: x\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
            return new String(s.getInputStream().readAllBytes(), StandardCharsets.UTF_8); // to the end: the server closes
        }
    }

    @Test
    public void everyAnswerSaysTheConnectionCloses() throws Exception {
        int port;
        try (ServerSocket free = new ServerSocket(0)) {
            port = free.getLocalPort();
        }
        new ControlServer(port, null, "secret").start("127.0.0.1");
        String ok = get(port, "/healthz");
        assertTrue(ok.startsWith("HTTP/1.1 200"), ok);
        assertTrue(ok.toLowerCase().contains("\r\nconnection: close\r\n"), ok);
        String refused = get(port, "/match");
        assertTrue(refused.startsWith("HTTP/1.1 401"), refused);
        assertTrue(refused.toLowerCase().contains("\r\nconnection: close\r\n"), refused);
    }
}
