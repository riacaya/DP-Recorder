package com.dprecorder.app

import android.Manifest
import android.app.Activity
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.util.Log
import android.webkit.ConsoleMessage
import android.webkit.GeolocationPermissions
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.webkit.WebViewAssetLoader
import java.io.File
import java.io.FileOutputStream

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
        private const val LOCAL_URL = "https://appassets.androidplatform.net/assets/web/index.html"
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

    private class PendingFile(
        val name: String,
        val mime: String,
        val stream: java.io.OutputStream,
        val file: File,
    )

    private class RecordingsDb(context: android.content.Context) :
        android.database.sqlite.SQLiteOpenHelper(context, "recordings.db", null, 1) {
        override fun onCreate(db: android.database.sqlite.SQLiteDatabase) {
            db.execSQL(
                "CREATE TABLE files(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, mime TEXT, size INTEGER, created INTEGER, status TEXT, path TEXT)"
            )
        }

        override fun onUpgrade(db: android.database.sqlite.SQLiteDatabase, oldVersion: Int, newVersion: Int) {}
    }

    /**
     * Simpan blob dari JS: tulis bertahap ke penyimpanan lokal APK, catat di
     * SQLite, lalu salin ke Download/DPR. Kalau penyalinan gagal, file tetap
     * ada di daftar Rekaman Lokal untuk dicoba lagi.
     */
    private inner class FileSaver {
        private val pending = java.util.Collections.synchronizedMap(HashMap<String, PendingFile>())
        private var counter = 0
        private val db by lazy { RecordingsDb(applicationContext).writableDatabase }
        private val dir = File(filesDir, "recordings").apply { mkdirs() }

        @JavascriptInterface
        fun startFile(filename: String, mimeType: String): String {
            return try {
                val cleanName = filename.replace(Regex("[^a-zA-Z0-9._-]"), "_")
                val token = "${System.currentTimeMillis()}-${++counter}"
                val file = File(dir, "$token-$cleanName")
                pending[token] = PendingFile(cleanName, mimeType, FileOutputStream(file), file)
                token
            } catch (error: Exception) {
                Log.w(TAG, "startFile gagal", error)
                ""
            }
        }

        @JavascriptInterface
        fun appendChunk(token: String, base64: String): Boolean {
            val entry = pending[token] ?: return false
            return try {
                entry.stream.write(Base64.decode(base64, Base64.DEFAULT))
                true
            } catch (error: Exception) {
                Log.w(TAG, "appendChunk gagal", error)
                false
            }
        }

        @JavascriptInterface
        fun finishFile(token: String): String {
            val entry = pending.remove(token) ?: return "{\"ok\":false}"
            return try {
                entry.stream.flush()
                entry.stream.close()
                val values = ContentValues().apply {
                    put("name", entry.name)
                    put("mime", entry.mime)
                    put("size", entry.file.length())
                    put("created", System.currentTimeMillis())
                    put("status", "local")
                    put("path", entry.file.absolutePath)
                }
                val id = db.insert("files", null, values)
                val saved = copyToDownloads(entry.file, entry.name, entry.mime)
                if (saved) {
                    db.update(
                        "files",
                        ContentValues().apply { put("status", "saved") },
                        "id=?",
                        arrayOf(id.toString()),
                    )
                }
                org.json.JSONObject().put("ok", true).put("id", id).put("saved", saved).toString()
            } catch (error: Exception) {
                Log.w(TAG, "finishFile gagal", error)
                "{\"ok\":false}"
            }
        }

        @JavascriptInterface
        fun cancelFile(token: String): Boolean {
            val entry = pending.remove(token) ?: return false
            try { entry.stream.close() } catch (_: Exception) {}
            try { entry.file.delete() } catch (_: Exception) {}
            return true
        }

        @JavascriptInterface
        fun listFiles(): String {
            val result = org.json.JSONArray()
            try {
                db.query("files", null, null, null, null, null, "created DESC").use { cursor ->
                    while (cursor.moveToNext()) {
                        result.put(
                            org.json.JSONObject()
                                .put("id", cursor.getLong(0))
                                .put("name", cursor.getString(1))
                                .put("mime", cursor.getString(2))
                                .put("size", cursor.getLong(3))
                                .put("created", cursor.getLong(4))
                                .put("status", cursor.getString(5)),
                        )
                    }
                }
            } catch (error: Exception) {
                Log.w(TAG, "listFiles gagal", error)
            }
            return result.toString()
        }

        @JavascriptInterface
        fun copyFile(id: Long): Boolean {
            return try {
                var name = ""
                var mime = ""
                var path = ""
                db.query("files", arrayOf("name", "mime", "path"), "id=?", arrayOf(id.toString()), null, null, null).use { cursor ->
                    if (!cursor.moveToFirst()) return false
                    name = cursor.getString(0)
                    mime = cursor.getString(1)
                    path = cursor.getString(2)
                }
                val saved = copyToDownloads(File(path), name, mime)
                if (saved) {
                    db.update(
                        "files",
                        ContentValues().apply { put("status", "saved") },
                        "id=?",
                        arrayOf(id.toString()),
                    )
                }
                saved
            } catch (error: Exception) {
                Log.w(TAG, "copyFile gagal", error)
                false
            }
        }

        @JavascriptInterface
        fun deleteFile(id: Long): Boolean {
            return try {
                db.query("files", arrayOf("path"), "id=?", arrayOf(id.toString()), null, null, null).use { cursor ->
                    if (cursor.moveToFirst()) File(cursor.getString(0)).delete()
                }
                db.delete("files", "id=?", arrayOf(id.toString())) > 0
            } catch (error: Exception) {
                Log.w(TAG, "deleteFile gagal", error)
                false
            }
        }

        /** Jalur lama untuk file kecil. */
        @JavascriptInterface
        fun saveFile(filename: String, mimeType: String, base64: String): Boolean {
            val token = startFile(filename, mimeType)
            if (token.isEmpty()) return false
            if (!appendChunk(token, base64)) {
                cancelFile(token)
                return false
            }
            return finishFile(token).contains("\"ok\":true")
        }

        private fun copyToDownloads(file: File, name: String, mime: String): Boolean {
            if (!file.exists()) return false
            return try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val values = ContentValues().apply {
                        put(MediaStore.Downloads.DISPLAY_NAME, name)
                        put(MediaStore.Downloads.MIME_TYPE, mime)
                        put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/DPR")
                        put(MediaStore.Downloads.IS_PENDING, 1)
                    }
                    val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                        ?: return false
                    try {
                        contentResolver.openOutputStream(uri)?.use { output ->
                            file.inputStream().use { input -> input.copyTo(output) }
                        }
                        values.clear()
                        values.put(MediaStore.Downloads.IS_PENDING, 0)
                        contentResolver.update(uri, values, null, null)
                    } catch (error: Exception) {
                        contentResolver.delete(uri, null, null)
                        throw error
                    }
                } else {
                    @Suppress("DEPRECATION")
                    val target = File(
                        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                        "DPR",
                    ).apply { mkdirs() }
                    var destination = File(target, name)
                    var index = 1
                    while (destination.exists()) {
                        destination = File(target, "${index++}-$name")
                    }
                    file.copyTo(destination)
                }
                runOnUiThread {
                    Toast.makeText(
                        this@MainActivity,
                        "Disimpan di Download/DPR/$name",
                        Toast.LENGTH_SHORT,
                    ).show()
                }
                true
            } catch (error: Exception) {
                Log.w(TAG, "salin ke Download gagal", error)
                false
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0) {
            WebView.setWebContentsDebuggingEnabled(true)
        }
        setContentView(R.layout.activity_main)
        webView = findViewById(R.id.webview)
        lanBridge = LanBridge(applicationContext, webView)
        webView.addJavascriptInterface(lanBridge, "DPLan")
        webView.addJavascriptInterface(FileSaver(), "AndroidFileSaver")
        setupWebView()
        requestMissingPermissions()
        webView.loadUrl(localUrl(intent))
    }

    /**
     * Halaman selalu dimuat dari aset lokal (bisa offline). Parameter ?cam=
     * dan ?lan= dari App Links diteruskan ke halaman.
     */
    private fun localUrl(intent: Intent?): String {
        val data = intent?.data
        if (data == null || !data.toString().startsWith(APP_URL)) return LOCAL_URL
        val params = mutableListOf<String>()
        data.getQueryParameter("cam")?.takeIf { it.isNotBlank() }?.let {
            params.add("cam=" + Uri.encode(it))
        }
        data.getQueryParameter("lan")?.takeIf { it.isNotBlank() }?.let {
            params.add("lan=" + Uri.encode(it))
        }
        return if (params.isEmpty()) LOCAL_URL else LOCAL_URL + "?" + params.joinToString("&")
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        if (intent == null) return
        setIntent(intent)
        val url = localUrl(intent)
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
        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()
        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest?): WebResourceResponse? {
                if (request == null) return null
                return assetLoader.shouldInterceptRequest(request.url)
            }

            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val url = request?.url?.toString() ?: return false
                if (url.startsWith(APP_URL) ||
                    url.startsWith("https://appassets.androidplatform.net/assets/web/")
                ) return false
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
        var required = if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.P) {
            REQUIRED + Manifest.permission.WRITE_EXTERNAL_STORAGE
        } else {
            REQUIRED
        }
        // Wi-Fi Direct (mode P2P tanpa router): NEARBY_WIFI_DEVICES di Android 13+.
        if (Build.VERSION.SDK_INT >= 33) {
            required = required + Manifest.permission.NEARBY_WIFI_DEVICES
        }
        val missing = required.filter {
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
