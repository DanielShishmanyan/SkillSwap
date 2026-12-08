# Настройка на защитения вход

## Роля и критерии

Регистрацията създава една потребителска роля, `member`. Всеки член може и да предлага умения, и да учи. Сървърът записва ролята при потвърждение на имейла и я задава и на съществуващите профили при следващия им потвърден вход.

| Оценка | Какво може да се провери |
| --- | --- |
| 3.00 | Регистрация с име, имейл и парола. Потвърждение с код или линк. След потвърждението профилът се създава във Firestore. Вход и изход от акаунта. |
| 4.00 | Възстановяване на парола с еднократен линк. Презареждане в същия таб запазва сесията до 12 часа. |
| 5.00 | Защитените страници изискват потвърдена сесия. Firestore Security Rules разрешават четене и редакция на личния профил само на собственика. Регистрацията с имейл има еднократен математически въпрос. App Check с reCAPTCHA и сървърни лимити ограничават автоматизираните заявки. |
| 6.00 | Кодът за вход изтича след 10 минути и се съхранява като HMAC. Грешните опити и повторните изпращания са ограничени. Изходът отнема сървърната сесия. Клиентът може да редактира само разрешените полета в профила. |

В „My profile“ промените в биографията и местоположението се записват във Firestore. Старите локални текстове се показват на собственика до първото им записване във Firestore.

В „Account security“ потребителят вижда потвърдения си имейл и може да прекрати останалите активни сесии. Сървърът проверява текущата сесия и отнема само другите сесии на същия акаунт. Текущата сесия остава активна.

## Vercel backend (Firebase Spark)

The frontend uses same-origin Vercel endpoints under `/api/auth/` for registration, password and Google sign-in, email verification, password reset and sign-out. Google sign-in runs in an isolated, memory-only Firebase app. The backend verifies the Google ID token and sends a code to the verified address. The main app session is issued after the email challenge is completed.

Set these Vercel Production environment variables and redeploy:

- The six populated Firebase web settings from `.env.example`.
- `VITE_FIREBASE_APPCHECK_SITE_KEY`, the public score-based reCAPTCHA Enterprise site key. Add the production domains to the key in Google Cloud and register the Firebase web app with the same key in App Check.
- `APP_URL`, the public HTTPS address used in email links, for example `https://www.skillswap.vip`. This is also the default.
- `RESEND_API_KEY` as a Secret.
- `AUTH_EMAIL_FROM`, for example `SkillSwap <onboarding@resend.dev>` for owner-only testing, or an address at your verified Resend domain.
- `FIREBASE_SERVICE_ACCOUNT_JSON` as a Secret containing the complete Firebase Admin service-account JSON for the same project.
- Optional `FIREBASE_WEB_API_KEY` for server-to-server Identity Toolkit requests. Use a same-project key with appropriate API restrictions if the browser key is restricted to HTTP referrers.
- Optional `OTP_HMAC_KEY` as a Secret with at least 32 random characters. If omitted, the backend derives a purpose-specific HMAC key from the private service-account key. Rotating that private key invalidates outstanding codes.

Enable Email/Password in Firebase Authentication and create the default Firestore database. Add the `APP_URL` hostname to Firebase Authentication → Settings → Authorized domains. Enable email enumeration protection. In Firebase Authentication → Settings → Password policy, require 12–128 characters, uppercase, lowercase, a number, and a special character. Use Require mode for new passwords, including resets, and leave the force upgrade on sign-in setting off so existing passwords can still sign in. Keep service-account JSON files out of Git and browser variables.

Vercel routes enforce same-origin JSON requests and transactional IP, email, account, and code-attempt limits. Email registration and starting a Google email challenge require a valid App Check token for the configured `VITE_FIREBASE_APP_ID`. Email registration also requires a one-use arithmetic answer. It expires after 10 minutes and the server consumes the question on the first attempt. Firebase's own public Auth endpoints use Firebase's abuse controls. A direct Firebase credential cannot grant a SkillSwap session. There is a shared limit of 100 verification email attempts per 24-hour window, including failed deliveries. Firebase Authentication sends password reset email using its configured template and quota. The app always displays the same acceptance message for valid addresses within the rate limit. Check Firebase's password reset template/action handler and delivery to a test mailbox before rollout.

Deploy the backend and publish the updated Firestore and Storage rules together. The rules require a revocable `authSessions` record. When prompted, grant Storage Rules permission to read the default Firestore database. Existing Firebase accounts and Firestore profiles are reused. Existing sessions need a fresh sign-in after the update. Add a Firestore TTL policy for `authSessions.expiresAt` to clean up expired sessions.

