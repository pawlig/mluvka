# Ověření iOS prototypu — 29. 11. 2026, navázání práce 2178

Vady navázání jsou opravené: nativní návrat do popředí zachovává živý socket,
šablona byla porovnána s CLI 8.6.3 a do gitu je přidaný `Package.resolved`.
E2E, prohlížečový runtime a hovor na skutečném iPhonu zůstávají neověřené.

## Výsledky předepsaných kontrol

1. `npm run build` — **PASS**, exit **0**, TypeScript + Vite 8.3.5, build 367 ms.
   Ověřeno prováděčem tohoto navázání 29. 11. 2026 s nainstalovanými
   Capacitor core/ios/cli **8.6.3**. Výstup `.tmp/ios-navazani-build.log`.
   Vite hlásí externalizaci `node:module` z existujícího `libopus-wasm`.
2. `MLUVKA_URL=https://example.invalid npx cap sync ios` — **PASS**.
   Ověřil orchestrátor mimo sandbox **29. 11. 2026**, podle předávky k tomuto
   navázání. Použil CLI **8.6.3** po úspěšném `npm ci`; nejde o původní náhradní
   synchronizaci přes CLI 8.5.2. V tomto navázání nebylo třeba sync opakovat.
3. `xcodebuild -project ios/App/App.xcodeproj -scheme App -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' -derivedDataPath /tmp/mluvka-ios-dd build`
   — **PASS**, `** BUILD SUCCEEDED **`. Ověřil orchestrátor mimo sandbox
   **29. 11. 2026**, podle předávky. Swift-opus **0.0.2** se stáhl i sestavil;
   byl použit původně požadovaný balík. Prováděč navázání tento build neopakoval.
4. Instalace přes `xcrun simctl install`, spuštění přes
   `xcrun simctl launch … io.github.pawlig.mluvka` a kontrola procesu po **10 s**
   — **PASS** na simulátoru **iOS 27**. Ověřil orchestrátor mimo sandbox
   **29. 11. 2026**, podle předávky; v tomto navázání se neopakovalo.
   Tato kontrola nepotvrzuje zvuk ani chování zamčení na fyzickém iPhonu.
5. `npm run e2e` — **NEOVĚŘENO prostředím**. Poslední běh práce 2178
   s dostupnou TS3 fixture skončil v sandboxu `connect EPERM 127.0.0.1:10011`,
   Opus i PCM exit **1**. Čisté `vyvoj` z `git archive vyvoj` skončilo stejně
   na odděleném portu 10013, Opus i PCM exit **1**.
   Logy `.tmp/e2e-ios-fixtures.log` a `.tmp/e2e-vyvoj-fixtures.log`.
   V tomto navázání se E2E nespouštělo; nelze tvrdit úspěšnou běhovou regresi webu.
6. `Info.plist` obsahuje `NSMicrophoneUsageDescription` s textem pro Mluvku
   a `UIBackgroundModes: [audio]`, bez `voip`. Kontrola proti plist nové šablony
   potvrdila, že všechny její ostatní klíče a hodnoty jsou shodné.
7. `git branch --show-current` — **ios**;
   `git config user.email` — **125659834+pawlig@users.noreply.github.com**.
   `git ls-files ios | grep Package.resolved` vypisuje
   `ios/App/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved`.
   Soubor připíná `capacitor-swift-pm` **8.6.3** a `swift-opus` **0.0.2**.
   `package-lock.json` z commitu `acb6a12` nebyl změněn:
   `git hash-object package-lock.json` — `662ff3d69d2a4dfe6d0b4a0b3f82cddb7170f596`.
   Úspěšné `npm ci` a doplnění integrity `xcode` provedl orchestrátor v `acb6a12`.

## Návrat z pozadí a zavírání socketu

`git diff acb6a12 -- frontend/src/App.tsx` obsahuje jen větev `if (isNative)`
v handleru `visible`: nastaví `lastMessage.current = Date.now()`, potom se stejně
jako dříve zavolá `tryNow()`. Původní zavírání po 20 s při zviditelnění je
ponecháno pro webovou cestu. Heartbeat interval včetně 20s kontroly se nezměnil.

