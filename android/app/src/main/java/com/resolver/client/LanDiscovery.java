package com.resolver.client;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;

import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.Proxy;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.Dispatcher;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;

// One explicit Find PC request. DNS-SD, the companion and Forge work independently.
// Older versions of Android can resolve only one NSD service at a time.
@SuppressWarnings("deprecation")
final class LanDiscovery {
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final NsdManager nsd;
    private final ConnectivityManager connectivity;
    // Share workers across repeated taps. Each lookup cancels only its own requests.
    private static final ExecutorService WORKERS = Executors.newCachedThreadPool();
    private final Dispatcher forgeRequests = new Dispatcher(WORKERS);
    private final ArrayList<NsdManager.DiscoveryListener> listeners = new ArrayList<>();
    private final ArrayDeque<NsdServiceInfo> pending = new ArrayDeque<>();
    private final HashSet<String> seen = new HashSet<>();
    private final JSArray results = new JSArray();
    private boolean done, resolving;

    LanDiscovery(Context context) {
        connectivity = (ConnectivityManager) context.getSystemService(Context.CONNECTIVITY_SERVICE);
        nsd = (NsdManager) context.getSystemService(Context.NSD_SERVICE);
    }

    void start(PluginCall call) {
        ui.post(() -> {
            long deadline = SystemClock.elapsedRealtime() + 5000;
            new Thread(() -> findForge(deadline), "Resolver-Forge").start();
            new Thread(this::listenForCompanion, "Resolver-PC").start();
            for (String type : new String[]{"_resolver._tcp.", "_http._tcp.", "_smb._tcp.", "_workstation._tcp."}) {
                NsdManager.DiscoveryListener listener = new NsdManager.DiscoveryListener() {
                    public void onDiscoveryStarted(String t) {}
                    public void onDiscoveryStopped(String t) {}
                    public void onStartDiscoveryFailed(String t, int error) {}
                    public void onStopDiscoveryFailed(String t, int error) {}
                    public void onServiceLost(NsdServiceInfo info) {}
                    public void onServiceFound(NsdServiceInfo info) {
                        ui.post(() -> {
                            if (done || seen.size() >= 48 || !seen.add(type + info.getServiceName())) return;
                            if (type.startsWith("_resolver")) pending.addFirst(info);
                            else pending.add(info);
                            next();
                        });
                    }
                };
                try {
                    nsd.discoverServices(type, NsdManager.PROTOCOL_DNS_SD, listener);
                    listeners.add(listener);
                } catch (RuntimeException ignored) {}
            }
            ui.postDelayed(() -> {
                done = true;
                forgeRequests.cancelAll();
                for (NsdManager.DiscoveryListener listener : listeners) {
                    try { nsd.stopServiceDiscovery(listener); } catch (RuntimeException ignored) {}
                }
                JSObject response = new JSObject();
                response.put("hosts", results);
                call.resolve(response);
            }, 5000);
        });
    }

