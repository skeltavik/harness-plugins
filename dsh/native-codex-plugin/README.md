# Native Codex-compaction — zelfstandige DSH-plugin

Deze bundle is bedoeld voor ongewijzigde DSH 0.2.2-rc.1 en 0.2.2-rc.5. Er is geen custom DSH-build, patch van geïnstalleerde bestanden of monkeypatch nodig. De implementatie gebruikt publieke service-subclasses en SDK-providerinterfaces.

## Installatie en gebruik

Installeer eerst de vastgepinde SDK's in de pluginmap en koppel daarna de modules van dezelfde DSH-installatie die het profiel start. Voor het Arch-pakket `deepseek-dsh`:

```bash
plugin="$HOME/src/harness-plugins/dsh/native-codex-plugin"
dsh_modules="/usr/lib/node_modules/@deepseek-ai/dsh/node_modules"
npm --prefix "$plugin" install --ignore-scripts --no-package-lock
ln -sfnT "$dsh_modules/@deepseek-ai" "$plugin/node_modules/@deepseek-ai"
dsh plugin --profile web add "link:$plugin"
```

Gebruik bij een andere installatie het bijbehorende `node_modules`-pad. De bundel is versiegebonden via `engines.dsh`; negeer een incompatibiliteitsmelding niet. Herstart het profiel na een padwijziging.

1. Selecteer voor een **nieuwe sessie** de preset **Native Codex**.
2. Selecteer de provider **Codex native** (`codex-native`) en een model uit de geïnstalleerde Codex-catalogus, bijvoorbeeld `gpt-6.1-sol`.
3. Gebruik je gewone OpenAI Codex-aanmelding in DSH. De plugin deelt de bestaande credentialservice; er staan geen tokens in de bundleconfiguratie. Aanmelden/afmelden gebeurt via de gewone OpenAI Codex-provider.
4. Na voldoende geschiedenis voert `/compact` echte native compaction uit. De bestaande automatische druk- en overflow-triggers gebruiken dezelfde backend. Het commando vermeldt `native`, `summary` of de fallbackreden.
5. Gebruik `/compact-portable` als je **expliciet een gewone, portable tekstsamenvatting** wilt, bijvoorbeeld vóór een switch naar een kleiner of incompatibel model.

Alleen de provider kiezen is niet genoeg: de bestaande andere presets houden hun eigen gewone compaction-backend. De bundle voegt de aparte preset toe en overschrijft geen bestaande preset. Bestaande sessies houden hun gestarte presetrevision; start een nieuwe sessie om de nieuwe preset te gebruiken. Andere providers binnen de nieuwe preset blijven gewone tekstsamenvatting gebruiken.

## Wat de plugin installeert

- Een native provideralias, met een eigen constructor-supplied pi-ai Provider; stockproviders en SDK-prototypes worden niet gemuteerd.
- Een publieke `LlmRuntime`-subclass die originele gestructureerde berichten terugzet vóór de standaard file/image/tool-projectie op incompatibele routes. Zowel normale als prepared calls worden afgehandeld.
- Een publieke `TokenMeter`-subclass voor routebewuste native drukmeting.
- Een `BasicCompactionEngine`-subclass met behoud van de bestaande transacties, locks, tool-pairing, retentie, geselecteerde-spancontrole en durability-flush.
- De aparte preset met `/compact` en `/compact-portable`.

**Profielbreed effect:** de bundle vervangt via Cordis de LLM- en tokenmeterproviders. Voor gewone berichten zonder native metadata delegeren die rechtstreeks aan de stockimplementatie. Er worden geen DSH-packagebestanden aangepast. Plugin Manager bepaalt of toepassing live kan of een herstart vereist; een herstart is geen custom build.

## Echte native API, geen samenvattingsprompt

De plugin gebruikt pi-ai **1.7.0** als standaardtransport en de publieke OpenAI SDK **7.65.0** voor:

```text
POST https://chatgpt.com/backend-api/codex/responses/compact
```

