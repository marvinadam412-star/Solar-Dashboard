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
        versionCode = 2
        versionName = "1.1"

        val urlProperty = (project.findProperty("solarhubUrl") as String?)?.trim().orEmpty()
        val startUrl = if (urlProperty.isEmpty()) "http://192.168.1.50:8080/" else urlProperty
        val lockProperty = (project.findProperty("solarhubLockSettings") as String?)?.trim().orEmpty()
        val lockSettings = lockProperty.equals("true", ignoreCase = true)

        buildConfigField("String", "DEFAULT_URL", "\"$startUrl\"")
        buildConfigField("boolean", "LOCK_SETTINGS", lockSettings.toString())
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