`node .tmp/ios-visible-regrese.cjs` — **PASS**, 96 kombinací native/web,
visible/hidden, staré/čerstvé zprávy, požadovaného připojení a existence socketu.
Ověřuje přímo tělo handleru z `App.tsx`, včetně zachování webového timeoutu,
obnovy času v nativu a volání `audio.recover()` / `tryNow()`.
Jde o izolovanou kontrolu handleru, nikoli prohlížeč nebo test skutečného telefonu.

Kontrola WS části `NativeCall.swift` potvrdila:

- `receive` při `.failure` volá `fail` (ř. 114); `fail` posílá `emit("close", …)`
  s kódem a důvodem (ř. 155), po události `error`.
- Delegate `didCloseWith` při zavření serverem přímo posílá `emit("close", …)`
  (ř. 145). Kontrola totožnosti socketu brání dvojímu ukončení i starým událostem.
- `NativeSocket` převádí událost `close` na `finish()` a následné `onclose`.
  Nativní kód ani adaptér nevyžadovaly změnu. Toto byla kontrola kódu, bez
  vyvolávání skutečné síťové chyby nebo zavření serverem za běhu.

## Porovnání šablony Capacitor 8.6.3

V `/tmp/cap-sablona` vzniklo prázdné `package.json`, symlink `node_modules` do
pracovního stromu, `dist/index.html` a `capacitor.config.json` s
`appId: io.github.pawlig.mluvka`, `appName: Mluvka`, `webDir: dist`.
`PATH=/opt/homebrew/bin:$PATH npx --no-install cap add ios` — **PASS**, exit **0**,
`[success] ios platform added!`. Verze lokálního CLI ověřena jako **8.6.3**.

Požadované `diff -ru --brief /tmp/cap-sablona/ios ios` na macOS BSD diff
končí exit **2**, `error: conflicting output format options.` (`-u` a `--brief`).
Stručný ekvivalent `diff -rq /tmp/cap-sablona/ios ios` končí očekávaným exit **1**
a dává tento úplný výpis (`.tmp/ios-sablona-8.6.3-brief.txt`):

```text
Only in ios/App/App: App-Bridging-Header.h
Files /tmp/cap-sablona/ios/App/App/Base.lproj/Main.storyboard and ios/App/App/Base.lproj/Main.storyboard differ
Files /tmp/cap-sablona/ios/App/App/Info.plist and ios/App/App/Info.plist differ
Only in ios/App/App: MainViewController.swift
Only in ios/App/App: MluvkaNative
Files /tmp/cap-sablona/ios/App/App/SceneDelegate.swift and ios/App/App/SceneDelegate.swift differ
Files /tmp/cap-sablona/ios/App/App/capacitor.config.json and ios/App/App/capacitor.config.json differ
Only in ios/App/App/public: apple-touch-icon.png
Only in ios/App/App/public: assets
Only in ios/App/App/public: audio-worklet.js
Only in ios/App/App/public: favicon.svg
Only in ios/App/App/public: icons
Files /tmp/cap-sablona/ios/App/App/public/index.html and ios/App/App/public/index.html differ
Only in ios/App/App/public: licence
Only in ios/App/App/public: manifest.webmanifest
Only in ios/App/App/public: sounds
Only in ios/App/App/public: sw.js
Files /tmp/cap-sablona/ios/App/App.xcodeproj/project.pbxproj and ios/App/App.xcodeproj/project.pbxproj differ
Only in ios/App/App.xcodeproj/project.xcworkspace/xcshareddata: swiftpm
Only in ios/App/CapApp-SPM: .swiftpm
Only in ios: Tests
```

Podrobný `diff -ru` po vynechání generovaných souborů byl zkontrolován celý
(`.tmp/ios-sablona-8.6.3.diff`). **Ze šablony nebylo co přebírat**:

