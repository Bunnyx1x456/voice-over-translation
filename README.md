# [VOT] — Voice Over Translation (UA Free WebSpeech Edition)

Українська версія: [README-UK.md](./README-UK.md).

A free, open-source extension and userscript that automatically translates and voices over online videos and their subtitles, with full support for **Ukrainian (`uk`)** and **29 other languages** in **Google Chrome** and **Microsoft Edge**.

## Video: installation and live translation

[![Watch the video: installing the extension and translating a 24-hour CS50 course (1:51)](./img/promo/install-and-demo.jpg)](https://youtu.be/Fy01HbfZBH8)

▶ **[Watch on YouTube (1:51, sound starts at 0:55)](https://youtu.be/Fy01HbfZBH8)**: downloading the ZIP, loading it into Chrome, then translating the 24-hour Harvard CS50 course into Ukrainian, starting from the middle of the video.

## Key features of this fork

1. **Full support for Ukrainian (`uk`) as the main target language**:
   - Translates and voices over videos into 30 languages (`uk`, `en`, `pl`, `de`, `fr`, `es`, `it`, `pt`, `cs`, `sk`, `bg`, `ro`, `hu`, `nl`, `sv`, `da`, `fi`, `no`, `el`, `tr`, `zh`, `ja`, `ko`, `ar`, `kk`, `hi`, `id`, `vi`, `th`, `he`). The default is the language of your browser, so in a Ukrainian browser English videos are translated into Ukrainian. Another language can be chosen in the player menu.
2. **Works in Google Chrome and Microsoft Edge (MV3 extension and userscript)**. There are two kinds of voices, chosen in the player menu:
   - **Standard voices** (the default) are Google voices. They work in both browsers.
   - **Live voices** are the neural voices of Microsoft Edge, for example `uk-UA-OstapNeural` (male) and `uk-UA-PolinaNeural` (female). They work only in Edge; Chrome uses the Google voices instead.
   - If one voice service does not answer, the extension switches to the other one or to the voices built into the browser.
3. **Several voices in a dialogue**:
   - The extension listens to the video and hears whether a man or a woman is speaking, and the translation gets a voice of the same gender. Different people get different timbres.
   - This is an estimate: a high male or a low female voice can be mistaken, and in a dialogue the voice may change a phrase or two late. Nothing is sent anywhere: the voice is analyzed on your computer.
4. **Voice matched to the video (lip-sync) and adaptive volume**:
   - Every phrase starts when it appears in the video. If it does not fit, the voice first speeds up (to `1.30x` by default, `2.00x` at most), then the video slows down for a moment (to `0.85x` by default, `0.50x` at least). Both limits can be changed or turned off in the settings.
   - The original audio is automatically turned down during the voice-over.
   - Translation can start by itself. Ordinary videos and YouTube Shorts have separate switches in the settings: **Translate on open** and **Automatically translate Shorts**.
5. **Free translation with no API keys**:
   - Subtitles are translated through the free services of Microsoft Edge Translator, Google Translate, FOSWLY and MyMemory.
6. **Videos without subtitles**:
   - The browser itself recognizes the speech. YouTube and many other sites load the sound up to a minute ahead, so the speech is recognized and translated in advance, with the exact time of every phrase. The first 5–12 seconds after you turn the translation on, or jump to another part of the video, stay in the original language.
   - If a site does not load the sound this way, the speech is recognized while it plays, so the voice-over is a few seconds late.
   - Loud music and people talking at the same time can cause mistakes or missed phrases. The translation cannot be downloaded as a file.
   - This needs Chrome or Edge 135 or newer on a computer. The sound of the video goes to the browser's speech recognition service (Google or Microsoft). Protected (DRM) videos are not supported.
7. **The menu speaks your language**:
   - The menu uses the language of your browser, or English if there is no translation for it. To choose another language, open **Settings → Appearance → Menu language**.

## Installation

### Option 1: Browser extension (MV3 for Google Chrome and MS Edge, recommended)
1. On this page, click **Code → Download ZIP** and unpack the archive.
2. Open `chrome://extensions` (or `edge://extensions`) in your browser.
3. Turn on **Developer mode**.
4. Click **Load unpacked** and select the `dist-ext/vot-extension-chrome` folder from the unpacked archive.

Keep the unpacked folder: the browser loads the extension from it.

### Option 2: Userscript (Tampermonkey / Violentmonkey)
1. Install [Tampermonkey](https://www.tampermonkey.net/) or [Violentmonkey](https://violentmonkey.github.io/).
2. Open or import the file `dist/vot.user.js`.

### Building from source

You need [Bun](https://bun.sh) 1.5 or newer.

```bash
bun install
bun run build:free
```

The ready-to-use extension appears in `dist-ext/vot-extension-chrome`. Do not edit `content.js` there by hand: every build overwrites it.

## Where the project comes from

- This extension is based on the open-source project [voice-over-translation](https://github.com/ilyhalight/voice-over-translation) by [sodapng](https://github.com/sodapng), [ilyhalight](https://github.com/ilyhalight) and other contributors. The interface and the support for many sites come from there. Thank you!
- The idea of this fork is more than four years old. Its first version was a desktop application, [VoiceUA](https://github.com/Bunnyx1x456/VoiceUA-Stable_1.1), written in Python: it recognized the speech in a video, translated it and voiced it over in Ukrainian or English.

## License
[MIT License](./LICENSE).
