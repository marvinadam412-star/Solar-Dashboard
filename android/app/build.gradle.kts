plugins {
    id("com.android.application")
}

android {
    namespace = "de.solarhub.tablet"
    compileSdk = 34

    defaultConfig {
        applicationId = "de.solarhub.tablet"
        minSdk = 23
        targetSdk = 34
        versionCode = 1
        versionName = "1.0"
        val startUrl = (project.findProperty("solarhubUrl") as String?) ?: "http://192.168.1.50:8080/"
        buildConfigField("String", "DEFAULT_URL", "\"$startUrl\"")
    }

    buildFeatures {
        buildConfig = true
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    lint {
        abortOnError = false
    }
}
