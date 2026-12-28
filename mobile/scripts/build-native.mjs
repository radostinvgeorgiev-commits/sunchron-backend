import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { mobileRoot, prepareNative } from "./prepare-native.mjs";
import { verifyAndroidArtifacts } from "./verify-android-artifacts.mjs";

const platform = process.argv[2];
if (!["android", "ios"].includes(platform)) throw new Error("Choose android or ios.");
function run(command, args, cwd = mobileRoot) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.status !== 0 || result.error) throw new Error(`Build command failed: ${command}`);
}
if (platform === "android") {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  // API 37 is published as the minor-version platform android-37.0;
  // some SDK installations may use the older directory spelling.
  if (!sdk || !["android-37.0", "android-37"].some((platform) =>
    existsSync(join(sdk, "platforms", platform, "android.jar")))) {
    throw new Error("Android SDK platform 37.0 missing. Install platforms;android-37.0 and configure ANDROID_HOME (JDK 21).");
  }
  if (!existsSync(join(sdk, "build-tools/37.0.0/aapt2" + (process.platform === "win32" ? ".exe" : "")))) {
    throw new Error("Android SDK build-tools 37.0.0 missing; install them with the official SDK manager after accepting its license.");
  }
  const licence = join(sdk, "licenses/android-sdk-license");
  if (!existsSync(licence) || statSync(licence).size === 0) {
    throw new Error("Android SDK license has not been accepted. Review it in Android Studio/SDK Manager; this script never accepts it.");
  }
  prepareNative(platform);
  run(process.execPath, ["scripts/verify-native.mjs", platform]);
  const gradleArgs = ["--no-daemon", "assembleDebug", "bundleRelease"];
  const project = join(mobileRoot, platform);
  if (process.platform === "win32") {
    // .bat files need cmd.exe on Windows; every argument is fixed.
    run(process.env.ComSpec || "cmd.exe", ["/d", "/c", "gradlew.bat", ...gradleArgs], project);
  } else {
    run("./gradlew", gradleArgs, project);
  }
  verifyAndroidArtifacts(sdk);
} else {
  if (process.platform !== "darwin") throw new Error("iOS compile requires macOS and Xcode 27.");
  const xcode = spawnSync("xcodebuild", ["-version"], { encoding: "utf8" });
  if (xcode.status !== 0 || !/^Xcode 27(?:\.|\s)/mu.test(xcode.stdout)) {
    throw new Error("Select an installed Xcode 27 toolchain with xcode-select or DEVELOPER_DIR.");
  }
  prepareNative(platform);
  run(process.execPath, ["scripts/verify-native.mjs", platform]);
  const derived = join(mobileRoot, "build/ios-simulator");
  mkdirSync(derived, { recursive: true });
  run("xcodebuild", [
    "-project", "ios/App/App.xcodeproj",
    "-scheme", "App",
    "-configuration", "Debug",
    "-sdk", "iphonesimulator",
    "-destination", "generic/platform=iOS Simulator",
    "-derivedDataPath", derived,
    "CODE_SIGNING_ALLOWED=NO",
    "build",
  ]);
}
