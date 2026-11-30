# NovariumAI — Мобилни приложения (Google Play, Huawei AppGallery, Apple App Store)

Този Capacitor проект обвива `https://novariumai.com` в нативни приложения с 1 обща кодова база.

## 1. Подготовка (еднократно)
```bash
cd mobile
npm install
npm run add:android
npm run add:ios
npm run sync
```

## 2. Google Play (.aab) и Huawei AppGallery (.apk / .aab)
1. Отвори `npm run open:android` (Android Studio).
2. `Build → Generate Signed Bundle / APK`:
   - За **Google Play Console** (\$25 еднократно): качи `.aab`.
   - За **Huawei AppGallery** (\$0 безплатно): качи същия `.aab` или `.apk`.

## 3. Apple App Store (.ipa)
1. На Mac (или чрез GitHub Actions macOS runner) отвори `npm run open:ios` (Xcode).
2. Избери своя Apple Developer акаунт (\$99/год.) → `Product → Archive → Distribute App → App Store Connect`.
