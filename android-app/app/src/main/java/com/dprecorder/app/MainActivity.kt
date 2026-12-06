package com.dprecorder.app

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.util.Log
import android.webkit.ConsoleMessage
import android.webkit.GeolocationPermissions
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient

/**
 * Shell WebView untuk Dual Phone Recorder.
 *
 * Membuka https://riacaya.github.io/DP-Recorder/ dan meneruskan URL dari
 * App Links (?cam=KODE) supaya halaman mic langsung tersambung ke kamera.
 */
class MainActivity : Activity() {

    companion object {
        private const val TAG = "DPRecorderMain"
        private const val APP_URL = "https://riacaya.github.io/DP-Recorder/"
        private const val REQ_PERMS = 11
        private val REQUIRED = arrayOf(
            Manifest.permission.RECORD_AUDIO,
            Manifest.permission.CAMERA,
            Manifest.permission.ACCESS_FINE_LOCATION,
            Manifest.permission.ACCESS_COARSE_LOCATION,
        )
    }

    private lateinit var webView: WebView
    private lateinit var lanBridge: LanBridge

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0) {
            WebView.setWebContentsDebuggingEnabled(true)
        }
        setContentView(R.layout.activity_main)
        webView = findViewById(R.id.webview)
        lanBridge = LanBridge(applicationContext, webView)
        webView.addJavascriptInterface(lanBridge, "DPLan")
        setupWebView()
        requestMissingPermissions()
        webView.loadUrl(appUrl(intent))
    }

    /** URL dari App Links bila valid, selain itu halaman utama. */
    private fun appUrl(intent: Intent?): String {
        val data = intent?.data?.toString().orEmpty()
        return if (data.startsWith(APP_URL)) data else APP_URL
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        if (intent == null) return
        setIntent(intent)
        val url = appUrl(intent)
        if (url != webView.url) webView.loadUrl(url)
    }

    private fun setupWebView() {
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            setGeolocationEnabled(true)
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportMultipleWindows(false)
            userAgentString = "$userAgentString DPRecorderApp/1.0"
        }
        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val url = request?.url?.toString() ?: return false
                if (url.startsWith(APP_URL)) return false
                return try {
                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                    true
                } catch (error: Exception) {
                    Log.w(TAG, "buka tautan gagal: $url", error)
                    false
                }
            }
        }
        webView.webChromeClient = object : WebChromeClient() {
            // getUserMedia (mikrofon HP mic, kamera HP kamera) di WebView.
            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread {
                    val wanted = request.resources.filter {
                        it == PermissionRequest.RESOURCE_AUDIO_CAPTURE ||
                            it == PermissionRequest.RESOURCE_VIDEO_CAPTURE
                    }
                    val granted = wanted.filter { resource ->
                        val permission =
                            if (resource == PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                                Manifest.permission.RECORD_AUDIO
                            else
                                Manifest.permission.CAMERA
                        checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED
                    }
                    if (granted.isNotEmpty()) {
                        request.grant(granted.toTypedArray())
                    } else {
                        request.deny()
                        requestMissingPermissions()
                    }
                }
            }

            // Watermark lokasi.
            override fun onGeolocationPermissionsShowPrompt(
                origin: String?,
                callback: GeolocationPermissions.Callback?,
            ) {
                val granted =
                    checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) ==
                        PackageManager.PERMISSION_GRANTED
                callback?.invoke(origin ?: "", granted, false)
                if (!granted) requestMissingPermissions()
            }

            override fun onConsoleMessage(message: ConsoleMessage?): Boolean {
                Log.d(TAG, "web: ${message?.message()} (${message?.sourceId()}:${message?.lineNumber()})")
                return true
            }
        }
    }

    private fun requestMissingPermissions() {
        val missing = REQUIRED.filter {
            checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED
        }
        if (missing.isNotEmpty()) {
            requestPermissions(missing.toTypedArray(), REQ_PERMS)
        }
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
    }

    override fun onPause() {
        webView.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        lanBridge.stop()
        webView.destroy()
        super.onDestroy()
    }

    @Deprecated("Back klasik Activity.")
    override fun onBackPressed() {
        if (webView.canGoBack()) webView.goBack() else super.onBackPressed()
    }
}
