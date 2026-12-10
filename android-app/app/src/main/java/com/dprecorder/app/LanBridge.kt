package com.dprecorder.app

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.net.wifi.p2p.WifiP2pConfig
import android.net.wifi.p2p.WifiP2pDevice
import android.net.wifi.p2p.WifiP2pDeviceList
import android.net.wifi.p2p.WifiP2pInfo
import android.net.wifi.p2p.WifiP2pManager
import android.os.Build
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

    /* Wi-Fi Direct (P2P): grup + discovery; transport LAN di atasnya tetap sama. */
    private var p2pManager: WifiP2pManager? = null
    private var p2pChannel: WifiP2pManager.Channel? = null
    @Volatile private var p2pActive = false
    @Volatile private var p2pConnectRequested = false

    init {
        try {
            val appContext = context.applicationContext
            val manager = appContext.getSystemService(Context.WIFI_P2P_SERVICE) as? WifiP2pManager
            p2pManager = manager
            p2pChannel = manager?.initialize(appContext, context.mainLooper, null)
        } catch (error: Exception) {
            Log.w(TAG, "Wi-Fi Direct init gagal", error)
            p2pManager = null
            p2pChannel = null
        }
    }

    /** Kirim event ke JavaScript. */
    private fun dispatch(event: String, detail: String = "{}") {
        val script = "window.dispatchEvent(new CustomEvent('$event',{detail:$detail}))"
        webView.post { webView.evaluateJavascript(script, null) }
    }

    /** Cari IPv4 P2P lebih dulu: perangkat sering punya Wi-Fi + seluler + P2P sekaligus. */
    private fun localP2pIp(peerAddress: String?): String {
        var peerPrefix = ""
        if (peerAddress != null) {
            val lastDot = peerAddress.lastIndexOf('.')
            if (lastDot > 0) peerPrefix = peerAddress.substring(0, lastDot + 1)
        }
        var prefixMatch = ""
        try {
            val ifaces = NetworkInterface.getNetworkInterfaces()
            while (ifaces.hasMoreElements()) {
                val ni = ifaces.nextElement()
                if (!ni.isUp || ni.isLoopback) continue
                val ifaceName = ni.name?.lowercase() ?: ""
                val addrs = ni.inetAddresses
                while (addrs.hasMoreElements()) {
                    val addr = addrs.nextElement()
                    if (addr !is Inet4Address || addr.isLoopbackAddress) continue
                    val address = addr.hostAddress ?: continue
                    if (ifaceName.contains("p2p") || address.startsWith("192.168.49.")) return address
                    if (peerPrefix.isNotEmpty() && address.startsWith(peerPrefix)) prefixMatch = address
                }
            }
        } catch (_: Exception) {
        }
        return prefixMatch
    }

    private fun localIp(): String? {
        val p2pIp = localP2pIp("")
        if (p2pIp.isNotEmpty()) return p2pIp
        return try {
            NetworkInterface.getNetworkInterfaces().toList()
                .filter { it.isUp && !it.isLoopback }
                .flatMap { it.inetAddresses.toList() }
                .filterIsInstance<Inet4Address>()
                .firstOrNull { it.isSiteLocalAddress }
                ?.hostAddress
        } catch (_: Exception) {
            null
        }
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

    private fun hasPermission(permission: String): Boolean = try {
        Build.VERSION.SDK_INT < 23 ||
            context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED
    } catch (_: Exception) {
        false
    }

    private fun hasP2pPermissions(): Boolean {
        val discoveryPermission = if (Build.VERSION.SDK_INT >= 33) {
            Manifest.permission.NEARBY_WIFI_DEVICES
        } else {
            Manifest.permission.ACCESS_FINE_LOCATION
        }
        return hasPermission(Manifest.permission.ACCESS_WIFI_STATE) &&
            hasPermission(Manifest.permission.CHANGE_WIFI_STATE) &&
            hasPermission(discoveryPermission)
    }

    /* ──────────────────── Wi-Fi Direct (P2P tanpa router) ──────────────────── */
    private fun dispatchP2pError(role: String, reason: String) {
        try {
            val obj = JSONObject()
                .put("role", role)
                .put("reason", reason)
                .put("message", reason)
            dispatch("dplan:p2p-error", obj.toString())
        } catch (_: Exception) {
        }
    }

    private fun p2pGroupOwnerAddress(info: WifiP2pInfo?): String {
        val address = info?.groupOwnerAddress ?: return ""
        return address.hostAddress ?: ""
    }

    /** IP kamera (pemilik grup) untuk peran "camera"/"mic". */
    private fun p2pCameraIp(info: WifiP2pInfo?, role: String): String {
        val groupOwnerAddress = p2pGroupOwnerAddress(info)
        if (role == "camera") {
            val localP2p = localP2pIp(groupOwnerAddress)
            return localP2p.ifEmpty { localP2pIp("") }
        }
        if (info != null && info.isGroupOwner) return localP2pIp(groupOwnerAddress)
        return groupOwnerAddress
    }

    private fun dispatchP2pReady(role: String) {
        val manager = p2pManager
        val channel = p2pChannel
        if (manager == null || channel == null) {
            dispatchP2pError(role, "unsupported")
            return
        }
        manager.requestConnectionInfo(channel, object : WifiP2pManager.ConnectionInfoListener {
            override fun onConnectionInfoAvailable(info: WifiP2pInfo?) {
                val groupOwnerAddress = p2pGroupOwnerAddress(info)
                val cameraIp = p2pCameraIp(info, role)
                if (cameraIp.isEmpty()) {
                    dispatchP2pError(role, "ip-unavailable")
                    return
                }
                try {
                    val obj = JSONObject()
                        .put("role", role)
                        .put("screenIp", cameraIp)
                        .put("host", cameraIp)
                        .put("ip", cameraIp)
                        .put("groupOwnerAddress", groupOwnerAddress)
                        .put("groupOwner", info?.isGroupOwner == true)
                        .put("port", PORT)
                    dispatch("dplan:p2p-ready", obj.toString())
                } catch (_: Exception) {
                }
            }
        })
    }

    private fun scheduleP2pPoll(runnable: Runnable) {
        try {
            webView.postDelayed(runnable, 500)
        } catch (_: Exception) {
        }
    }

    private fun pollP2pConnection(role: String, attempts: Int) {
        val manager = p2pManager
        val channel = p2pChannel
        if (!p2pActive || manager == null || channel == null) return
        manager.requestConnectionInfo(channel, object : WifiP2pManager.ConnectionInfoListener {
            override fun onConnectionInfoAvailable(info: WifiP2pInfo?) {
                if (!p2pActive) return
                if (info != null && info.groupFormed) {
                    val cameraIp = p2pCameraIp(info, role)
                    if (cameraIp.isNotEmpty()) {
                        dispatchP2pReady(role)
                        return
                    }
                }
                if (attempts > 0) scheduleP2pPoll(Runnable { pollP2pConnection(role, attempts - 1) })
                else dispatchP2pError(role, "timeout")
            }
        })
    }

    private fun startWifiDirectCamera() {
        p2pActive = true
        p2pConnectRequested = false
        val manager = p2pManager
        val channel = p2pChannel
        if (manager == null || channel == null) {
            dispatchP2pError("camera", "unsupported")
            return
        }
        if (!hasP2pPermissions()) {
            dispatchP2pError("camera", "permission")
            return
        }
        try {
            manager.createGroup(channel, object : WifiP2pManager.ActionListener {
                override fun onSuccess() {
                    pollP2pConnection("camera", 40)
                }

                override fun onFailure(reason: Int) {
                    // Grup sudah ada (mis. dari sesi sebelumnya): pakai saja.
                    if (reason == WifiP2pManager.BUSY) pollP2pConnection("camera", 40)
                    else dispatchP2pError("camera", "createGroup-$reason")
                }
            })
        } catch (error: Exception) {
            dispatchP2pError("camera", error.message ?: "error")
        }
    }

    private fun choosePeer(devices: Collection<WifiP2pDevice>?): WifiP2pDevice? {
        if (devices == null) return null
        var fallback: WifiP2pDevice? = null
        for (device in devices) {
            if (device.status == WifiP2pDevice.CONNECTED) return device
            if (device.isGroupOwner) return device
            if (fallback == null &&
                (device.status == WifiP2pDevice.AVAILABLE || device.status == WifiP2pDevice.INVITED)
            ) {
                fallback = device
            }
        }
        return fallback
    }

    private fun connectToPeer(device: WifiP2pDevice?) {
        val manager = p2pManager
        val channel = p2pChannel
        if (device == null || manager == null || channel == null || !p2pActive) return
        if (p2pConnectRequested) return
        p2pConnectRequested = true
        val config = WifiP2pConfig().apply {
            deviceAddress = device.deviceAddress
            groupOwnerIntent = 0 // kamera yang jadi group owner
        }
        try {
            manager.connect(channel, config, object : WifiP2pManager.ActionListener {
                override fun onSuccess() {
                    pollP2pConnection("mic", 40)
                }

                override fun onFailure(reason: Int) {
                    p2pConnectRequested = false
                    if (reason == WifiP2pManager.BUSY) pollP2pConnection("mic", 40)
                    else dispatchP2pError("mic", "connect-$reason")
                }
            })
        } catch (error: Exception) {
            p2pConnectRequested = false
            dispatchP2pError("mic", error.message ?: "error")
        }
    }

    private fun findAndConnectPeer(attempts: Int) {
        val manager = p2pManager
        val channel = p2pChannel
        if (!p2pActive || manager == null || channel == null) return
        manager.requestConnectionInfo(channel, object : WifiP2pManager.ConnectionInfoListener {
            override fun onConnectionInfoAvailable(info: WifiP2pInfo?) {
                if (!p2pActive) return
                if (info != null && info.groupFormed) {
                    dispatchP2pReady("mic")
                    return
                }
                try {
                    manager.requestPeers(channel, object : WifiP2pManager.PeerListListener {
                        override fun onPeersAvailable(peerList: WifiP2pDeviceList?) {
                            if (!p2pActive) return
                            val device = choosePeer(peerList?.deviceList)
                            if (device != null) connectToPeer(device)
                            else if (attempts > 0) scheduleP2pPoll(Runnable { findAndConnectPeer(attempts - 1) })
                            else dispatchP2pError("mic", "no-peers")
                        }
                    })
                } catch (error: Exception) {
                    dispatchP2pError("mic", error.message ?: "error")
                }
            }
        })
    }

    private fun startWifiDirectMic() {
        p2pActive = true
        p2pConnectRequested = false
        val manager = p2pManager
        val channel = p2pChannel
        if (manager == null || channel == null) {
            dispatchP2pError("mic", "unsupported")
            return
        }
        if (!hasP2pPermissions()) {
            dispatchP2pError("mic", "permission")
            return
        }
        try {
            manager.discoverPeers(channel, object : WifiP2pManager.ActionListener {
                override fun onSuccess() {
                    findAndConnectPeer(40)
                }

                override fun onFailure(reason: Int) {
                    if (reason == WifiP2pManager.BUSY) findAndConnectPeer(40)
                    else dispatchP2pError("mic", "discoverPeers-$reason")
                }
            })
        } catch (error: Exception) {
            dispatchP2pError("mic", error.message ?: "error")
        }
    }

    @JavascriptInterface
    fun startWifiDirect(role: String): Boolean {
        return when (role.trim().lowercase()) {
            "camera" -> {
                startWifiDirectCamera()
                true
            }
            "mic" -> {
                startWifiDirectMic()
                true
            }
            else -> {
                dispatchP2pError(role, "bad-role")
                false
            }
        }
    }

    @JavascriptInterface
    fun stopWifiDirect() {
        p2pActive = false
        p2pConnectRequested = false
        val manager = p2pManager ?: return
        val channel = p2pChannel ?: return
        try {
            manager.stopPeerDiscovery(channel, null)
        } catch (_: Exception) {
        }
        try {
            manager.cancelConnect(channel, null)
        } catch (_: Exception) {
        }
        try {
            manager.removeGroup(channel, null)
        } catch (_: Exception) {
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
        stopWifiDirect()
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
