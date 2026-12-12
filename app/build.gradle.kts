plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}
if (file("google-services.json").exists() || (file("src/customer/google-services.json").exists() && file("src/staff/google-services.json").exists())) {
    apply(plugin = "com.google.gms.google-services")
}
android {
    namespace = "ru.khlebkroshka.app"
    compileSdk = 35
    defaultConfig {
        applicationId = "ru.khlebkroshka.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 2
        versionName = "2.0.0"
    }
    flavorDimensions += "audience"
    productFlavors {
        create("customer") {
            dimension = "audience"
            resValue("string", "app_name", "Хлеб & Крошка")
        }
        create("staff") {
            dimension = "audience"
            applicationIdSuffix = ".staff"
            resValue("string", "app_name", "Хлеб & Крошка · Сотрудники")
        }
    }
    buildFeatures { compose = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}
dependencies {
    implementation(platform("androidx.compose:compose-bom:2024.12.01"))
    implementation("androidx.activity:activity-compose:1.10.0")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation(platform("com.google.firebase:firebase-bom:33.7.0"))
    implementation("com.google.firebase:firebase-auth")
    implementation("com.google.firebase:firebase-firestore")
    implementation("com.google.firebase:firebase-messaging")
    implementation("com.google.firebase:firebase-functions")
    implementation("io.coil-kt:coil-compose:2.7.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-play-services:1.9.0")
    testImplementation("junit:junit:4.13.2")
}
