import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mobileRoot } from "./prepare-native.mjs";

const forbidden = /(?:android\.permission\.(?:INTERNET|ACCESS_NETWORK_STATE|ACCESS_WIFI_STATE|CAMERA|RECORD_AUDIO|POST_NOTIFICATIONS)|com\.google\.android\.c2dm\.permission\.RECEIVE)/u;

export function assertTargetSdk37(value, label) {
  if (!/(?:android:targetSdkVersion="37(?:\.0)?"|targetSdkVersion:'37(?:\.0)?')/u.test(value)) {
    throw new Error(`Compiled Android target SDK is not 37: ${label}`);
  }
}

export function assertOfflinePermissions(value, label) {
  if (forbidden.test(value)) throw new Error(`Offline pilot unexpectedly requests network/media/push permission: ${label}`);
}

function filesUnder(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

export function verifyAndroidArtifacts(sdk, root = mobileRoot) {
  const app = join(root, "android/app/build");
  const aapt = join(sdk, "build-tools/37.0.0/aapt2" + (process.platform === "win32" ? ".exe" : ""));
  const apkFiles = filesUnder(join(app, "outputs/apk/debug")).filter((path) => path.endsWith(".apk"));
  const bundles = filesUnder(join(app, "outputs/bundle/release")).filter((path) => path.endsWith(".aab"));
  if (!apkFiles.length || !bundles.length || bundles.some((path) => statSync(path).size === 0)) {
    throw new Error("Android APK/AAB output missing after build.");
  }
  for (const apk of apkFiles) {
    const result = spawnSync(aapt, ["dump", "permissions", apk], { encoding: "utf8" });
    if (result.status !== 0 || !result.stdout.trim()) throw new Error("Cannot inspect compiled APK permissions.");
    assertOfflinePermissions(result.stdout, apk);
    const badging = spawnSync(aapt, ["dump", "badging", apk], { encoding: "utf8" });
    if (badging.status !== 0 || !badging.stdout.trim()) throw new Error("Cannot inspect compiled APK target SDK.");
    assertTargetSdk37(badging.stdout, apk);
    const packageName = spawnSync(aapt, ["dump", "packagename", apk], { encoding: "utf8" });
    if (packageName.status !== 0 || packageName.stdout.trim() !== "com.novariumai.app") {
      throw new Error("Compiled APK application ID does not match.");
    }
  }
  // Inspect the Gradle-merged manifests as well, including the release AAB's
  // variant. Do not rely only on our unmerged source manifest.
  const intermediate = join(app, "intermediates");
  const manifests = ["merged_manifest", "merged_manifests", "packaged_manifests"]
    .flatMap((folder) => filesUnder(join(intermediate, folder)))
    .filter((path) => path.endsWith(sep + "AndroidManifest.xml"));
  for (const variant of ["debug", "release"]) {
    if (!manifests.some((path) => path.split(sep).includes(variant))) {
      throw new Error(`Cannot find Gradle-merged ${variant} manifest for offline permission check.`);
    }
  }
  for (const manifest of manifests) {
    const value = readFileSync(manifest, "utf8");
    if (!value.includes("<manifest")) throw new Error("Merged manifest is not readable XML.");
    assertOfflinePermissions(value, manifest);
    assertTargetSdk37(value, manifest);
  }
  console.log("Compiled debug APK application ID/permissions and merged debug/release manifests verified (not device tested).");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (!sdk) throw new Error("ANDROID_HOME required for compiled APK inspection.");
  verifyAndroidArtifacts(sdk);
}
