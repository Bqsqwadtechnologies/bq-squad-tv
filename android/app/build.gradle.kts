import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("com.google.devtools.ksp")
    id("com.google.dagger.hilt.android")
    id("org.jlleitschuh.gradle.ktlint")
    id("io.gitlab.arturbosch.detekt")
    // Required: firebase-crashlytics throws at app start without the build ID this plugin injects.
    id("com.google.firebase.crashlytics")
}

// Apply Google Services only when the Firebase config file is present; debug builds
// initialise Firebase from the public identifiers in BqSqwadTvApplication.
if (file("google-services.json").let { it.exists() && it.length() > 0L }) {
    apply(plugin = "com.google.gms.google-services")
}

val localProperties =
    Properties().apply {
        val propertiesFile = rootProject.file("local.properties")
        if (propertiesFile.exists()) {
            propertiesFile.inputStream().use { load(it) }
        }
    }

fun quoted(
    name: String,
    fallback: String,
): String {
    val value = localProperties.getProperty(name) ?: System.getenv(name) ?: fallback
    if (name == "GOOGLE_WEB_CLIENT_ID" && (value == fallback || value.isBlank() || value.startsWith("REPLACE"))) {
        logger.warn("WARNING: GOOGLE_WEB_CLIENT_ID is not configured in local.properties or environment. Google Sign-In will be disabled.")
    }
    return "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\""
}