    // Standalone Forge has no service announcement. Check its read-only sampler
    // list on 7860, confined to this phone's private Wi-Fi block (at most a /24).
    // Never use a proxy, redirects, saved credentials or a cellular fallback.
    private void findForge(long deadline) {
        try {
            Network wifi = connectivity.getActiveNetwork();
            NetworkCapabilities caps = wifi == null ? null : connectivity.getNetworkCapabilities(wifi);
            if (caps != null && !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)) return;
            // Android may prefer cellular data when the local Wi-Fi has no internet.
            if (caps == null || !caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
                wifi = null;
                for (Network network : connectivity.getAllNetworks()) {
                    NetworkCapabilities candidate = connectivity.getNetworkCapabilities(network);
                    if (candidate != null && candidate.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                            && candidate.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)) {
                        wifi = network;
                        break;
                    }
                }
                if (wifi == null) return;
            }
            LinkProperties props = connectivity.getLinkProperties(wifi);
            if (props == null) return;
            for (LinkAddress link : props.getLinkAddresses()) {
                InetAddress self = link.getAddress();
                if (!(self instanceof Inet4Address) || !self.isSiteLocalAddress()) continue;
                byte[] bytes = self.getAddress();
                int own = bytes[3] & 255;
                int size = 1 << (32 - Math.max(24, link.getPrefixLength()));
                int first = own - own % size;
                forgeRequests.setMaxRequests(20);
                OkHttpClient client = new OkHttpClient.Builder()
                    .dispatcher(forgeRequests).socketFactory(wifi.getSocketFactory())
                    .proxy(Proxy.NO_PROXY).followRedirects(false).retryOnConnectionFailure(false)
                    .connectTimeout(300, TimeUnit.MILLISECONDS).callTimeout(1200, TimeUnit.MILLISECONDS)
                    .build();
                for (int i = first + 1; i < first + size - 1; i++) {
                    if (SystemClock.elapsedRealtime() >= deadline) return;
                    if (i == own) continue;
                    bytes[3] = (byte) i;
                    InetAddress pc = InetAddress.getByAddress(bytes);
                    Request request = new Request.Builder()
                        .url("http://" + pc.getHostAddress() + ":7860/sdapi/v1/samplers").build();
                    client.newCall(request).enqueue(new Callback() {
                        public void onFailure(Call call, IOException error) { }
                        public void onResponse(Call call, Response response) {
                            try (Response reply = response) {
                                if (reply.code() != 200) return;
                                JSONObject sampler = new JSONArray(reply.peekBody(65536).string()).optJSONObject(0);
                                if (sampler == null || sampler.optString("name").isEmpty()
                                        || sampler.optJSONArray("aliases") == null
                                        || sampler.optJSONObject("options") == null) return;
                                ui.post(() -> {
                                    if (!done) addHost(pc, "forge", 7860);
                                });
                            } catch (IOException | JSONException ignored) { }
                        }
                    });
                }
                return;
            }
        } catch (IOException | RuntimeException unavailable) {
            // Network changed or the OS denied access. Keep other discovery paths.
        }
    }

    // Listen only during Find PC. Use the packet source, never an advertised URL.
    private void listenForCompanion() {
        long until = SystemClock.elapsedRealtime() + 4800;
        try (DatagramSocket socket = new DatagramSocket(49536)) {
            socket.setSoTimeout(200);
            byte[] data = new byte[32];
            DatagramPacket packet = new DatagramPacket(data, data.length);
            HashSet<String> hosts = new HashSet<>();
            while (SystemClock.elapsedRealtime() < until && hosts.size() < 16) {
                packet.setLength(data.length);
                try { socket.receive(packet); }
                catch (SocketTimeoutException timeout) { continue; }
                InetAddress addr = packet.getAddress();
                if (!(addr instanceof Inet4Address) || !addr.isSiteLocalAddress()) continue;
                String message = new String(data, 0, packet.getLength(), StandardCharsets.US_ASCII);
                if (!message.matches("resolver-pc/1 [1-9][0-9]{0,4}")) continue;
                int port = Integer.parseInt(message.substring(message.indexOf(' ') + 1));
                if (port > 65535 || !hosts.add(addr.getHostAddress())) continue;
                ui.post(() -> {
                    if (!done) addHost(addr, "_resolver._tcp.", port);
                });
            }
        } catch (IOException | SecurityException unavailable) {
            // DNS-SD and saved addresses are independent fallbacks.
        }
    }

    private void next() {
        if (done || resolving || pending.isEmpty()) return;
        resolving = true;
        NsdServiceInfo service = pending.remove();
        try {
            nsd.resolveService(service, new NsdManager.ResolveListener() {
                public void onResolveFailed(NsdServiceInfo info, int error) { ui.post(() -> finish(null)); }
                public void onServiceResolved(NsdServiceInfo info) { ui.post(() -> finish(info)); }
            });
        } catch (RuntimeException error) { ui.post(() -> finish(null)); }
    }

    private void finish(NsdServiceInfo info) {
        if (done) return;
        InetAddress addr = info == null ? null : info.getHost();
        if (addr instanceof Inet4Address && addr.isSiteLocalAddress()) {
            addHost(addr, info.getServiceType(), info.getPort());
        }
        resolving = false;
        next();
    }

    private void addHost(InetAddress addr, String type, int port) {
        JSObject host = new JSObject();
        host.put("ip", addr.getHostAddress());
        host.put("type", type);
        host.put("port", port);
        results.put(host);
    }
}
