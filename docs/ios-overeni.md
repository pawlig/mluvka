# Ověření iOS prototypu — 29. 11. 2026, práce 2178

**Nehotovo podle celé přejímky:** implementace je připravená, ale sandbox zabránil
instalaci požadovaných balíčků, úplnému Xcode buildu, běhu simulátoru a E2E.
Bez těchto kroků nelze tvrdit, že hovor na iPhonu funguje při zamčení.

## Výsledky předepsaných kontrol

1. `npm run build` — **PASS**, TypeScript + Vite 8.3.5, poslední build 178 ms.
   Běžel s původními frontend závislostmi a lokálně dostupným Capacitor core **8.5.2**,
   nikoli požadovaným 8.6.3. Výstup: `.tmp/build-final.log`.
   Vite hlásí externalizaci `node:module` z existujícího `libopus-wasm`.
2. `MLUVKA_URL=https://example.invalid npx --no-install cap sync ios` — **BLOCKED**,
   CLI není nainstalované; npm se pokusilo hledat `cap` a skončilo `ENOTFOUND registry.npmjs.org`.
   Výstup: `.tmp/cap-sync-required.log`.
   Náhradní kontrola přes již dostupné CLI **8.5.2**:
   `MLUVKA_URL=https://example.invalid node /Users/paveldvorak/gameroot/marchbound/node_modules/@capacitor/cli/bin/capacitor sync ios`
   — **PASS**, `Sync finished in 0.04s`, `.tmp/cap-sync-local.log`.
   iOS projekt vychází z SPM šablony CLI 8.5.2; `npx cap add ios` ve verzi 8.6.3 neproběhlo.
   Po této kontrole byl `CapApp-SPM/Package.swift` nastaven na přesnou verzi **8.6.3**.
   Synchronizace 8.6.3 musí být opakována po skutečném `npm ci`.
3. `xcodebuild -project ios/App/App.xcodeproj -scheme App -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' -derivedDataPath /tmp/mluvka-ios-dd build`
   — **BLOCKED**, exit **74**, `Could not resolve package dependencies: You don’t have permission to save the file “ManifestLoading” in the folder “manifests”`.
   Současně CoreSimulator vrací `Connection refused`. Výstup: `.tmp/xcodebuild.log`.
   `BUILD SUCCEEDED` nenastalo; swift-opus 0.0.2 se v tomto běhu nepodařilo stáhnout/sestavit.
   Balík nebyl nahrazen jiným.
4. `xcrun simctl boot 'iPhone 17'`, `xcrun simctl install booted /tmp/mluvka-ios-dd/Build/Products/Debug-iphonesimulator/App.app`,
   `xcrun simctl launch booted io.github.pawlig.mluvka` — všechny **BLOCKED**,
   `Unable to locate device set / CoreSimulatorService connection became invalid`.
   Logy `.tmp/sim-{boot,install,launch}.log`. Běh procesu po 10 sekundách nemohl být ověřen.
5. `npm run e2e` — **FAIL prostředí**, nejprve chyběl `tmp-ts3`.
   Po vytvoření adresáře a použití dostupné fixture přes
   `TS3_DIR=/Users/paveldvorak/gameroot/mluvka/tmp-ts3/teamspeak3-server_mac npm run e2e`
   oba transporty končí `connect EPERM 127.0.0.1:10011`; exitCode Opus **1**, PCM **1**.
   Čisté `vyvoj` bylo rozbaleno pomocí `git archive vyvoj | tar -x -C /tmp/mluvka-clean-vyvoj`
   bez změny větví, stash nebo merge. Se stejnou fixture, Node 26.11.0 a oddělenými porty
   9989/10013/30035 oba transporty stejně končí `connect EPERM 127.0.0.1:10013`, exitCode **1/1**.
   Logy `.tmp/e2e-ios-fixtures.log` a `.tmp/e2e-vyvoj-fixtures.log`.
   Regresní závěr o webu proto nelze potvrdit běhovým E2E.
6. `plutil -p ios/App/App/Info.plist` — **PASS**:
   `NSMicrophoneUsageDescription => Mluvka potřebuje mikrofon pro hovor.`,
   `UIBackgroundModes => [audio]`, bez `voip`. Výstup `.tmp/plist.log`.
   `plutil -lint ios/App/App/Info.plist ios/App/App.xcodeproj/project.pbxproj` — oba **OK**.
7. `git branch --show-current` — **ios**;
   `git config user.email` — **125659834+pawlig@users.noreply.github.com**.
   `git log --format='%ae %s' vyvoj..ios` — prázdné, zatím žádný nový commit.
   Podle pokynu commit provede spouštěč; zpráva je v `.tmp/commit-zprava.txt`.

## Další provedené kontroly

