import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { mobileRoot } from "./prepare-native.mjs";

const read = (file) => readFileSync(join(mobileRoot, file), "utf8");
const check = (condition, message) => { if (!condition) throw new Error(message); };
const cfg = JSON.parse(read("capacitor.config.json"));
check(cfg.appId === "com.novariumai.app", "App identifier changed");
check(!cfg.server.url && cfg.server.hostname === "localhost" && cfg.server.androidScheme === "https" && cfg.server.cleartext === false, "Unexpected remote origin or cleartext allowance");
check(!cfg.server.allowNavigation?.length && cfg.android.useLegacyBridge === false, "Unexpected navigation or legacy bridge");
check(cfg.plugins.CapacitorCookies.disabled === true && cfg.plugins.CapacitorHttp.disabled === true &&
  cfg.displayFeatures.polyfill === false && !cfg.plugins.PushNotifications, "Unsafe native plugin configuration");
check(existsSync(join(mobileRoot, cfg.webDir, cfg.server.errorPath)), "Offline fallback missing");
for (const platform of process.argv.slice(2).length ? process.argv.slice(2) : ["android", "ios"]) {
  if (platform === "android") {
    const gradle = read("android/variables.gradle");
    check(/compileSdkVersion\s*=\s*37\b/u.test(gradle) && /targetSdkVersion\s*=\s*37\b/u.test(gradle), "Android target SDK is not 37");
    check(/androidxWebkitVersion\s*=\s*['"]1\.17\.1['"]/u.test(gradle), "Pinned AndroidX WebKit version changed");
    const appGradle = read("android/app/build.gradle");
    check(appGradle.includes('implementation "androidx.webkit:webkit:${rootProject.ext.androidxWebkitVersion}"'), "App Gradle does not directly consume pinned WebKit");
    check(/applicationId "com\.novariumai\.app"/u.test(appGradle), "Android application ID changed");
    check(/targetSdk\s*=\s*rootProject\.ext\.targetSdkVersion/u.test(appGradle), "App Gradle does not consume targetSdk 37");
    const manifest = read("android/app/src/main/AndroidManifest.xml");
    check(manifest.includes('android:allowBackup="false"'), "Android app backup not disabled");
    check(!/android\.permission\.(INTERNET|CAMERA|RECORD_AUDIO|POST_NOTIFICATIONS)/u.test(manifest), "Offline pilot has native network/media/push permission");
    const guardDir = "android/app/src/main/java/com/novariumai/app";
    for (const file of ["MainActivity.java", "SafeCapacitorWebView.java"]) {
      check(read(guardDir + "/" + file) === read("native/android/" + file), `Generated ${file} differs from reviewed guard`);
    }
    check(read("android/app/src/main/res/layout/capacitor_bridge_layout_main.xml") === read("native/android/capacitor_bridge_layout_main.xml"), "Fail-closed WebView layout not installed");
    const bridge = read("node_modules/@capacitor/android/capacitor/src/main/java/com/getcapacitor/Bridge.java");
    check(bridge.indexOf("this.msgHandler = new MessageHandler") >= 0 &&
      bridge.indexOf("this.msgHandler = new MessageHandler") < bridge.indexOf("this.loadWebView();"), "Pinned bridge initialization order changed");
    const plugins = JSON.parse(read("android/app/src/main/assets/capacitor.plugins.json"));
    check(plugins.length === 0, "Offline pilot unexpectedly registered an npm native plugin");
  } else if (platform === "ios") {
    const project = read("ios/App/App.xcodeproj/project.pbxproj");
    check(/IPHONEOS_DEPLOYMENT_TARGET = 16\.0;/u.test(project), "Unexpected iOS deployment target");
    check(/PRODUCT_BUNDLE_IDENTIFIER = com\.novariumai\.app;/u.test(project), "iOS bundle identifier changed");
    check(existsSync(join(mobileRoot, "ios/App/App/App.swift")) && existsSync(join(mobileRoot, "ios/App/App/SceneDelegate.swift")), "UIScene native template missing");
    const plist = read("ios/App/App/Info.plist");
    check(!/NS(Microphone|Camera)UsageDescription/u.test(plist), "Offline pilot unexpectedly requests media access");
    check(!read("ios/App/CapApp-SPM/Package.swift").includes("CapacitorPushNotifications"), "Offline pilot unexpectedly registered push plugin");
  } else throw new Error("Choose android or ios");
  const builtConfig = JSON.parse(read(platform === "android"
    ? "android/app/src/main/assets/capacitor.config.json" : "ios/App/App/capacitor.config.json"));
  check(!builtConfig.server?.url && builtConfig.server?.hostname === "localhost" &&
    builtConfig.server?.cleartext === false && builtConfig.android?.useLegacyBridge === false &&
    builtConfig.plugins?.CapacitorCookies?.disabled === true && builtConfig.plugins?.CapacitorHttp?.disabled === true &&
    builtConfig.displayFeatures?.polyfill === false, "Generated offline config mismatch");
  console.log(`${platform}: native template verified (not a compiled/device test)`);
}
