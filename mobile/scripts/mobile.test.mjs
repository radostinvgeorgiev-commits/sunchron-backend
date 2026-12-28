import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mobileRoot, hardenAndroidManifest, setAndroidTargetSdk, setAndroidWebkitDependency } from "./prepare-native.mjs";
import { assertOfflinePermissions, assertTargetSdk37 } from "./verify-android-artifacts.mjs";

const read = (file) => readFileSync(join(mobileRoot, file), "utf8");

test("mobile lockfile pins every native runtime and plugin on supported Node 24", () => {
  const pkg = JSON.parse(read("package.json"));
  const lock = JSON.parse(read("package-lock.json"));
  assert.equal(pkg.engines.node, ">=24.24.0 <25");
  assert.deepEqual(lock.packages[""].dependencies, pkg.dependencies);
  for (const [name, version] of Object.entries(pkg.dependencies)) {
    assert.match(version, /^9\.\d+\.\d+$/u);
    assert.equal(lock.packages[`node_modules/${name}`].version, version);
    assert.match(lock.packages[`node_modules/${name}`].integrity, /^sha512-/u);
  }
  assert.equal(lock.packages["node_modules/@capacitor/cli"].engines.node, ">=24.0.0");
});

test("compile-only shell has no remote origin, auth, plugin or data exposure", () => {
  const config = JSON.parse(read("capacitor.config.json"));
  assert.equal(config.appId, "com.novariumai.app");
  assert.equal(config.server.url, undefined);
  assert.equal(config.server.hostname, "localhost");
  assert.equal(config.server.androidScheme, "https");
  assert.equal(config.server.cleartext, false);
  assert.equal(config.android.allowMixedContent, false);
  assert.equal(config.android.useLegacyBridge, false);
  assert.ok(!config.server.allowNavigation?.length);
  assert.equal(config.plugins.CapacitorCookies.disabled, true);
  assert.equal(config.plugins.CapacitorHttp.disabled, true);
  assert.equal(config.displayFeatures.polyfill, false);
  assert.equal(config.plugins.PushNotifications, undefined);
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.dependencies["@capacitor/push-notifications"], undefined);
  const page = read(`www/${config.server.errorPath}`);
  assert.match(page, /viewport-fit=cover/u);
  assert.match(page, /Content-Security-Policy/u);
  assert.match(page, /connect-src 'none'/u);
  assert.match(page, /novariumai\.com/u); // inert human-readable future backend
  assert.doesNotMatch(page, /href=|src=|localStorage|indexedDB|fetch\(|<script|<iframe|<form/u);
});

test("generated Android manifest has no network/media/push permissions and disables app-data backup", () => {
  const template = '<manifest>\n<application android:allowBackup="true"></application>\n<uses-permission android:name="android.permission.INTERNET" />\n</manifest>';
  const changed = hardenAndroidManifest(template);
  assert.match(changed, /android:allowBackup="false"/u);
  assert.doesNotMatch(changed, /android\.permission\.(INTERNET|CAMERA|RECORD_AUDIO|POST_NOTIFICATIONS)/u);
  assert.equal(hardenAndroidManifest(changed), changed);
  assert.throws(() => hardenAndroidManifest("<manifest></manifest>"), /Unexpected native template/u);
});

test("Android guards prevent legacy interface fallback before bridge load", () => {
  const activity = read("native/android/MainActivity.java");
  const guard = read("native/android/SafeCapacitorWebView.java");
  const layout = read("native/android/capacitor_bridge_layout_main.xml");
  assert.match(layout, /com\.novariumai\.app\.SafeCapacitorWebView/u);
  assert.ok(activity.indexOf("WEB_MESSAGE_LISTENER") < activity.indexOf("super.load();"));
  assert.ok(activity.indexOf("CAP_SERVER_PATH") < activity.indexOf("super.load();"));
  assert.match(activity, /priorPath != null && !priorPath.isEmpty\(\)/u);
  assert.match(activity, /!\(view instanceof SafeCapacitorWebView\)/u);
  assert.match(activity, /catch \(RuntimeException blocked\)[\s\S]*showBlocked\(\);/u);
  assert.match(guard, /void addJavascriptInterface\(Object object, String name\)[\s\S]*throw new SecurityException/u);
  assert.doesNotMatch(guard, /super\.addJavascriptInterface/u);
  assert.match(guard, /!"https"\.equals\(uri\.getScheme\(\)\) \|\| !"localhost"\.equals/u);
  assert.equal((guard.match(/requireLocal\(url\);/gu) || []).length, 2);
});

