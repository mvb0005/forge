package forge.web;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import forge.ImageKeys;
import forge.StaticData;
import forge.card.CardEdition;
import forge.item.PaperCard;
import forge.localinstance.properties.ForgeConstants;
import forge.util.ImageUtil;
import io.netty.bootstrap.ServerBootstrap;
import io.netty.buffer.Unpooled;
import io.netty.channel.Channel;
import io.netty.channel.ChannelFutureListener;
import io.netty.channel.ChannelHandlerContext;
import io.netty.channel.ChannelInboundHandlerAdapter;
import io.netty.channel.ChannelInitializer;
import io.netty.channel.EventLoopGroup;
import io.netty.channel.SimpleChannelInboundHandler;
import io.netty.channel.nio.NioEventLoopGroup;
import io.netty.channel.socket.SocketChannel;
import io.netty.channel.socket.nio.NioServerSocketChannel;
import io.netty.handler.codec.http.DefaultFullHttpResponse;
import io.netty.handler.codec.http.FullHttpRequest;
import io.netty.handler.codec.http.FullHttpResponse;
import io.netty.handler.codec.http.HttpHeaderNames;
import io.netty.handler.codec.http.HttpMethod;
import io.netty.handler.codec.http.HttpObjectAggregator;
import io.netty.handler.codec.http.HttpResponseStatus;
import io.netty.handler.codec.http.HttpServerCodec;
import io.netty.handler.codec.http.HttpUtil;
import io.netty.handler.codec.http.HttpVersion;
import io.netty.handler.codec.http.websocketx.CloseWebSocketFrame;
import io.netty.handler.codec.http.websocketx.TextWebSocketFrame;
import io.netty.handler.codec.http.websocketx.WebSocketFrameAggregator;
import io.netty.handler.codec.http.websocketx.WebSocketServerProtocolHandler;
import io.netty.handler.codec.http.websocketx.extensions.compression.WebSocketServerCompressionHandler;
import io.netty.util.AttributeKey;

import java.io.File;
import java.io.IOException;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Netty HTTP server for players: the table page, its /ws WebSocket and card images. */
public final class WebServer {
    private static final String IMG_PREFIX = "/img/card/";
    private static final AttributeKey<String> TICKET_ATTR = AttributeKey.valueOf("forgeTicket");
    private static final AttributeKey<String> TABLE_ATTR = AttributeKey.valueOf("forgeTable");
    private static final AttributeKey<Integer> CLOSE_ATTR = AttributeKey.valueOf("forgeCloseCode");
    /** What a client may send in one frame, as it's sent. Unpacked it can be a thousand times that, which Netty doesn't limit. */
    private static final int MAX_FRAME = 1 << 15;
    private static final Pattern TABLE_PATH = Pattern.compile("/([0-9a-f]{16})(/.*)?");

    private final int port;
    private final Path uiDir;
    private final MatchHost host;
    /** Where the table is mounted publicly (the tunnel routes it here), e.g. /play/table. Root works too. */
    private final String prefix;
    private EventLoopGroup boss;
    private EventLoopGroup workers;
    private Channel serverChannel;

    public WebServer(int port, Path uiDir, MatchHost host, String prefix) {
        this.port = port;
        this.uiDir = uiDir == null ? null : uiDir.toAbsolutePath().normalize();
        this.host = host;
        this.prefix = prefix == null || prefix.equals("/") ? "" : prefix.replaceAll("/+$", "");
    }

    public void start() throws InterruptedException {
        start("127.0.0.1");
    }

    public void start(String host) throws InterruptedException {
        boss = new NioEventLoopGroup(1);
        workers = new NioEventLoopGroup(2);
        ServerBootstrap b = new ServerBootstrap()
                .group(boss, workers)
                .channel(NioServerSocketChannel.class)
                .childHandler(new ChannelInitializer<SocketChannel>() {
                    @Override
                    protected void initChannel(SocketChannel ch) {
                        ch.pipeline().addLast(new HttpServerCodec());
                        ch.pipeline().addLast(new HttpObjectAggregator(1 << 20));
                        ch.pipeline().addLast(new MountPrefix());
                        ch.pipeline().addLast(new CloseCode());
                        // One window for the whole connection: a state is mostly like the ones before it.
                        ch.pipeline().addLast(new WebSocketServerCompressionHandler());
                        ch.pipeline().addLast(new WebSocketServerProtocolHandler("/ws", null, true, MAX_FRAME));
                        ch.pipeline().addLast(new WebSocketFrameAggregator(1 << 22));
                        ch.pipeline().addLast(new SocketHandler());
                        ch.pipeline().addLast(new HttpHandler());
                    }
                });
        serverChannel = b.bind(host, port).sync().channel();
    }