- Storyboard, SceneDelegate, Info.plist a Xcode projekt se liší pouze naší
  registrací pluginu, mikrofonem/background audio, bridging headerem,
  zdroji Swift/Objective-C, prázdným týmem a připojením Copus.
- Zbývající rozdíly plist jsou odsazení; `LastSwiftUpdateCheck` / `LastUpgradeCheck`
  mají po serializaci projektu stejnou číselnou hodnotu `920` místo `0920`.
- `App-Bridging-Header.h`, `MainViewController.swift`, `MluvkaNative` a `Tests`
  jsou naše soubory; `swiftpm/Package.resolved` je nově sledovaný lock SPM.
- `capacitor.config.json`, obsah `public` a `.swiftpm` jsou generovaná data.
  Nová šablona nemá vůči zachovanému základu projektu další věcnou změnu.

## Čistá hlasová logika

`xcrun swiftc -module-cache-path /tmp/mluvka-swift-cache ios/App/App/MluvkaNative/VoicePipeline.swift ios/Tests/VoicePipelineTests.swift -o /tmp/mluvka-voice-tests && /tmp/mluvka-voice-tests`
— **PASS** v tomto navázání: framing, RMS/gain, pending/fade, mute, PTT,
VAD historie/hangover, deafen, sequence/wraparound, paket, jitter a capture budget.

## Co zůstává neověřené

Prohlížečové ověření `isNative === false` zůstává **NEOVĚŘENO prostředím**
z původního běhu v sandboxu, stejně jako úplné E2E. Izolovaná kontrola handleru
nepotvrzuje chování WebView při skutečném odemykání. Fyzický iPhone, zamčení,
Bluetooth, Siri/GSM a výpadky sítě ověří Pavel podle [postupu testu](ios.md#test-na-skutečném-iphonu-pavel).

## Přenos na main 28cae9d

Rebase větve `ios` na `origin/main` (`28cae9d`) byl dokončen ve třech commitech
s autorem `125659834+pawlig@users.noreply.github.com` a bez předpony `[CS/…]`.

- `frontend/src/App.tsx`: v handleru `visible` ponechán `foregroundGrace` a
  `setClock` z `main`, větev `if (isNative)` jen občerstvuje `lastMessage.current`.
  Rozdíl proti `origin/main` obsahuje pouze import z `./native`, union typy
  `ws`/`engine`, `new (isNative ? …)`, guardy `isNative` a anotaci `onmessage`.
- `frontend/src/native.ts`: v `NativeAudioEngine` doplněny členy
  `setCallActive`, `inputUnavailable`, `onInputUnavailable`, `onOutputBlocked`
  (no-op, nikdy nevolán s `true`), `onPermissionHelp`, `resume` a
  `retryMicrophone`; reakce na odepřený mikrofon z `audioStart()` i události
  `audioError`. Nativní Swift kód ani `src/`/`frontend/src/audio.ts`/`frontend/src/codec-worker.ts`
  nebyly měněny.
- `frontend/src/sdileni/Sdileni.tsx`: ověřeno čtením (`ř. 51–63`), že při
  `mobile || !navigator.mediaDevices?.getDisplayMedia` nezobrazuje tlačítko
  zahájení sdílení (vrací `share-desktop-hint`); další guard nebyl potřeba.
- `npm run build` (`tsc --noEmit` + `vite build --config frontend/vite.config.ts`)
  — **PASS**, exit **0**, 70 modulů, build 189 ms.
- `xcrun swiftc -module-cache-path /tmp/mluvka-swift-cache ios/App/App/MluvkaNative/VoicePipeline.swift ios/Tests/VoicePipelineTests.swift -o /tmp/mluvka-voice-tests && /tmp/mluvka-voice-tests`
  — **PASS**, exit **0**: `VoicePipeline: PASS (framing, RMS/gain, pending/fades, mute, PTT, VAD history/hangover, deafen, sequence/wrap, packet, jitter, capture budget)`.
- `xcodebuild`, `cap sync ios` a spuštění na simulátoru v tomto kroku nebyly
  spouštěny (spouští orchestrátor mimo sandbox).
