package com.resolver.client;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.TimeUnit;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;

// WebView WebSockets cannot set Access, ngrok or hosted-server headers.
@CapacitorPlugin(name = "ComfySocket")
public class ComfySocketPlugin extends Plugin {
    private final OkHttpClient client = new OkHttpClient.Builder()
        .followRedirects(false).followSslRedirects(false)
        .pingInterval(25, TimeUnit.SECONDS).build();
    private WebSocket active;
    private String activeId;

    @PluginMethod
    public synchronized void open(PluginCall call) {
        String id = call.getString("id", "");
        String url = call.getString("url", "");
        if (id.isEmpty() || !url.startsWith("wss://")) {
            call.reject("Expected a secure ComfyUI socket");
            return;
        }
        try {
            Request.Builder request = new Request.Builder().url(url);
            JSObject headers = call.getObject("headers", new JSObject());
            for (String name : new String[]{"CF-Access-Client-Id", "CF-Access-Client-Secret",
                    "Authorization", "X-API-Key", "ngrok-skip-browser-warning"}) {
                if (headers.has(name)) request.header(name, headers.getString(name, ""));
            }
            disconnect();
            activeId = id;
            active = client.newWebSocket(request.build(), new WebSocketListener() {
                @Override public void onOpen(WebSocket ws, Response response) {
                    emit(ws, "open", "");
                }
                @Override public void onMessage(WebSocket ws, String text) {
                    emit(ws, "text", text);
                }
                @Override public void onMessage(WebSocket ws, ByteString bytes) {
                    if (bytes.size() > 8 && bytes.size() <= 8 * 1024 * 1024 && bytes.getByte(3) == 1)
                        emit(ws, "preview", bytes.base64());
                }
                @Override public void onClosing(WebSocket ws, int code, String reason) {
                    ws.close(1000, null);
                    emit(ws, "close", "");
                }
                @Override public void onFailure(WebSocket ws, Throwable error, Response response) {
                    emit(ws, "close", "");
                }
            });
            call.resolve();
        } catch (IllegalArgumentException e) {
            call.reject("Invalid ComfyUI socket address or headers");
        }
    }

    private synchronized void emit(WebSocket ws, String type, String data) {
        if (ws != active) return;
        JSObject event = new JSObject();
        event.put("id", activeId);
        event.put("type", type);
        event.put("data", data);
        if ("close".equals(type)) active = null;
        notifyListeners("socket", event);
    }

    @PluginMethod
    public synchronized void close(PluginCall call) {
        if (call.getString("id", "").equals(activeId)) disconnect();
        call.resolve();
    }

    private synchronized void disconnect() {
        WebSocket old = active;
        active = null;
        if (old != null) old.cancel();
    }

    @Override protected void handleOnDestroy() {
        disconnect();
        super.handleOnDestroy();
    }
}