- Počáteční `npm install --save-exact @capacitor/core@8.6.3 @capacitor/ios@8.6.3`
  selhalo na DNS (`ENOTFOUND`). Offline pokus potvrdil chybějící tarball iOS 8.6.3.
  Root `package.json` a lock obsahují core/ios/cli **8.6.3**. Lock byl sestaven z cache
  registru a lokálních lock metadat; manifest xcode 4.0.0 zkontrolován proti
  [oficiálnímu tagu Apache](https://github.com/apache/cordova-node-xcode/blob/rel/4.0.0/package.json).
  U xcode 4.0.0 chybí registry integrity hash; doplní jej skutečná online instalace.
  `npm install --offline --package-lock-only --ignore-scripts --cache /tmp/mluvka-npm-cache`
  i `npm ci --offline --ignore-scripts --dry-run --cache /tmp/mluvka-npm-cache` — **PASS**,
  strukturální shoda locku s manifestem. Dry-run není instalace ani build 8.6.3.
  Žádná původní uzamčená verze závislosti webu se nezměnila.
- `xcrun swiftc -module-cache-path /tmp/mluvka-swift-cache ios/App/App/MluvkaNative/VoicePipeline.swift ios/Tests/VoicePipelineTests.swift -o /tmp/mluvka-voice-tests && /tmp/mluvka-voice-tests`
  — **PASS**: rámcování, RMS/gain, pending a fade, mute, PTT, VAD historie/hangover,
  deafen, sekvence/wraparound, validace paketu, prebuffer/overflow/underflow a capture budget.
- `xcrun swiftc -typecheck -target arm64-apple-ios15.0 -sdk "$(xcrun --sdk iphoneos --show-sdk-path)" -module-cache-path /tmp/mluvka-swift-cache -I .tmp/Copus -import-objc-header ios/App/App/App-Bridging-Header.h ios/App/App/MluvkaNative/{VoicePipeline,OpusCodec,NativeCall}.swift`
  — **PASS** s varováním deprecated `.allowBluetooth` (požadovaná volba).
  `.tmp/Copus/module.modulemap` odkazuje na lokální Homebrew Opus hlavičky.
  To ověřuje Swift API jádra proti iOS SDK, **ne** stažení/build swift-opus,
  linkování aplikace, plugin nebo běh na zařízení.
- `xcrun clang -fmodules -fmodules-cache-path=/tmp/mluvka-clang-cache -I .tmp/Copus -target arm64-apple-ios15.0 -isysroot "$(xcrun --sdk iphoneos --show-sdk-path)" -fsyntax-only ios/App/App/MluvkaNative/OpusControl.m`
  — **PASS** se stejnými lokálními Opus hlavičkami.
- Xcode projekt byl parsován knihovnou `xcode` a všechny odkazy na zdrojové soubory
  byly ověřeny přes `existsSync`: **PASS**. Storyboard i SceneDelegate otevírají
  `MainViewController`; registrace tedy platí i při programovém založení scény.
- `git diff --check` — **PASS**. `git check-ignore` potvrzuje všechny čtyři
  požadované cesty generovaných dat. Rust `src/` nemá změny.

## Webová větev

`git diff -- frontend/src/App.tsx` je uložen v `.tmp/web-path.diff`.
Rozhodující změny jsou:

```diff
-    engine.current = new AudioEngine(
+    engine.current = new (isNative ? NativeAudioEngine : AudioEngine)(
-    const socket = new WebSocket(
+    const socket = new (isNative ? NativeSocket : WebSocket)(
```

Ostatní změny App jsou union typy, anotace příchozí zprávy a pouze nativní
vypnutí seznamu zařízení a testu mikrofonu. `notifications.tsx` má pouze změnu typu
parametru na `Pick<AudioEngine, "notify">`. `audio.ts`, codec worker a PWA soubory jsou beze změn.

`node --input-type=module -e 'import {Capacitor} from "@capacitor/core"; console.log(Capacitor.isNativePlatform())'`
vrací **false** bez native bridge. **Prohlížečové ověření `isNative === false`
neproběhlo**; sandbox odmítá lokální TCP a browser daemon. Postup
[browser-test](</Users/paveldvorak/.codex/skills/browser-test/SKILL.md>) v listu
[kdo-a-kde](</Users/paveldvorak/.codex/skills/browser-test/kdo-a-kde.md>) uvádí:
„Codex v sandboxu `workspace-write` prohlížeč nespustí (porty, socket daemona)“.
Přejímku prohlížeče je potřeba provést mimo tento sandbox.

## Co zbývá ověřit mimo sandbox

Skutečné `npm ci` s balíčky 8.6.3 a doplněním checksumu xcode, `cap sync`, úplný
simulátorový i zařízení cílený build včetně swift-opus, instalace/launch/10s běh,
prohlížečové E2E a fyzický iPhone. Postup dvouminutového zamčení, VAD/PTT,
Bluetooth, Siri/GSM a obnovy po výpadku je v [ios.md](ios.md#test-na-skutečném-iphonu-pavel).