An unverified email receives a code and a confirmation link. Both expire after 10 minutes and share single-use verification. Resending replaces both. The confirmation secret is in the URL fragment and is submitted only after the user clicks Confirm. Sign-out removes the session record and clears the browser session. Protected database operations, avatar writes and authenticated APIs reject that session after sign-out.

Check `/api/auth/health` after deployment. HTTP 200 with `ready: true` confirms server configuration and Firestore access. It does not send mail. Actual delivery must be tested through registration/sign-in. Resend's test sender only delivers to the Resend account owner's address.

The `functions/` entry point below remains available as an alternative Firebase Cloud Functions deployment. The current web client uses the Vercel endpoints.

Входът с Google използва Firebase Authentication. Имейлите за потвърждение се изпращат от Resend, а тези за възстановяване на парола от Firebase Authentication.

## Вход с Google

1. В Firebase Console → Authentication → Sign-in method активирайте Google и запазете настройките.
2. В Authentication → Settings → Authorized domains добавете `skill-swap-eight-delta.vercel.app`.
3. Добавете настройките на Firebase Web приложението (`VITE_FIREBASE_*` от `.env.example`) във Vercel → Settings → Environment Variables → Production и направете Redeploy. Vercel проверява App Check при регистрация с имейл и парола и при заявка за код след вход с Google. Алтернативните callable функции го изискват за всички операции.
4. Публикувайте обновените правила с `firebase deploy --project skillswap-ba92b --only firestore:rules,storage`, ако услугите са активирани в проекта.

След входа с Google се изпраща код чрез Resend. Достъпът до приложението изисква проверен код както за Google, така и за вход с парола. Сесията изтича след 12 часа.

## Как работи входът с имейл код

1. Клиентът изпраща имейл и парола към `startEmailAuth`. Паролата се проверява чрез Firebase, а новите акаунти се създават непотвърдени.
2. Сървърът изпраща криптографски генериран шестцифрен код. В Firestore остава само HMAC на кода, а не самият код или паролата.
3. `verifyEmailAuthCode` проверява кода или линка и отбелязва заявката като използвана в транзакция. След проверката сървърът създава запис за сесията и издава Firebase custom token с `email_otp`, `otp_verified_at` и `session_id`.
4. Firestore, защитените Storage операции и сървърните API изискват валидна сесия и потвърден имейл.

Кодът важи 10 минути от първата заявка. Има максимум 5 грешни опита, 60 секунди между изпращанията и максимум 3 повторни изпращания. Повторното изпращане сменя кода, без да нулира грешките или срока. Има допълнителни транзакционни лимити по IP, имейл и акаунт. Нов вход анулира предишния код за акаунта. Всяка callable функция изисква Firebase App Check.

Сесиите се пазят чрез `browserSessionPersistence`, не като собствен JSON в localStorage. Код се изисква при всеки нов вход с Google или парола; презареждането на вече отворен таб запазва сесията. След 12 часа се изисква нов вход. Не задавайте `email_otp` като постоянен user custom claim чрез `setCustomUserClaims` — той трябва да принадлежи само на сесия, издадена след проверка на код.

## 1. Firebase

