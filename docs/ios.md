# Mluvka na iPhonu

Prototyp obalu Capacitor s nativním zvukem a WebSocketem ve Swiftu. Cílem je
hovor i při zamčeném displeji. Na skutečném iPhonu zatím musí projít testem níže.
Web i PWA v prohlížeči dál používají původní WebSocket a AudioEngine.

## Příprava a instalace

Potřebujete Mac s Xcode (včetně iOS SDK), Node.js alespoň 22, iPhone, kabel
a bezplatné Apple ID. Účet Apple Developer Program ani App Store nejsou potřeba.

```sh
npm ci
MLUVKA_URL=https://vase-mluvka.example npm run ios:sync
npm run ios:open
```

`MLUVKA_URL` je adresa běžící Mluvky, kterou iPhone dosáhne přes síť. Musí na ní
být nasazen frontend obsahující `native.ts` z této větve: aplikace načítá živý
web, nikoli zabalenou kopii `dist`. Stejný origin zajišťuje `/ws`, `/f/` a pozvánky.
Při chybějící proměnné synchronizace skončí s vysvětlením. Pro lokální HTTP se
povolí `server.cleartext`; pro skutečný hovor používejte HTTPS s platným certifikátem.
Po změně URL opakujte synchronizaci. URL sama není přihlašovací údaj.

1. V Xcode otevřete projekt **App**, target **App → Signing & Capabilities**.
2. Zvolte **Automatically manage signing**, **Team = vaše Personal Team**.
   Pokud chybí, přidejte Apple ID v **Xcode → Settings → Accounts**.
   `DEVELOPMENT_TEAM` je v repozitáři prázdný; změnu týmu neukládejte do commitu.
3. Připojte odemčený iPhone kabelem a potvrďte důvěru počítači.
4. Na iPhonu zapněte **Nastavení → Soukromí a zabezpečení → Režim vývojáře**.
   Potvrďte restart a zapnutí režimu.
5. V Xcode vyberte iPhone jako cíl a stiskněte **Run (⌘R)**.
6. Při prvním spuštění případně otevřete **Nastavení → Obecné → Správa VPN
   a zařízení**, vyberte vývojářské Apple ID a potvrďte důvěru. Spusťte Mluvku
   a povolte mikrofon.

Podpis Personal Team platí **7 dní**. Potom aplikace přestane startovat:
připojte iPhone a znovu spusťte **Run** v Xcode. Při stejném bundle ID a bez
odinstalace data zůstanou. Free účet dovoluje nejvýše **3 vlastní aplikace**
současně na zařízení. Názvy nastavení se mohou podle jazyka iOS mírně lišit.

## Zvuk a omezení prototypu

Nativní modul používá `AVAudioSession.playAndRecord / voiceChat`, potlačení
ozvěny pomocí voice processing a Bluetooth HFP. Výběr vstupu a výstupu
v nastavení webu je v aplikaci vypnutý; směrování spravuje iOS. Mikrofon zůstává
aktivní během připojeného hovoru, i když je vysílání ztlumené. Odpojení zavolá
`audioStop` a deaktivuje zvukovou session.

- Fungují PTT, VAD, trvalé vysílání, gain, hlasitost, mute a deafen.
- **Beep, notifikační zvuky a lokální test mikrofonu zatím nejsou implementované.**
  Nevytvářejí WebAudio kontext, který by mohl změnit nativní zvukovou session.
- Systémové notifikace nejsou implementované. PushKit/VoIP background mode se nepoužívá.
- Pro hovor při zamčení použijte **VAD** nebo **Pořád zapnuto**. PTT vyžaduje
  držení tlačítka v otevřené aplikaci; při ztrátě dotyku se vypne.
- WebSocket včetně odpovědí na serverové Ping vlastní `URLSessionWebSocketTask`.
  Při výpadku sítě se spojení obnovuje návratem do UI; na pozadí se nové spojení
  samo nezakládá. Příchozí GSM hovor/Siri zvuk přeruší; po skončení se engine obnoví.
- Při dlouhém zamčení se textové události z pluginu hromadí ve frontě WebView
  a zpracují se po odemčení. Nativní zvuk a WebSocket mezitím běží samostatně;
  návrat do popředí živou relaci kvůli starému času poslední zprávy neukončí.
