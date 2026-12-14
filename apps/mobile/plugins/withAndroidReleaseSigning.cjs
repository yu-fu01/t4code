const { withAppBuildGradle } = require("expo/config-plugins");

const RELEASE_SIGNING_CONFIG = `
        release {
            storeFile file(System.getenv("T4_ANDROID_KEYSTORE_PATH"))
            storePassword System.getenv("T4_ANDROID_KEYSTORE_PASSWORD")
            keyAlias System.getenv("T4_ANDROID_KEY_ALIAS")
            keyPassword System.getenv("T4_ANDROID_KEY_PASSWORD")
        }`;

/**
 * Configures Android release signing when T4_ANDROID_KEYSTORE_* env vars are present
 * so CI builds share a fixed signing key and support in-place APK upgrades.
 */
module.exports = function withAndroidReleaseSigning(config) {
  return withAppBuildGradle(config, (nextConfig) => {
    const hasKeystoreEnv = Boolean(
      process.env.T4_ANDROID_KEYSTORE_PATH &&
      process.env.T4_ANDROID_KEYSTORE_PASSWORD &&
      process.env.T4_ANDROID_KEY_ALIAS &&
      process.env.T4_ANDROID_KEY_PASSWORD,
    );
    if (!hasKeystoreEnv) return nextConfig;

    let contents = nextConfig.modResults.contents;
    if (!contents.includes("T4_ANDROID_KEYSTORE_PATH")) {
      contents = contents.replace(
        /(signingConfigs\s*\{\s*debug\s*\{[\s\S]*?\n\s*\})/,
        `$1${RELEASE_SIGNING_CONFIG}`,
      );
    }
    contents = contents.replace(
      /(buildTypes\s*\{[\s\S]*?release\s*\{[\s\S]*?)signingConfig\s+signingConfigs\.debug/,
      "$1signingConfig signingConfigs.release",
    );
    nextConfig.modResults.contents = contents;
    return nextConfig;
  });
};
