# Google Verification submission package

## Каноничен публичен адрес

- Каноничен сайт и OAuth origin: `https://novariumai.com`.
- Legacy адресът `https://cloudaicore.com` остава само като redirect за
  обратна съвместимост и не е каноничен origin за verification.

## OAuth вход и тесни начални scopes

Първото „Свържи Google“ (`/api/google/connect`) инициира само минималния
набор scopes:

- `openid`
- `email`
- `https://www.googleapis.com/auth/gmail.send`
- `https://www.googleapis.com/auth/calendar.events`
- `https://www.googleapis.com/auth/contacts`

Този стартов grant покрива само базовите функции (календар, контакти,
изпращане), без full mailbox/full drive достъп.

## Отделни опционални стъпки (just-in-time consent)

По-широките scopes се искат само при изрично действие от потребителя и в
отделна стъпка:

- `add=gmail` → `gmail.readonly`, `gmail.compose`, `gmail.modify`
- `add=drive` → `drive.readonly`
- `add=save` → `drive.file` (отделен linked token само за файловете, които
  NovariumAI създава)
- `add=youtube` / `add=publish` / `add=tasks` / `add=photos` → отделни scopes
  за конкретната функция

Сървърът не използва `include_granted_scopes`, за да не слива автоматично
несъвместими или ненужни права в следващ grant.

## Data minimization обосновка за проверката

1. **Най-малко необходими права по подразбиране.** Първият connect не иска
   restricted read scopes (`gmail.readonly`, `drive.readonly`).
2. **Ясна потребителска инициатива.** Всеки допълнителен scope се заявява само
   след конкретно действие от потребителя.
3. **Функционално разделяне на токени.** `drive.file` и `youtube.upload` са
   отделни linked grants, за да останат тесни и обратими.
4. **Без secret leakage в audit output.** Read-only audit reader-ът връща
   безопасно изчистени записи (без сурови токени, пароли и имейли).

## Артефакти за Google review

- Production URL: `https://novariumai.com`
- OAuth start: `https://novariumai.com/api/google/connect`
- Privacy policy: `https://novariumai.com/privacy`
- Terms: `https://novariumai.com/terms`
- Data deletion: `https://novariumai.com/data-deletion`
- Backup/readiness status (read-only): `https://novariumai.com/health/backups`
