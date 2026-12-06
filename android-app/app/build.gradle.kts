import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Tanda tangan release: kunci tetap di secrets/ (lokal, tidak di-repo).
val signingProps = Properties().apply {
    val f = rootDir.parentFile?.resolve("secrets/dprecorder-signing.properties")
    if (f?.exists() == true) f.inputStream().use { load(it) }
}

android {
    namespace = "com.dprecorder.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.dprecorder.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "1.0"
    }

    signingConfigs {
        create("release") {
            val store = signingProps.getProperty("storeFile")
            if (store != null) {
                storeFile = file(store)
                storePassword = signingProps.getProperty("storePassword")
                keyAlias = signingProps.getProperty("keyAlias")
                keyPassword = signingProps.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("release")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    // WebSocket kecil untuk signaling LAN di perangkat.
    implementation("org.java-websocket:Java-WebSocket:1.5.7")
    // WebViewAssetLoader: halaman dibundel di assets, dimuat dari origin aman.
    implementation("androidx.webkit:webkit:1.11.0")
}

// Salin halaman web ke assets APK agar bisa dipakai offline (mode LAN).
val webRoot = rootProject.projectDir.parentFile
val syncWebAssets = tasks.register<Sync>("syncWebAssets") {
    from(webRoot) {
        include("index.html", "panduan.html", "manifest.webmanifest")
        include("scripts/**")
        include("assets/**")
    }
    into(layout.projectDirectory.dir("src/main/assets/web"))
}
tasks.named("preBuild") { dependsOn(syncWebAssets) }