De body bevat de echte conversatieprefix en instructieheader, geen verborgen opdracht om een tekstsamenvatting te schrijven. De complete geordende `output`-array wordt bewaard, inclusief `encrypted_content` en onbekende JSON-velden. `onPayload` plaatst die items terug ná de pi-ai-normalisatie. Niet alleen de compaction-blob, maar ook alle behouden serveritems gaan terug, in dezelfde volgorde.

De gebruikte backendroute is onderbouwd door de officiële historische Codex-[endpointimplementatie](https://github.com/openai/codex/blob/rust-v0.114.0/codex-rs/codex-api/src/endpoint/compact.rs), [requestvelden](https://github.com/openai/codex/blob/rust-v0.114.0/codex-rs/codex-api/src/common.rs) en [provider-URL](https://github.com/openai/codex/blob/rust-v0.114.0/codex-rs/core/src/model_provider_info.rs). Het actuele server-side gedrag voor jouw account/model moet nog met een echte aanvraag worden bevestigd. Het nieuwere v2-triggerprotocol via de normale Responses-stream is niet geïmplementeerd.

## Opslag, hervatten en wisselen

Opaque serveroutput wordt als onveranderlijk, content-addressed JSON-bestand opgeslagen via de **bestaande AttachmentStore**, vóór het checkpoint wordt gecommit. De sessielog bevat alleen de geverifieerde bestandsreferentie, affinity/prijzingsmetadata en oorspronkelijke gestructureerde berichten — geen volledige nieuwe native payload of credential. Normale logs, commandoresultaten en foutmeldingen bevatten geen Authorization of server-responsebody.

Dit betreft de nieuwe **compaction-output**; gewone assistant-replay blijft het bestaande DSH-mechanisme gebruiken, met een aanvullende accountbinding voor de eigen alias.

Een bestaande tekstblockextensie bewaart namespaced metadata, zodat de huidige stock sessiecodec geen nieuwe eventsoort of formatversie nodig heeft. De zichtbare fallback is een volledige model-visible transcriptie, niet een verzonnen samenvatting. Provider-private replaydata wordt niet naar die leesbare transcriptie gekopieerd. Met de plugin actief worden incompatibele requests weer de oorspronkelijke losse berichten met hun IDs, rollen en toolparen.

De affinity bindt schema/protocol, vaste eerste-partij-endpoint, alias, exact model en een hash van de Codex-accountidentiteit. Een gewijzigde account wordt vóór native replay geweigerd; tokenrefresh voor dezelfde account blijft werken. Gewone assistant-signatures krijgen ook een accounttag: bij een andere account worden de optionele oude signatures verwijderd, met behoud van tekst en toolparen. Ontbrekende, te grote, beschadigde of verkeerd gehashte compaction-state wordt niet naar de server verstuurd.

Een expliciete portable samenvatting mag bruikbare native memory gebruiken, zodat zelfs een zeer lange oorspronkelijke geschiedenis niet eerst opnieuw in het oude modelwindow hoeft te passen. Als daarbij uitsluitend een lokaal stateprobleem of een accountmismatch wordt vastgesteld, volgt maximaal één poging op de originele berichten zonder provider-private replaydata. Auth-, netwerk-, timeout- en serverfouten veroorzaken deze herstelpoging niet. Ook originele backups kunnen groter zijn dan het modelwindow; zo’n herstel kan dan veilig mislukken zonder geschiedenis te vervangen.

Hervatten en fork gebruiken dezelfde immutable referentie. Maak backups van **sessies én attachmentopslag**, zoals bij gewone bijlagen. Export van alleen de JSONL neemt de private bytes niet mee. De oorspronkelijke geschiedenis en oudere referenties blijven bewaard; opslag groeit dus bewust.

## Fallback en grenzen

De preset start met `nativeFallback: error`. Voor expliciete tekstfallback kun je de engineconfiguratie in de bundlepreset op `nativeFallback: summary` zetten en de bundle opnieuw laten toepassen. Fallback wordt alleen toegestaan bij statisch ontbrekende ondersteuning, actieve beelden in de geselecteerde prefix, HTTP 405 en expliciet toegestane incompatibele migratie. De reden staat zichtbaar in het samenvattingsrecord en commandoresultaat.

**Authenticatie-, netwerk-, timeout-, 400-, 404-, 429- en 5xx-fouten geven nooit automatisch tekstfallback.** Ook 501 is een serverfout, geen bewezen ontbrekende mogelijkheid. Redirects worden geweigerd, zodat een opaque body niet naar een ander endpoint kan worden doorgestuurd.

Versie 0.1 heeft deze expliciete grenzen:

- Native compaction van een prefix met **actieve afbeeldingen** wordt vooraf geweigerd. Afbeeldingen in de recente, ongewijzigde staart blijven door de stockadapter ondersteund; eerder duurzaam offloaded afbeeldingen kunnen wel in backups blijven staan. Voor een prefix met beelden: gebruik `/compact-portable` of sta expliciet summary-fallback toe. Zo ontstaan geen verborgen afbeeldingen die de stock image-offload niet meer kan bereiken.
- Een incompatibele switch werkt wanneer de oorspronkelijke context past. Moet daarvoor reductie plaatsvinden, dan weigert de strikte policy vóór native I/O. Gebruik eerst `/compact-portable`, kies een groter model of sta expliciet migratiesamenvatting toe. Native compaction opnieuw uitvoeren zou de portable originele context niet verkleinen.
- Native requestdruk is een **conservatieve schatting** van de opgeslagen serveritems, niet `usage.output_tokens` van de compaction-pass. Daardoor kan een kleine of niet aantoonbaar kleinere compaction worden geweigerd. Providergebruik wordt niet blind verrekend met een verkeerd geprijsd stock usage-anchor.
- De bestaande algemene occupancy-/breakdownweergaven blijven de **portable transcriptheuristiek** tonen en kunnen daarom veel groter zijn dan het native verzoek. De automatische native trigger gebruikt de routebewuste pluginmeter. De methode is zichtbaar in `/compact` en de bestaande Chat/Trajectory-samenvatting; er is geen nieuwe native-methodekolom aan de algemene statistiektabel toegevoegd.
- Zonder plugin verdwijnt de alias: hervatten daarop faalt veilig met ontbrekende adapter. Een expliciet gekozen gewone provider kan de leesbare transcriptie gebruiken, maar dat is niet identiek aan het herstellen van de oorspronkelijke gestructureerde rollen/bijlagen. Voor exact herstel installeer je de plugin opnieuw. De brongebeurtenissen blijven behouden.
- Alleen de vaste eerste-partij-Codex-route en modellen uit de huidige geïnstalleerde catalogus worden geprobeerd. Een catalogusvermelding is geen garantie dat jouw account het native endpoint ondersteunt.

## Verificatie

De tests draaien tegen de **geïnstalleerde, ongewijzigde DSH-pakketten**, niet tegen de eerdere aangepaste checkout. De externe HTTP- en credentialgrens gebruikt fixtures, geen echte accountgegevens. Tests omvatten complete wire-output, native replay, foutklassen, accountaffinity, toolparen, eigen/foreign replaystate, standaard fileprojectie, headerattributie, concurrentie, image-admission, bestaande trigger- en commandolifecycle, en strict V4-opslag met afzonderlijke procesherstart en fork.

Er is voor deze verificatie **geen live geauthenticeerde Codex-compaction-aanvraag** gedaan. Er is ook geen browsergestuurde visuele inspectie; de iconen en locale-resources worden distributie-technisch gecontroleerd.

```bash
node --test tests/*.test.mjs
```

De testmap wordt niet meegepakt. Het distributiepakket bevat runtime JavaScript, manifest, patch, originele SVG en Engelse/Nederlandse/Chinese metadata. Er zijn geen install- of buildscripts. De twee externe SDK-dependencies behouden hun eigen licenties.