android {
    namespace = "com.bqsqwad.tv"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.bqsqwad.tv"
        minSdk = 24
        targetSdk = 36
        // CI release builds pass a rising VERSION_CODE so each upload to Google Play is accepted.
        versionCode = (System.getenv("VERSION_CODE") ?: localProperties.getProperty("VERSION_CODE"))?.toIntOrNull() ?: 1
        versionName = System.getenv("VERSION_NAME") ?: localProperties.getProperty("VERSION_NAME") ?: "1.0.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"

        buildConfigField(
            "String",
            "API_BASE_URL",
            quoted("API_BASE_URL", "https://tv.bqsqwad.com/api/public"),
        )
        buildConfigField(
            "String",
            "GOOGLE_WEB_CLIENT_ID",
            quoted("GOOGLE_WEB_CLIENT_ID", "1053755940737-1bg1t7jttli4mqkbtle6e0796vi3m68o.apps.googleusercontent.com"),
        )
        buildConfigField(
            "String",
            "PRODUCER_CONSOLE_URL",
            quoted("PRODUCER_CONSOLE_URL", "https://tv.bqsqwad.com/producer"),
        )
    }

    // Two store versions of the same app, built by separate workflows:
    // "play" for Google Play (Google Play Billing) and "amazon" for the Amazon Appstore on
    // Fire TV and Fire tablets (Amazon In-App Purchasing). Wallet top-ups use the store's own payments.
    flavorDimensions += "store"
    productFlavors {
        create("play") {
            dimension = "store"
            buildConfigField("String", "STORE", "\"play\"")
        }
        create("amazon") {
            dimension = "store"
            buildConfigField("String", "STORE", "\"amazon\"")
            // Fire TV and Fire tablets are ARM devices. Leaving out the x86 emulator
            // libraries keeps the Amazon APK small enough for the Appstore upload.
            ndk {
                abiFilters += listOf("armeabi-v7a", "arm64-v8a")
            }
        }
    }

    buildTypes {
        debug {}

        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
            signingConfig =
                signingConfigs.create("release") {
                    val keystorePath = System.getenv("ANDROID_KEYSTORE_PATH")
                    if (!keystorePath.isNullOrBlank()) {
                        storeFile = file(keystorePath)
                        storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
                        keyAlias = System.getenv("ANDROID_KEY_ALIAS")
                        keyPassword = System.getenv("ANDROID_KEY_PASSWORD")
                    }
                }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    packaging {
        resources.excludes += "/META-INF/{AL2.0,LGPL2.1}"
        // The Amazon build is a single APK, so compress its native libraries to roughly
        // halve the download. Google Play builds keep the default (uncompressed) packaging.
        jniLibs.useLegacyPackaging =
            gradle.startParameter.taskNames.any { it.contains("Amazon", ignoreCase = true) }
    }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2025.12.00"))
    implementation("androidx.core:core-ktx:1.17.0")
    // Free device-to-device watch party calls (Google WebRTC, packaged on Maven Central).
    implementation("io.getstream:stream-webrtc-android:1.3.8")
    implementation("androidx.activity:activity-compose:1.12.1")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.10.0")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.10.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    implementation("androidx.navigation:navigation-compose:2.9.6")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    debugImplementation("androidx.compose.ui:ui-tooling")
    implementation("androidx.hilt:hilt-navigation-compose:1.3.0")
    implementation("com.google.dagger:hilt-android:2.57.2")
    ksp("com.google.dagger:hilt-compiler:2.57.2")
    implementation("androidx.room:room-runtime:2.8.4")
    implementation("androidx.room:room-ktx:2.8.4")
    ksp("androidx.room:room-compiler:2.8.4")
    implementation("androidx.datastore:datastore-preferences:1.2.0")
    implementation("com.squareup.retrofit2:retrofit:3.0.0")
    implementation("com.squareup.retrofit2:converter-moshi:3.0.0")
    implementation("com.squareup.okhttp3:okhttp:5.3.2")
    implementation("com.squareup.okhttp3:logging-interceptor:5.3.2")
    implementation("com.squareup.moshi:moshi-kotlin:1.15.2")
    implementation("io.coil-kt:coil-compose:2.7.0")
    implementation(platform("com.google.firebase:firebase-bom:34.5.0"))
    implementation("com.google.firebase:firebase-auth")
    implementation("com.google.firebase:firebase-appcheck-playintegrity")
    implementation("com.google.firebase:firebase-messaging")
    implementation("com.google.firebase:firebase-crashlytics")
    implementation("com.google.firebase:firebase-analytics")
    implementation("androidx.credentials:credentials:1.5.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.5.0")
    implementation("com.google.android.libraries.identity.googleid:googleid:1.1.1")
    implementation("androidx.media3:media3-exoplayer:1.8.0")
    implementation("androidx.media3:media3-exoplayer-hls:1.8.0")
    implementation("androidx.media3:media3-exoplayer-dash:1.8.0")
    implementation("androidx.media3:media3-ui:1.8.0")
    implementation("androidx.media3:media3-session:1.8.0")
    implementation("androidx.browser:browser:1.9.0")
    // Google Play in-app updates: tells viewers whenever a new version is out.
    implementation("com.google.android.play:app-update:2.1.0")
    implementation("com.google.android.gms:play-services-cast-framework:22.0.0")
    implementation("androidx.mediarouter:mediarouter:1.8.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    "playImplementation"("com.android.billingclient:billing-ktx:8.1.0")
    "amazonImplementation"("com.amazon.device:amazon-appstore-sdk:3.0.9")
    implementation("com.google.android.play:integrity:1.5.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.10.2")
    testImplementation("androidx.arch.core:core-testing:2.2.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation("androidx.test:rules:1.6.1")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.7.0")
    androidTestImplementation(platform("androidx.compose:compose-bom:2025.12.00"))
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
}

detekt {
    buildUponDefaultConfig = true
    config.setFrom(files("$rootDir/detekt.yml"))
}

tasks.register("verifyReleaseFirebaseConfig") {
    doLast {
        val config = file("google-services.json")
        if (!config.exists() || config.length() == 0L) {
            throw GradleException(
                "Release builds require android/app/google-services.json from Firebase project bq-sqwad-tv.",
            )
        }
    }
}

tasks
    .matching {
        it.name.contains("Release", ignoreCase = true) && it.name.startsWith("pre")
    }.configureEach {
        dependsOn("verifyReleaseFirebaseConfig")
    }
