import { existsSync, readFileSync, writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

export const mobileRoot = fileURLToPath(new URL("../", import.meta.url));

export function replaceExactlyOnce(value, anchor, replacement) {
  if (value.split(anchor).length !== 2) throw new Error(`Unexpected native template anchor: ${anchor}`);
  return value.replace(anchor, replacement);
}

export function hardenAndroidManifest(value) {
  if (!value.includes('android:allowBackup="false"')) {
    value = replaceExactlyOnce(value, 'android:allowBackup="true"', 'android:allowBackup="false"');
  }
  // Compile-only shell deliberately has no internet/media/push permissions.
  for (const permission of ["INTERNET", "CAMERA", "RECORD_AUDIO", "POST_NOTIFICATIONS"]) {
    value = value.replace(new RegExp(`^[ \t]*<uses-permission android:name="android\\.permission\\.${permission}"\\s*/>\\r?\\n`, "gmu"), "");
  }
  for (const feature of ["camera", "microphone"]) {
    value = value.replace(new RegExp(`^[ \t]*<uses-feature android:name="android\\.hardware\\.${feature}" android:required="false"\\s*/>\\r?\\n`, "gmu"), "");
  }
  return value;
}

export function setAndroidTargetSdk(value) {
  const declaration = "targetSdk = rootProject.ext.targetSdkVersion";
  if (value.includes(declaration)) return value;
  return replaceExactlyOnce(value, "minSdkVersion rootProject.ext.minSdkVersion",
    "minSdkVersion rootProject.ext.minSdkVersion\n        " + declaration);
}

export function setAndroidWebkitDependency(value) {
  // MainActivity uses AndroidX WebKit directly. Capacitor exposes it as its
  // own implementation dependency, not on this app module's compile API.
  const declaration = 'implementation "androidx.webkit:webkit:${rootProject.ext.androidxWebkitVersion}"';
  if (value.includes(declaration)) {
    if (value.split("androidx.webkit:webkit").length !== 2) throw new Error("Duplicate Android WebKit dependency");
    return value;
  }
  if (value.includes("androidx.webkit:webkit")) throw new Error("Unexpected Android WebKit dependency");
  const anchor = "implementation project(':capacitor-android')";
  return replaceExactlyOnce(value, anchor, anchor + "\n    " + declaration);
}

function installAndroidGuard(root) {
  const sources = join(root, "native/android");
  const javaDir = join(root, "android/app/src/main/java/com/novariumai/app");
  const layoutDir = join(root, "android/app/src/main/res/layout");
  mkdirSync(javaDir, { recursive: true });
  mkdirSync(layoutDir, { recursive: true });
  for (const file of ["MainActivity.java", "SafeCapacitorWebView.java"]) {
    copyFileSync(join(sources, file), join(javaDir, file));
  }
  copyFileSync(join(sources, "capacitor_bridge_layout_main.xml"), join(layoutDir, "capacitor_bridge_layout_main.xml"));
}

export function prepareNative(platform, root = mobileRoot) {
  if (!["android", "ios"].includes(platform)) throw new Error("Choose android or ios.");
  const cli = join(root, "node_modules/@capacitor/cli/bin/capacitor");
  const cap = (...args) => {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd: root, stdio: "inherit", env: { ...process.env, CAP_TELEMETRY_DISABLED: "1" },
    });
    if (result.status !== 0 || result.error) throw new Error(`Capacitor ${args.join(" ")} failed.`);
  };
  if (!existsSync(join(root, platform))) {
    cap("add", platform, ...(platform === "ios" ? ["--packagemanager", "SPM"] : []));
  }
  cap("sync", platform);
  if (platform === "android") {
    const target = join(root, "android/app/src/main/AndroidManifest.xml");
    const existing = readFileSync(target, "utf8");
    const updated = hardenAndroidManifest(existing);
    if (updated !== existing) writeFileSync(target, updated);
    const gradle = join(root, "android/app/build.gradle");
    const previousGradle = readFileSync(gradle, "utf8");
    const updatedGradle = setAndroidWebkitDependency(setAndroidTargetSdk(previousGradle));
    if (updatedGradle !== previousGradle) writeFileSync(gradle, updatedGradle);
    installAndroidGuard(root);
  } else {
    const plist = readFileSync(join(root, "ios/App/App/Info.plist"), "utf8");
    if (/NS(Microphone|Camera)UsageDescription/u.test(plist)) {
      throw new Error("Offline iOS pilot must not request media permissions. Regenerate its disposable native template.");
    }
  }
  console.log(`Prepared ${platform} template (offline compile pilot only; no remote auth, signing, or native push).`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) prepareNative(process.argv[2]);