    public void awaitClose() throws InterruptedException {
        try {
            serverChannel.closeFuture().sync();
        } finally {
            boss.shutdownGracefully();
            workers.shutdownGracefully();
        }
    }

    /** The prefix and its subpaths are the same app as /. The bare prefix redirects so relative URLs keep it. */
    private final class MountPrefix extends ChannelInboundHandlerAdapter {
        @Override
        public void channelRead(ChannelHandlerContext ctx, Object msg) throws Exception {
            if (!(msg instanceof FullHttpRequest req)) {
                ctx.fireChannelRead(msg);
                return;
            }
            String uri = req.uri();
            int q = uri.indexOf('?');
            String path = q >= 0 ? uri.substring(0, q) : uri;
            String query = q >= 0 ? uri.substring(q) : "";
            if (!prefix.isEmpty() && prefix.equals(path)) {
                redirect(ctx, req, prefix + "/" + query);
                return;
            }
            String original = path;
            if (!prefix.isEmpty() && path.startsWith(prefix + "/")) {
                path = path.substring(prefix.length());
            }
            // The table's match id (/play/table/<id>/): the same app, but the socket only admits that match's seats.
            String table = null;
            Matcher m = TABLE_PATH.matcher(path);
            if (m.matches()) {
                if (m.group(2) == null) {
                    redirect(ctx, req, original + "/" + query);
                    return;
                }
                table = m.group(1);
                path = m.group(2);
            }
            if ("/ws".equals(path)) {
                // Netty matches the handshake path exactly, so the ticket cannot stay on the URI.
                ctx.channel().attr(TICKET_ATTR).set(ticketQuery(uri));
                ctx.channel().attr(TABLE_ATTR).set(table);
                req.setUri("/ws");
            } else if (!path.equals(original)) {
                req.setUri(path + query);
            }
            ctx.fireChannelRead(msg);
        }

        private void redirect(ChannelHandlerContext ctx, FullHttpRequest req, String location) {
            FullHttpResponse res = new DefaultFullHttpResponse(HttpVersion.HTTP_1_1, HttpResponseStatus.FOUND);
            res.headers().set(HttpHeaderNames.LOCATION, location);
            HttpUtil.setContentLength(res, 0);
            ctx.writeAndFlush(res).addListener(ChannelFutureListener.CLOSE);
            req.release();
        }
    }

    /** The seat ticket from the websocket query, or null. */
    private static String ticketQuery(String uri) {
        int q = uri == null ? -1 : uri.indexOf('?');
        if (q < 0) {
            return null;
        }
        for (String part : uri.substring(q + 1).split("&")) {
            if (!part.startsWith("ticket=")) {
                continue;
            }
            String value = URLDecoder.decode(part.substring("ticket=".length()), StandardCharsets.UTF_8);
            return value.matches("[0-9a-f]{32}") ? value : null;
        }
        return null;
    }

    /** Notes the browser's close code on its way to the protocol handler, which answers it and passes nothing on. */
    private static final class CloseCode extends ChannelInboundHandlerAdapter {
        @Override
        public void channelRead(ChannelHandlerContext ctx, Object msg) throws Exception {
            if (msg instanceof CloseWebSocketFrame close) {
                ctx.channel().attr(CLOSE_ATTR).setIfAbsent(close.statusCode());
            }
            super.channelRead(ctx, msg);
        }
    }

    private static final class NettyClient implements ClientChannel {
        private final Channel ch;

        NettyClient(Channel ch) {
            this.ch = ch;
        }

        @Override
        public void send(JsonObject message) {
            if (ch.isActive()) {
                ch.writeAndFlush(new TextWebSocketFrame(message.toString()));
            }
        }

        @Override
        public void close(int code, String reason) {
            if (ch.isActive()) {
                ch.attr(CLOSE_ATTR).setIfAbsent(code);
                ch.writeAndFlush(new CloseWebSocketFrame(code, reason)).addListener(ChannelFutureListener.CLOSE);
            }
        }

        @Override
        public int closeCode() {
            Integer code = ch.attr(CLOSE_ATTR).get();
            return code == null ? 0 : Math.max(0, code); // -1: a close frame with no code in it
        }
    }

    private final class SocketHandler extends SimpleChannelInboundHandler<TextWebSocketFrame> {
        private NettyClient client;

        @Override
        public void userEventTriggered(ChannelHandlerContext ctx, Object evt) throws Exception {
            if (evt instanceof WebSocketServerProtocolHandler.HandshakeComplete hs) {
                client = new NettyClient(ctx.channel());
                host.onConnect(client, ctx.channel().attr(TICKET_ATTR).get(), ctx.channel().attr(TABLE_ATTR).get());
            } else {
                super.userEventTriggered(ctx, evt);
            }
        }