- Създайте Firebase проект и Web приложение; активирайте Email/Password Authentication и Firestore.
- За deployment на Cloud Functions е необходим [Blaze plan](https://firebase.google.com/docs/functions/get-started). Това е външна настройка с billing; не е включвана автоматично.
- В Authentication задайте политика с 12–128 знака, главна и малка буква, цифра и специален знак за нови пароли. Активирайте email enumeration protection и добавете собствения домейн в Authorized domains.
- Регистрирайте Web приложението в [App Check с reCAPTCHA Enterprise](https://firebase.google.com/docs/app-check/web/recaptcha-enterprise-provider). Добавете домейните на приложението към ключа в Google Cloud. Използвайте същия публичен site key във Firebase App Check и в клиентската конфигурация.
- Копирайте стойностите от `.env.example` в `.env.local`, включително `VITE_FIREBASE_APPCHECK_SITE_KEY`. Задайте `VITE_ENABLE_DEMO_AUTH=false`.
- За локална работа с реален backend задайте `VITE_FIREBASE_APPCHECK_DEBUG=true` в `.env.local` и попълнете `VITE_FIREBASE_APPCHECK_SITE_KEY`. Рестартирайте Vite, отворете приложението и регистрирайте debug токена от browser console във Firebase Console → App Check → Web app → Manage debug tokens. Debug режимът се включва само при development. Пазете токена извън Git. Не изключвайте `enforceAppCheck` в production.

## 2. Resend

- Създайте акаунт в [Resend](https://resend.com), потвърдете домейна за изпращане и създайте ключ с право за изпращане на имейли.
- Изберете адрес като `SkillSwap <auth@your-domain.com>` за `AUTH_EMAIL_FROM`.
- Не поставяйте `RESEND_API_KEY` или `OTP_HMAC_KEY` във VITE променливи: VITE стойностите са видими в браузъра.

## 3. Сървърни настройки и deployment

Използвайте Node.js 22 и Firebase CLI. Командите се изпълняват от основната папка `SkillSwap`, освен където е посочено друго.

```powershell
firebase login
firebase use --add
npm --prefix functions ci
firebase functions:secrets:set RESEND_API_KEY
firebase functions:secrets:set OTP_HMAC_KEY
```

За `OTP_HMAC_KEY` използвайте нова случайна стойност с поне 32 знака (например 64 hex знака от криптографски генератор). CLI ще поиска стойностите интерактивно. Не ги публикувайте в чат, код или Git.

Копирайте `functions/.env.example` в `functions/.env.<PROJECT_ID>` и задайте `FIREBASE_WEB_API_KEY` (публичния Firebase Web API key за същия проект) и `AUTH_EMAIL_FROM`. Ако Web API key е ограничен по HTTP referrer, използвайте отделен API key със същия проект и подходящи API ограничения за сървърния Identity Toolkit REST endpoint; не разхлабвайте ограниченията на браузърния ключ.

```powershell
firebase deploy --only functions:auth,firestore:rules,storage
npm run build
```

Функциите са в `europe-west1`; клиентът използва същия регион. Runtime service account трябва да има необходимото право за подписване на Firebase custom tokens (`iam.serviceAccounts.signBlob`). Следвайте [официалните инструкции за custom tokens](https://firebase.google.com/docs/auth/admin/create-custom-tokens), ако deployment средата не го предоставя.

Задайте TTL поле `deleteAfter` за колекциите `authChallenges`, `authChallengeOwners` и `authRateLimits`. TTL е за почистване; срокът на кода се проверява независимо и не зависи от навременното изтриване. Достъпът на клиентите до тези колекции е забранен от правилата.

Deployment на новите правила прекратява достъпа на старите password-only сесии. Потребителите трябва да влязат отново и да потвърдят имейл код.

## Локална демонстрация

За локален дизайн preview без Firebase може да използвате `VITE_ENABLE_DEMO_AUTH=true`. Този режим работи само с `npm run dev`, само без Firebase конфигурация и само със sample акаунта `mila@skillswap.dev` / `skillswap`. Той е ясно обозначен и **не изпраща имейли**. Production build отказва demo вход. Текущата `.env.local` е настроена за реалния проект `skillswap-ba92b` и demo режимът е изключен.

Старите browser-only акаунти не се мигрират като реални акаунти. При зареждане се изтриват старите `skillswap.accounts` и `skillswap.session` ключове, които съдържаха пароли/самодекларирани сесии. Други данни в localStorage не се изтриват. Реалните потребители трябва да се регистрират чрез конфигурирания backend.

## Проверки

```powershell
npm run lint
npm run build
npm --prefix functions run check
npm --prefix functions test
firebase emulators:exec --only auth,firestore,storage --project demo-skillswap-auth "node --test functions/test/rules.test.js functions/test/auth-flow.test.js"
```

Емулаторните тестове изискват Node.js 22, Java и Firebase CLI. Те не изпращат реални имейли и не използват production проект. Проверяват отказ на достъп без код, изтекли сесии, защита на кодовете, Storage достъп и запазване на session claims при refresh, без прехвърлянето им към password-only вход.

След настройка направете реален тест със свой имейл: регистрация → получен код → вход; изход → нов код → вход; грешен/стар код → отказ; повторно изпращане → старият код вече не работи.

Интеграционните тестове изпълняват сървърните обработчици с Firebase емулатори и симулиран Resend отговор. Покриват регистрация, вход, повторно изпращане, едновременна проверка на един код и отказ при неуспешна доставка. Реалната доставка и App Check конфигурацията трябва да се проверят след deployment.

Проверката на production зависимостите с `npm audit --omit=dev` не отчита известни уязвимости. Пълният audit на клиента все още отчита 7 предупреждения в инструментите за разработка на Tailwind 3 (braces/postcss-selector-parser); автоматичното предложено решение преминава към Tailwind 4 и изисква отделна миграция. Override за `@grpc/grpc-js` използва поправената версия вместо уязвимата зависимост на Firebase.

Каталогът с демонстрационни профили, уменията и локалните сделки използват данните в `AppStore`. Името, имейлът, ролята и редактираният текст на личния профил се съхраняват във Firestore.

API справки: [Firebase callable functions](https://firebase.google.com/docs/functions/callable), [Resend Send Email](https://resend.com/docs/api-reference/emails/send-email).
