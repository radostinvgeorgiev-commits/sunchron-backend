# Мобилен вход: първи етап, изключен по подразбиране

Използва съществуващото Google приложение и Identity Platform. Уеб входът и
работещите уеб сесии не се променят. Мобилният OAuth има отделна временна
бисквитка само в системния браузър. Няма достъп до нея от Flutter.

1. Приложението генерира независими случайни `state` (32 случайни байта,
   base64url без padding) и PKCE `code_verifier` (най-малко 32 случайни байта,
   base64url без padding); пази ги до края на текущия опит (до 10 минути).
2. Отваря в системния браузър
   `https://novariumai.com/api/auth/mobile/start?code_challenge_method=S256&code_challenge=<base64url(SHA256(verifier))>&state=<state>`.
   Бекендът при нужда отваря собствения домейн, на който Google вече връща.
3. След Google: HTTPS `https://novariumai.com/mobile-callback?code=...&state=...`.
   Провери точния домейн, път и равенството с оригиналния `state`. При
   `error=cancelled` или `error=sign_in_failed` не обменяй код. Пропусни чужди,
   стари и повторни линкове. Callback-ът няма Google токен или Google код.
4. `POST https://novariumai.com/api/auth/mobile/token`, JSON
   `{"code":"...","code_verifier":"..."}`. Кодът изтича след 90 секунди и
   се ползва веднъж. Отговорът е `access_token`, `token_type: "Bearer"`,
   `expires_in` (секунди). Не пращай токена в URL и не го включвай в debug
   console или crash отчети. Пази го в Keychain/Keystore; изчисти при изход.
5. С `Authorization: Bearer <access_token>` позволените GET заявки са
   `/chat/models`, `/memory/conversations`, `/memory/conversation/:sessionId`.
   Използват същата проверка на акаунта и същото пространство за памет.
   При 401 изчисти сесията и започни вход отново; при 503 предложи повторен
   опит. В този етап няма refresh token и POST /chat/chat още не е разрешен
   за този вход.

Преди включване на `NOVARIUM_MOBILE_SIGN_IN=on`: потвърди точния Android
package ID и SHA-256 отпечатъка на сертификата за тестовия APK, както и Apple
Team ID и действителния iOS bundle ID. Настрой двата `.well-known` файла само
за потвърдените идентификатори; association за `/mobile-callback`. Настрой
и провери Firestore TTL за timestamp полето `expiresAt` на колекцията
`novarium-mobile-sign-in-v1` (изтеклите кодове не работят, дори преди
физическото изтриване). Не активирай без одобрение и проверка на тестовите
инсталации. Потвърди на поне Android и iPhone: Google → връщане → стар разговор;
друг акаунт да не може да прочете същия разговор. Провери повторен опит
след отказ и съществуващия уеб вход.