        @Override
        protected void channelRead0(ChannelHandlerContext ctx, TextWebSocketFrame frame) {
            JsonObject msg;
            try {
                msg = JsonParser.parseString(frame.text()).getAsJsonObject();
            } catch (Exception e) {
                JsonObject err = new JsonObject();
                err.addProperty("t", "error");
                err.addProperty("message", "Bad JSON: " + e.getMessage());
                client.send(err);
                return;
            }
            host.onMessage(client, msg);
        }

        @Override
        public void channelInactive(ChannelHandlerContext ctx) throws Exception {
            if (client != null) {
                host.onDisconnect(client);
            }
            super.channelInactive(ctx);
        }

        @Override
        public void exceptionCaught(ChannelHandlerContext ctx, Throwable cause) {
            if (!(cause instanceof IOException)) {
                System.err.println("WebSocket error: " + cause);
            }
            ctx.close();
        }
    }

    private final class HttpHandler extends SimpleChannelInboundHandler<FullHttpRequest> {
        @Override
        protected void channelRead0(ChannelHandlerContext ctx, FullHttpRequest req) {
            if (req.method() != HttpMethod.GET && req.method() != HttpMethod.HEAD) {
                respond(ctx, req, status(HttpResponseStatus.METHOD_NOT_ALLOWED));
                return;
            }
            String path = req.uri();
            int q = path.indexOf('?');
            if (q >= 0) {
                path = path.substring(0, q);
            }
            FullHttpResponse res;
            try {
                if (path.startsWith(IMG_PREFIX)) {
                    res = cardImage(URLDecoder.decode(path.substring(IMG_PREFIX.length()), StandardCharsets.UTF_8));
                } else {
                    res = staticFile(URLDecoder.decode(path, StandardCharsets.UTF_8));
                }
            } catch (Exception e) {
                res = status(HttpResponseStatus.INTERNAL_SERVER_ERROR);
            }
            respond(ctx, req, res);
        }

        @Override
        public void exceptionCaught(ChannelHandlerContext ctx, Throwable cause) {
            ctx.close();
        }
    }

    private static void respond(ChannelHandlerContext ctx, FullHttpRequest req, FullHttpResponse res) {
        HttpUtil.setContentLength(res, res.content().readableBytes());
        boolean keepAlive = HttpUtil.isKeepAlive(req);
        if (keepAlive) {
            HttpUtil.setKeepAlive(res, true);
        }
        if (req.method() == HttpMethod.HEAD) {
            res.content().clear();
        }
        var f = ctx.writeAndFlush(res);
        if (!keepAlive) {
            f.addListener(ChannelFutureListener.CLOSE);
        }
    }

    private static FullHttpResponse status(HttpResponseStatus s) {
        FullHttpResponse res = new DefaultFullHttpResponse(HttpVersion.HTTP_1_1, s,
                Unpooled.copiedBuffer(s.toString(), StandardCharsets.UTF_8));
        res.headers().set(HttpHeaderNames.CONTENT_TYPE, "text/plain; charset=utf-8");
        return res;
    }

    private static FullHttpResponse file(Path p, String cacheControl) throws IOException {
        FullHttpResponse res = new DefaultFullHttpResponse(HttpVersion.HTTP_1_1, HttpResponseStatus.OK,
                Unpooled.wrappedBuffer(Files.readAllBytes(p)));
        res.headers().set(HttpHeaderNames.CONTENT_TYPE, contentType(p.getFileName().toString()));
        if (cacheControl != null) {
            res.headers().set(HttpHeaderNames.CACHE_CONTROL, cacheControl);
        }
        return res;
    }

    private FullHttpResponse cardImage(String key) throws IOException {
        File f = resolveImage(key);
        if (f != null && f.isFile()) {
            return file(f.toPath(), "max-age=86400");
        }
        String url = scryfallUrl(key);
        if (url == null) {
            return status(HttpResponseStatus.NOT_FOUND);
        }
        FullHttpResponse res = new DefaultFullHttpResponse(HttpVersion.HTTP_1_1, HttpResponseStatus.FOUND, Unpooled.EMPTY_BUFFER);
        res.headers().set(HttpHeaderNames.LOCATION, url);
        res.headers().set(HttpHeaderNames.CACHE_CONTROL, "max-age=86400");
        return res;
    }

    private FullHttpResponse staticFile(String path) throws IOException {
        if (uiDir == null) {
            return status(HttpResponseStatus.NOT_FOUND);
        }
        String rel = path.startsWith("/") ? path.substring(1) : path;
        Path p = uiDir.resolve(rel.isEmpty() ? "index.html" : rel).normalize();
        if (!p.startsWith(uiDir)) {
            return status(HttpResponseStatus.FORBIDDEN);
        }
        if (Files.isRegularFile(p)) {
            return file(p, p.getFileName().toString().equals("index.html") ? "no-cache" : null);
        }
        String last = p.getFileName() == null ? "" : p.getFileName().toString();
        Path index = uiDir.resolve("index.html");
        if (!last.contains(".") && Files.isRegularFile(index)) {
            return file(index, "no-cache");
        }
        return status(HttpResponseStatus.NOT_FOUND);
    }