- Transport je Opus 48 kHz mono / 20 ms. Používá se **Copus** z
  [alta/swift-opus 0.0.2](https://github.com/alta/swift-opus/tree/0.0.2),
  s VOIP, 64/32 kb/s, complexity 10, VBR, FEC, loss 10 %, bez DTX.
  Chybějící 1–3 pakety nahrazuje nativní **PLC** (`opus_decode_float` s nil paketem);
  in-band FEC je zapnutý v enkodéru, dekodér používá PLC, nikoli rekonstrukci FEC.
  Přehrávání předbufferuje 60 ms, drží nejvýš 200 ms, při podtečení vydá ticho.
- Toto není CallKit telefonní aplikace. Skutečné chování zamčení, Bluetooth,
  přerušení a sedmidenního podpisu musí potvrdit fyzický iPhone.

Registrace pluginu odpovídá [lokálním pluginům Capacitoru 8](https://capacitorjs.com/docs/ios/custom-code).
Projekt používá [Swift Package Manager](https://capacitorjs.com/docs/ios/spm), bez CocoaPods.
`cap sync` spravuje `CapApp-SPM`; vlastní závislost Copus je připojená přímo k App targetu.

## Test na skutečném iPhonu (Pavel)

1. Nasaďte frontend této větve na `MLUVKA_URL`, synchronizujte a instalujte
   aplikaci podle postupu výše. Na druhém zařízení se připojte do stejného TS kanálu.
2. Povolte mikrofon, nastavte **Pořád zapnuto**. Ověřte řeč v obou směrech,
   mute mikrofonu, deafen (po zapnutí nesmí dohrát starý zvuk), gain a hlasitost.
3. Zamkněte iPhone bočním tlačítkem na **alespoň 2 minuty**. Druhý účastník
   pravidelně mluví; mluvte i vy. Zkontrolujte nepřerušený zvuk v obou směrech
   a že účastník zůstává na TS připojený (překročí se i 45s keepalive limit).
4. Odemkněte: UI musí dál reagovat a nesmí založit druhého TS účastníka.
   Opakujte test s **VAD**, včetně ticha delšího než 400 ms a začátků slov.
5. V popředí ověřte PTT: stisk/pustit, zrušení dotyku i zamčení během držení
   nesmí nechat vysílání zapnuté. Ztlumení musí blokovat všechny režimy.
6. Připojte/odpojte kabelová a Bluetooth sluchátka, ověřte mikrofon i výstup,
   pak zopakujte dvouminutové zamčení s Bluetooth.
7. Přijměte GSM hovor, ukončete jej; vyvolejte a ukončete Siri. Zvuk se musí
   obnovit bez druhého TS účastníka. Při problému se vraťte do UI a klepněte
   na zapnutí zvuku; zaznamenejte model telefonu, iOS, trasu a přesný krok.
8. Vypněte a obnovte síť, vraťte se do UI a ověřte opětovné připojení.
   Nakonec **Odpojit**: zmizí indikátor používání mikrofonu a skončí TS relace.
9. Po vypršení podpisu znovu proveďte Run a ověřte zachování identity/nastavení.

## Opakovatelné technické kontroly

```sh
npm run build
MLUVKA_URL=https://example.invalid npx cap sync ios
xcodebuild -project ios/App/App.xcodeproj -scheme App -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath /tmp/mluvka-ios-dd build
xcrun simctl list devices available
# Za UUID dosaďte iPhone simulátor s iOS 27.0:
xcrun simctl boot UUID
xcrun simctl bootstatus UUID -b
xcrun simctl install UUID /tmp/mluvka-ios-dd/Build/Products/Debug-iphonesimulator/App.app
xcrun simctl launch UUID io.github.pawlig.mluvka
# Po alespoň 10 sekundách:
xcrun simctl spawn UUID launchctl list | rg io.github.pawlig.mluvka
plutil -p ios/App/App/Info.plist
npm run e2e
```

`example.invalid` ověřuje jen sestavení/spuštění obalu, ne načtení UI nebo hovor.
Pro test UI v simulátoru použijte dosažitelnou skutečnou URL.

Čisté typy bez AVFoundation lze ověřit samostatně:

```sh
xcrun swiftc -module-cache-path /tmp/mluvka-swift-cache \
  ios/App/App/MluvkaNative/VoicePipeline.swift ios/Tests/VoicePipelineTests.swift \
  -o /tmp/mluvka-voice-tests
/tmp/mluvka-voice-tests
```