test("mobile PR gate is scoped and standard runners compile without signing or publishing", () => {
  const workflow = read("../.github/workflows/mobile-build.yml");
  assert.match(workflow, /pull_request:[\s\S]*paths:[\s\S]*"mobile\/\*\*"[\s\S]*"\.github\/workflows\/mobile-build\.yml"/u);
  assert.match(workflow, /workflow_dispatch:/u);
  assert.doesNotMatch(workflow, /\n  (push|schedule):/u);
  assert.match(workflow, /node-version: "24\.24\.0"/u);
  assert.match(workflow, /platforms\/android-37\.0\/android\.jar/u);
  assert.match(workflow, /licenses\/android-sdk-license/u);
  assert.match(workflow, /runs-on: ubuntu-24\.04/u);
  assert.match(workflow, /runs-on: xcode-27/u);
  assert.equal((workflow.match(/uses: actions\/upload-artifact@v7\n\s+if: github\.event_name == 'workflow_dispatch'/gu) || []).length, 2);
  assert.equal((workflow.match(/retention-days: 1/gu) || []).length, 2);
  assert.doesNotMatch(workflow, /secrets\.|app-store-connect|fastlane|google-play-deploy|sdkmanager --licenses|yes \|/u);
});

test("Android build stops before project generation when the SDK licence is absent", (t) => {
  const sdk = mkdtempSync(join(tmpdir(), "novarium-mobile-sdk-fixture-"));
  t.after(() => rmSync(sdk, { recursive: true, force: true }));
  mkdirSync(join(sdk, "platforms/android-37.0"), { recursive: true });
  mkdirSync(join(sdk, "build-tools/37.0.0"), { recursive: true });
  // Only test preflight. These are empty synthetic paths, not SDK files.
  writeFileSync(join(sdk, "platforms/android-37.0/android.jar"), "");
  writeFileSync(join(sdk, "build-tools/37.0.0/aapt2" + (process.platform === "win32" ? ".exe" : "")), "");
  const result = spawnSync(process.execPath, ["scripts/build-native.mjs", "android"], {
    cwd: mobileRoot, encoding: "utf8", env: { ...process.env, ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Android SDK license has not been accepted/u);
  assert.doesNotMatch(result.stdout, /Prepared android template/u);
});

test("artifact gate rejects merged or compiled network, media and push permissions", () => {
  assert.doesNotThrow(() => assertOfflinePermissions("package: com.novariumai.app", "fixture"));
  for (const permission of ["INTERNET", "ACCESS_NETWORK_STATE", "ACCESS_WIFI_STATE", "CAMERA", "RECORD_AUDIO", "POST_NOTIFICATIONS"]) {
    assert.throws(() => assertOfflinePermissions(`uses-permission: name='android.permission.${permission}'`, "fixture"), /unexpectedly requests/u);
  }
  assert.throws(() => assertOfflinePermissions("com.google.android.c2dm.permission.RECEIVE", "fixture"), /unexpectedly requests/u);
});

test("target SDK is consumed in generated app Gradle and required in compiled manifests", () => {
  const template = "defaultConfig {\n        minSdkVersion rootProject.ext.minSdkVersion\n    }";
  const updated = setAndroidTargetSdk(template);
  assert.match(updated, /targetSdk = rootProject.ext.targetSdkVersion/u);
  assert.equal(setAndroidTargetSdk(updated), updated);
  assert.throws(() => setAndroidTargetSdk("unexpected"), /Unexpected native template/u);
  assert.doesNotThrow(() => assertTargetSdk37('<uses-sdk android:targetSdkVersion="37"/>', "fixture"));
  assert.doesNotThrow(() => assertTargetSdk37("targetSdkVersion:'37.0'", "fixture"));
  assert.throws(() => assertTargetSdk37('<uses-sdk android:targetSdkVersion="36"/>', "fixture"), /not 37/u);
});

test("app directly consumes the same pinned AndroidX WebKit dependency as Capacitor", () => {
  const template = "dependencies {\n    implementation project(':capacitor-android')\n}";
  const updated = setAndroidWebkitDependency(template);
  assert.match(updated, /implementation "androidx\.webkit:webkit:\$\{rootProject\.ext\.androidxWebkitVersion\}"/u);
  assert.equal(setAndroidWebkitDependency(updated), updated);
  assert.throws(() => setAndroidWebkitDependency("unexpected"), /Unexpected native template/u);
  assert.throws(() => setAndroidWebkitDependency(template + '\nimplementation "androidx.webkit:webkit:2.0.0"'), /Unexpected Android WebKit/u);
  assert.throws(() => setAndroidWebkitDependency(updated + '\nimplementation "androidx.webkit:webkit:2.0.0"'), /Duplicate Android WebKit/u);
});