    private static String contentType(String name) {
        String n = name.toLowerCase();
        if (n.endsWith(".jpg") || n.endsWith(".jpeg")) { return "image/jpeg"; }
        if (n.endsWith(".png")) { return "image/png"; }
        if (n.endsWith(".webp")) { return "image/webp"; }
        if (n.endsWith(".svg")) { return "image/svg+xml"; }
        if (n.endsWith(".html")) { return "text/html; charset=utf-8"; }
        if (n.endsWith(".js") || n.endsWith(".mjs")) { return "text/javascript; charset=utf-8"; }
        if (n.endsWith(".css")) { return "text/css; charset=utf-8"; }
        if (n.endsWith(".json") || n.endsWith(".map")) { return "application/json"; }
        if (n.endsWith(".woff2")) { return "font/woff2"; }
        if (n.endsWith(".ico")) { return "image/x-icon"; }
        return "application/octet-stream";
    }

    private static final String[][] FACES = {
            {ImageKeys.BACKFACE_POSTFIX, "back"},
            {ImageKeys.SPECFACE_W, "white"}, {ImageKeys.SPECFACE_U, "blue"}, {ImageKeys.SPECFACE_B, "black"},
            {ImageKeys.SPECFACE_R, "red"}, {ImageKeys.SPECFACE_G, "green"},
    };

    private record FaceKey(String key, String face) {
        static FaceKey of(String key) {
            for (String[] f : FACES) {
                if (key.endsWith(f[0])) {
                    return new FaceKey(key.substring(0, key.length() - f[0].length()), f[1]);
                }
            }
            return new FaceKey(key, "");
        }
    }

    // ImageKeys keeps unsynchronized caches, and requests arrive on several I/O threads
    static synchronized File resolveImage(String key) {
        if (key == null || key.isEmpty()) {
            return null;
        }
        FaceKey fk = FaceKey.of(key);
        if (fk.key().startsWith(ImageKeys.CARD_PREFIX)) {
            PaperCard pc = ImageUtil.getPaperCardFromImageKey(fk.key());
            if (pc == null) {
                return null;
            }
            String rel = switch (fk.face()) {
                case "" -> pc.getCardImageKey();
                case "back" -> pc.getCardAltImageKey();
                default -> ImageUtil.getImageKey(pc, fk.face(), true);
            };
            return rel == null || rel.isEmpty() ? null : ImageKeys.getImageFile(rel);
        }
        return ImageKeys.getImageFile(key);
    }

    static String scryfallUrl(PaperCard pc, String face) {
        if (pc == null || pc.getRules().isCustom()) {
            return null;
        }
        CardEdition ed = StaticData.instance().getEditions().get(pc.getEdition());
        if (ed == null) {
            return null;
        }
        return ForgeConstants.URL_PIC_SCRYFALL_DOWNLOAD
                + ImageUtil.getScryfallDownloadUrl(pc, face, ed.getScryfallCode(), "en", false);
    }

    static synchronized String scryfallUrl(String key) {
        try {
            FaceKey fk = FaceKey.of(key);
            if (fk.key().startsWith(ImageKeys.CARD_PREFIX)) {
                PaperCard pc = ImageUtil.getPaperCardFromImageKey(fk.key());
                return scryfallUrl(pc, fk.face());
            }
            if (fk.key().startsWith(ImageKeys.TOKEN_PREFIX)) {
                String[] parts = fk.key().substring(ImageKeys.TOKEN_PREFIX.length()).split("\\|");
                if (parts.length < 2) {
                    return null;
                }
                CardEdition ed = StaticData.instance().getEditions().get(parts[1]);
                if (ed == null || ed.getType() == CardEdition.Type.CUSTOM_SET) {
                    return null;
                }
                String cn = parts.length > 2 ? parts[2] : null;
                if (cn == null || cn.isEmpty()) {
                    var entries = ed.getTokens().get(parts[0]);
                    for (CardEdition.EditionEntry e : entries) {
                        if (e.collectorNumber() != null && !e.collectorNumber().isEmpty()) {
                            cn = e.collectorNumber();
                            break;
                        }
                    }
                }
                if (cn == null || cn.isEmpty()) {
                    return null;
                }
                return ForgeConstants.URL_PIC_SCRYFALL_DOWNLOAD
                        + ImageUtil.getScryfallTokenDownloadUrl(cn, ed.getTokensCode(), "en", fk.face());
            }
        } catch (Exception e) {
            return null;
        }
        return null;
    }
}
