package com.dprecorder.app

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.util.Log
import android.webkit.JavascriptInterface
import android.webkit.WebView
import org.java_websocket.WebSocket
import org.java_websocket.client.WebSocketClient
import org.java_websocket.handshake.ClientHandshake
import org.java_websocket.handshake.ServerHandshake
import org.java_websocket.server.WebSocketServer
import org.json.JSONObject
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.URI

/**
 * Jembatan signaling LAN untuk WebView.
 *
 * HP kamera menjalankan WebSocket server kecil dan mengiklankannya lewat NSD
 * (mDNS). HP mic menemukan layanan itu lalu tersambung. Setelah SDP/ICE
 * bertukar, media WebRTC mengalir langsung di Wi-Fi yang sama tanpa PeerJS
 * maupun TURN.
 */
class LanBridge(
    private val context: Context,
    private val webView: WebView,
) {
    companion object {
        private const val TAG = "DPLan"
        private const val SERVICE_TYPE = "_dprecorder._tcp."
        private const val SERVICE_NAME = "DualPhoneRecorder"
        private const val PORT = 8765
    }

    private var server: WebSocketServer? = null
    private var serverPeer: WebSocket? = null
    private var client: WebSocketClient? = null
    private var nsdManager: NsdManager? = null
    private var registration: NsdManager.RegistrationListener? = null
    private var discovery: NsdManager.DiscoveryListener? = null
    private var resolving = false
    private var multicastLock: WifiManager.MulticastLock? = null

    /** Kirim event ke JavaScript. */
    private fun dispatch(event: String, detail: String = "{}") {
        val script = "window.dispatchEvent(new CustomEvent('$event',{detail:$detail}))"
        webView.post { webView.evaluateJavascript(script, null) }
    }

    private fun localIp(): String? = try {
        NetworkInterface.getNetworkInterfaces().toList()
            .filter { it.isUp && !it.isLoopback }
            .flatMap { it.inetAddresses.toList() }
            .filterIsInstance<Inet4Address>()
            .firstOrNull { it.isSiteLocalAddress }
            ?.hostAddress
    } catch (_: Exception) {
        null
    }

    private fun acquireMulticastLock() {
        if (multicastLock != null) return
        try {
            val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
            multicastLock = wifi.createMulticastLock("dprecorder-nsd").apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (error: Exception) {
            Log.w(TAG, "multicast lock gagal", error)
        }
    }

    @JavascriptInterface
    fun available(): Boolean = true

    @JavascriptInterface
    fun startServer(): String {
        val ip = localIp().orEmpty()
        if (server != null) {
            return JSONObject().put("ok", true).put("port", PORT).put("ip", ip).toString()
        }
        val wsServer = object : WebSocketServer(InetSocketAddress("0.0.0.0", PORT)) {
            override fun onOpen(conn: WebSocket, handshake: ClientHandshake) {
                serverPeer = conn
                dispatch("dplan:open", JSONObject().put("role", "server").toString())
            }

            override fun onClose(conn: WebSocket, code: Int, reason: String, remote: Boolean) {
                if (serverPeer === conn) serverPeer = null
                dispatch("dplan:close", JSONObject().put("role", "server").toString())
            }

            override fun onMessage(conn: WebSocket, message: String) {
                dispatch("dplan:message", JSONObject.quote(message))
            }

            override fun onError(conn: WebSocket?, ex: Exception?) {
                Log.w(TAG, "server error", ex)
            }

            override fun onStart() {
                Log.i(TAG, "server siap di port $PORT")
            }
        }
        server = wsServer
        wsServer.start()
        registerService()
        acquireMulticastLock()
        return JSONObject().put("ok", true).put("port", PORT).put("ip", ip).toString()
    }

    private fun registerService() {
        try {
            val nsd = context.applicationContext.getSystemService(Context.NSD_SERVICE) as NsdManager
            nsdManager = nsd
            if (registration != null) return
            val info = NsdServiceInfo().apply {
                serviceName = SERVICE_NAME
                serviceType = SERVICE_TYPE
                port = PORT
            }
            registration = object : NsdManager.RegistrationListener {
                override fun onServiceRegistered(info: NsdServiceInfo) {
                    Log.i(TAG, "NSD terdaftar: ${info.serviceName}")
                }

                override fun onRegistrationFailed(info: NsdServiceInfo, errorCode: Int) {
                    Log.w(TAG, "NSD gagal daftar: $errorCode")
                }

                override fun onServiceUnregistered(info: NsdServiceInfo) = Unit

                override fun onUnregistrationFailed(info: NsdServiceInfo, errorCode: Int) = Unit
            }
            nsd.registerService(info, NsdManager.PROTOCOL_DNS_SD, registration)
        } catch (error: Exception) {
            Log.w(TAG, "registerService gagal", error)
        }
    }

    @JavascriptInterface
    fun discover(): Boolean {
        try {
            val nsd = context.applicationContext.getSystemService(Context.NSD_SERVICE) as NsdManager
            nsdManager = nsd
            if (discovery != null) return true
            acquireMulticastLock()
            discovery = object : NsdManager.DiscoveryListener {
                override fun onDiscoveryStarted(serviceType: String) {
                    dispatch("dplan:searching")
                }

                override fun onServiceFound(service: NsdServiceInfo) {
                    if (service.serviceType != SERVICE_TYPE || resolving) return
                    resolving = true
                    nsd.resolveService(service, object : NsdManager.ResolveListener {
                        override fun onResolveFailed(info: NsdServiceInfo, errorCode: Int) {
                            resolving = false
                            Log.w(TAG, "resolve gagal: $errorCode")
                        }

                        override fun onServiceResolved(info: NsdServiceInfo) {
                            resolving = false
                            val address = info.host?.hostAddress ?: return
                            connectClient(address, info.port)
                        }
                    })
                }

                override fun onServiceLost(service: NsdServiceInfo) = Unit

                override fun onDiscoveryStopped(serviceType: String) = Unit

                override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
                    Log.w(TAG, "discovery gagal: $errorCode")
                }

                override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) = Unit
            }
            nsd.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, discovery)
            return true
        } catch (error: Exception) {
            Log.w(TAG, "discover gagal", error)
            return false
        }
    }

    @JavascriptInterface
    fun connect(host: String, port: Int): Boolean {
        connectClient(host, port)
        return true
    }

    private fun connectClient(host: String, port: Int) {
        if (client != null) return
        try {
            val safeHost = if (host.contains(":")) "[$host]" else host
            val ws = object : WebSocketClient(URI("ws://$safeHost:$port")) {
                override fun onOpen(handshakedata: ServerHandshake?) {
                    dispatch(
                        "dplan:open",
                        JSONObject().put("role", "client").put("host", host).put("port", port).toString(),
                    )
                }

                override fun onMessage(message: String) {
                    dispatch("dplan:message", JSONObject.quote(message))
                }

                override fun onClose(code: Int, reason: String?, remote: Boolean) {
                    client = null
                    dispatch("dplan:close", JSONObject().put("role", "client").toString())
                }

                override fun onError(ex: Exception?) {
                    Log.w(TAG, "client error", ex)
                }
            }
            client = ws
            ws.connect()
        } catch (error: Exception) {
            Log.w(TAG, "connectClient gagal", error)
            client = null
        }
    }

    @JavascriptInterface
    fun send(message: String): Boolean {
        return try {
            val peer = serverPeer?.takeIf { it.isOpen }
            if (peer != null) {
                peer.send(message)
                true
            } else {
                val ws = client?.takeIf { it.isOpen }
                if (ws != null) {
                    ws.send(message)
                    true
                } else {
                    false
                }
            }
        } catch (error: Exception) {
            Log.w(TAG, "send gagal", error)
            false
        }
    }

    @JavascriptInterface
    fun stop() {
        try { server?.stop() } catch (_: Exception) {}
        server = null
        serverPeer = null
        try { client?.close() } catch (_: Exception) {}
        client = null
        try { registration?.let { nsdManager?.unregisterService(it) } } catch (_: Exception) {}
        registration = null
        try { discovery?.let { nsdManager?.stopServiceDiscovery(it) } } catch (_: Exception) {}
        discovery = null
        resolving = false
        try { multicastLock?.release() } catch (_: Exception) {}
        multicastLock = null
    }
}
