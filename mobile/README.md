# NovariumAI — Capacitor mobile compile pilot

Запазен app ID: `com.novariumai.app`. Бъдещият продукт ще използва
съществуващия сайт/backend `https://novariumai.com` (само неактивна
референция в този етап). Без ново приложение, FlutterFlow, нов сървър или
платен акаунт. Тук компилираме **само локална офлайн основа**. Не монтираме
реалния сайт, профили, социална мрежа, отдалечени iframe-и или OAuth.
Няма push, камера, микрофон, нативен HTTP/cookie plugin, store release или
обещание за готово потребителско приложение.

## Възпроизводими вътрешни сборки

- Node **24.24.0** за mobile/ (Capacitor 9 изисква Node 24+; backend не се
  мигрира от Node 22).
- Capacitor 9.2.1 е фиксиран в package-lock.json. Няма допълнителен native plugin.
- Android: JDK 21, Android Studio със SDK **37.0**, минимум Android 8 (API 26).
  Настрой `ANDROID_HOME` и инсталирай `platforms;android-37.0`,
  `build-tools;37.0.0` след преглед и приемане на официалния SDK лиценз.
  Скриптовете не приемат нови лицензи автоматично.
- iOS: macOS с **Xcode 27**, iOS SDK 27, минимум iOS 16. Нативният SwiftUI/
  UIScene шаблон се генерира от Capacitor, не от FlutterFlow.
- Не поставяй ключове, provisioning profiles, Google/Firebase config или
  токени в Git.

```bash
cd mobile
npm ci --no-audit --no-fund
npm test
npm run prepare:android
npm run verify:native -- android
npm run build:android       # debug APK + неподписан release AAB
# На Mac с Xcode 27:
npm run prepare:ios
npm run verify:native -- ios
npm run build:ios           # unsigned simulator App.app, НЕ .ipa
```

`prepare` генерира нативния проект от фиксирания CLI ако липсва, sync-ва
пакета и инсталира проверен Android guard. Преди Bridge initialization
изисква `WEB_MESSAGE_LISTENER` и собствен WebView layout; иначе показва само
нативен текст. Ако listener setup се провали, нативният `addJavascriptInterface`
fallback хвърля грешка, вместо да стане достъпен за произволни frames. Само
локалният HTTPS `localhost` е допустим за programmatic Android navigation.
Пилотът е за **чиста инсталация на синтетично тестово устройство**; не го
инсталирай върху предишна версия с реални данни. Android guard блокира и
непразен запазен `CAP_SERVER_PATH`, без да трие предишна информация.
Премахнати са Internet, media и push permissions от app manifest, Android
`allowBackup=false`; нативните Cookies/HTTP и display-features polyfill са
изключени. Пакетира се единствено неперсонален HTML екран с CSP без връзки,
скриптове, форми или iframe. Екранът не показва или кешира разговори; това не
доказва изтриване на други данни на устройството. `verify:native` проверява
точните конфигурация, Java guard, layout и генерирани файлове, **не доказва
компилация или работа на устройство**. Реален Android тест на стар/нов
WebView и симулиран listener failure е следващият задължителен етап.

В GitHub Actions workflow **Build NovariumAI internal mobile test artifacts**
компилира Android и iOS само при PR с промени в `mobile/**` или този workflow.
Стандартните runner-и `ubuntu-24.04` и `xcode-27` са безплатни за public repo
(проверено: sunchron-backend е public). Ubuntu образът съдържа SDK 37.0 и
build-tools 37.0.0; проверката изисква предварително приета SDK лицензия,
без автоматично приемане. Ако инструментите липсват, build-ът спира.
След Android компилация проверката инспектира реалния debug APK чрез AAPT2
и изисква target SDK 37 и липса на network/media/push permissions в
Gradle-merged debug и release manifests (не само в source manifest). PR проверката не качва артефакти. Само при ръчно стартиране (Android/iOS/both)
качва вътрешни артефакти за 1 ден. Не стартирай ръчно без одобрение и
провери разходите отново, ако repo стане private. Няма store upload или deploy.
Debug APK се инсталира на тестов Android; неподписаният AAB не се качва в
Google Play; simulator .app не се инсталира на iPhone.

## Необходими преди реално разпространение

| Област | Текущо положение / тест за приемане |
| --- | --- |
| Native shell | Тази основа не зарежда `novariumai.com` и не може да влиза в профил. Не променяй `server.url` или `allowNavigation`, за да заобиколиш ограничението. Необходим е отделно одобрен локален UI bundle с минимален adapter към същия backend, threat model и real-device проверка на modern listener, неподдържан WebView и listener setup exception. |
| Cold start, offline, viewport | Статичен екран; след реална компилация провери първо пускане, airplane mode, малък екран, safe areas, завъртане, възстановяване на процеса. Няма проверен native login или реален чат в този етап. |
| Вход | Google забранява OAuth във вграден WebView. Нужен е системен браузър или native sign-in с отделни OAuth clients и защитен еднократен server-side handoff към app с проверка на state/PKCE, app link/associated domain и върнатата сесия; не прехвърляй токени чрез URL. До тогава потребителят ползва реалния сайт отделно в browser/PWA. |
| Известия | Съществуващият backend `/api/dm/push-token` приема FCM токен, SW може да обработва web push, но няма пълна клиентска регистрация и сигурно откачане на конкретно устройство при logout/account switch. Android изисква Firebase app config за точния ID, iOS native push plugin получава APNs (не FCM) токен, нужни са APNs capability/callback + правилен APNs/FCM bridge. Push plugin не е регистриран в този етап. Първо сигурно account/device обвързване, revoke/token refresh и lock-screen privacy; после тест foreground/background/killed: два тестови профила, DM и обаждане със звук, tap/cold start, logout и смяна на профил. |
| Глас/видео | Сайтът вече използва MediaRecorder/getUserMedia и WebRTC; native пилотът не иска тези permissions. Диктовка, камера, отказ/повторно разрешение, speaker/headset и разговори през Wi-Fi/mobile data се тестват в отделен одобрен adapter. Push не гарантира native incoming-call screen или always-on VoIP; това е отделен capability. |
| Store release | Capacitor описва `server.url` като development/live reload, не production. За продуктова версия трябва локален UI bundle + защитен API/session bridge към същия backend (без ново приложение), собствена стойност за native потребителя, app icons/splash, accessibility/privacy/signing; App Store 4.2 не обещава приемане на web wrapper. Отделно законно подписване, developer verification, подходящ вход (вкл. Sign in with Apple ако се изисква от 4.8) и тестов канал. |

Официални ориентири:
- [Capacitor 9 / environment setup](https://capacitorjs.com/docs/getting-started/environment-setup)
  и [updating to 9](https://capacitorjs.com/docs/updating/9-0)
- [Capacitor configuration / server URL](https://capacitorjs.com/docs/config)
- [Google Play target API level](https://support.google.com/googleplay/android-developer/answer/11926878)
  (нови приложения/updates минимум API 36; този шаблон API 37)
- [Apple submitting](https://developer.apple.com/app-store/submitting/)
  (от април 2027 iOS SDK 27+)
- [Google OAuth policies](https://developers.google.com/identity/protocols/oauth2/policies)
- [Push Notifications](https://capacitorjs.com/docs/apis/push-notifications)
- [Apple App Review](https://developer.apple.com/app-store/review/guidelines/)
- [GitHub standard runners / xcode-27](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)
- [Ubuntu 24.04 runner image SDK list](https://github.com/actions/runner-images/blob/main/images/ubuntu/Ubuntu2404-Readme.md?plain=1)
