# [VOT] — Voice Over Translation (UA Free WebSpeech Edition)

English version of README is available [here (README-EN.md)](./README-EN.md).

Вільне некомерційне розширення та юзерскрипт для автоматичного закадрового перекладу відео й субтитрів з повною підтримкою **української мови (`uk`)** та **29+ мов світу** у браузерах **Google Chrome** та **Microsoft Edge**.

## Ключові особливості цього форку

1. **Повна підтримка української мови (`uk`) як основної цільової мови**:
   - Переклад та озвучування відео з будь-якої мови світу на українську та ще 29+ мов (`uk`, `en`, `pl`, `de`, `fr`, `es`, `it`, `pt`, `cs`, `sk`, `bg`, `ro`, `hu`, `nl`, `sv`, `da`, `fi`, `no`, `el`, `tr`, `zh`, `ja`, `ko`, `ar`, `kk`, `hi`, `id`, `vi`, `th`, `he`).
2. **Повна сумісність із Google Chrome та Microsoft Edge (MV3 Extension + Userscript)**:
   - У **Microsoft Edge** використовуються вбудовані нейронні голоси `uk-UA-OstapNeural` (чоловічий) та `uk-UA-PolinaNeural` (жіночий).
   - У **Google Chrome** працює фоновий сервіс-воркер (`background.js` + `declarativeNetRequest`) із паралельним синтезом через офіційний RPC Google Translate `batchexecute` (`jQ1olc`), `translate_tts` та Edge `api.msedgeservices.com`, синхронним розблокуванням `AudioContext` при кліку, захистом черги реплік (`cueBusy`) та резервним відтворенням `data:audio/mpeg;base64`.
3. **Багатоголосе озвучування (Multi-Voice Diarization)**:
   - Автоматичний розподіл реплік між спікерами у діалогах із чергуванням чоловічих та жіночих голосів і тембрів.
4. **Плавна синхронізація за таймкодами (Lip-Sync `1.0x–1.25x`) та Smart Ducking**:
   - Кожна фраза озвучується у точний момент своєї появи у відео з природним темпом мовлення (`1.0x–1.25x`) без штучного поспіху, а гучність оригінальної доріжки автоматично приглушується під час мовлення диктора.
5. **100% безкоштовний конвеєр перекладу без платних API-ключів**:
   - Переклад субтитрів та інтерфейсних фраз виконується через безкоштовні клієнтські сервіси Microsoft Edge Translator, Google GTX, FOSWLY та MyMemory.

## Встановлення

### Варіант 1: Браузерне розширення (MV3 для Google Chrome та MS Edge — рекомендовано)
1. Розпакуйте архів `vot-extension-chrome-edge-mv3.zip` (або відкрийте папку `dist-ext/vot-extension-chrome`).
2. Відкрийте у браузері сторінку `chrome://extensions` (або `edge://extensions`).
3. Увімкніть **Режим розробника (Developer mode)**.
4. Натисніть **Завантажити розпаковане розширення (Load unpacked)** та оберіть папку розширення.

### Варіант 2: Юзерскрипт (Tampermonkey / Violentmonkey)
1. Встановіть розширення [Tampermonkey](https://www.tampermonkey.net/) або [Violentmonkey](https://violentmonkey.github.io/).
2. Відкрийте або імпортуйте файл `dist/vot.user.js`.

### Збірка з коду

Потрібен [Bun](https://bun.sh) 1.5 або новіший.

```bash
bun install
bun run build:free
```

Готове розширення з'явиться в `dist-ext/vot-extension-chrome`. Не редагуйте там `content.js` вручну: кожна збірка його перезаписує.

## Ліцензія
MIT License (виключно для вільного некомерційного використання).
