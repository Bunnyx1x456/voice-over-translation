# [VOT] — Voice Over Translation (UA Free WebSpeech Edition)

Українська версія: [README-UK.md](./README-UK.md).

A free, non-commercial extension and userscript that automatically translates and voices over online videos and their subtitles, with full support for **Ukrainian (`uk`)** and **29+ other languages** in **Google Chrome** and **Microsoft Edge**.

## Video: installation and live translation

[![Watch the video: installing the extension and translating a 24-hour CS50 course (1:51)](./img/promo/install-and-demo.jpg)](https://github.com/Bunnyx1x456/voice-over-translation/raw/master/img/promo/install-and-demo.mp4)

▶ **[Watch the video (MP4 download, 8.8 MB, 1:51, sound starts at 0:55)](https://github.com/Bunnyx1x456/voice-over-translation/raw/master/img/promo/install-and-demo.mp4)**: downloading the ZIP, loading it into Chrome, then translating the 24-hour Harvard CS50 course into Ukrainian, starting from the middle of the video.

## Key features of this fork

1. **Full support for Ukrainian (`uk`) as the main target language**:
   - Translates and voices over videos from any language into Ukrainian and 29+ more languages (`uk`, `en`, `pl`, `de`, `fr`, `es`, `it`, `pt`, `cs`, `sk`, `bg`, `ro`, `hu`, `nl`, `sv`, `da`, `fi`, `no`, `el`, `tr`, `zh`, `ja`, `ko`, `ar`, `kk`, `hi`, `id`, `vi`, `th`, `he`).
2. **Full compatibility with Google Chrome and Microsoft Edge (MV3 extension + userscript)**:
   - **Microsoft Edge** uses the built-in neural voices `uk-UA-OstapNeural` (male) and `uk-UA-PolinaNeural` (female).
   - **Google Chrome** uses a background service worker (`background.js` + `declarativeNetRequest`) with parallel speech synthesis through the official Google Translate RPC `batchexecute` (`jQ1olc`), `translate_tts` and Edge `api.msedgeservices.com`, synchronous `AudioContext` unlocking on click, cue queue protection (`cueBusy`) and `data:audio/mpeg;base64` playback as a fallback.
3. **Multi-voice dubbing (diarization)**:
   - Lines in a dialogue are automatically assigned to different speakers, alternating male and female voices and timbres.
4. **Smooth timecode synchronisation (lip-sync `1.0x–1.25x`) and smart ducking**:
   - Every phrase is spoken exactly when it appears in the video, at a natural pace (`1.0x–1.25x`) and without artificial rushing, while the original audio track is automatically turned down during the voice-over.
5. **A 100% free translation pipeline with no paid API keys**:
   - Subtitles and interface phrases are translated through the free client services of Microsoft Edge Translator, Google GTX, FOSWLY and MyMemory.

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

## License
MIT License (for free non-commercial use only).
