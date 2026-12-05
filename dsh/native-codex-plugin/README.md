# Native Codex-compaction voor DSH

Deze standalone bundle voegt een aparte **Native Codex**-preset toe aan stock DSH (`0.2.2-rc.1` of `0.2.2-rc.5`, Node.js 24.9+). De bundle vervangt de LLM- en tokenmeterproviders in het gekozen profiel, maar wijzigt geen geïnstalleerde DSH-bestanden of bestaande presets.

## Installatie en gebruik

Installeer de SDK’s en koppel de hostmodules van dezelfde DSH-installatie die het profiel start. Voor het Arch-pakket `deepseek-dsh`:

```bash
plugin="$HOME/src/harness-plugins/dsh/native-codex-plugin"
dsh_modules="/usr/lib/node_modules/@deepseek-ai/dsh/node_modules"
npm --prefix "$plugin" install --ignore-scripts --no-package-lock
ln -sfnT "$dsh_modules/@deepseek-ai" "$plugin/node_modules/@deepseek-ai"
dsh plugin --profile web add "link:$plugin"
```

Pas het modulepad aan voor je installatie. Gebruik een apart testprofiel voor integratie: zelfs `--dump-config` kan `cordis.yml` herschrijven. Wijzig overrides in `cordis.patch.yml`, niet in de gegenereerde configuratie. Behandel patches als uitvoerbare configuratie.

Start een **nieuwe sessie** met preset **Native Codex** en provider **Codex native** (`codex-native`); alleen de provider kiezen is niet genoeg. Selecteer een model uit je Codex-catalogus en gebruik de normale OpenAI Codex-aanmelding in DSH. `/compact` meldt de gebruikte methode en eventuele fallbackreden. Gebruik `/compact-portable` als je bewust een gewone tekstsamenvatting wilt, bijvoorbeeld vóór een modelwissel.

## Gegevens en herstel

Native compaction stuurt de geselecteerde gespreksprefix naar het [Codex Responses-compaction-endpoint](https://github.com/openai/codex/blob/rust-v0.114.0/codex-rs/codex-api/src/endpoint/compact.rs). Account- of modelondersteuning is niet gegarandeerd: de tests gebruiken stock DSH met HTTP- en credentialfixtures, geen live geauthenticeerde aanvragen. Het nieuwere v2-triggerprotocol is niet geïmplementeerd.

Maak backups van **sessies én attachmentopslag**. Een JSONL-export bevat de private compaction-output niet; oude geschiedenis en bijlagen blijven bewaard. Zonder deze plugin verdwijnt de native alias en krijg je met een andere provider hoogstens de leesbare transcriptie. Installeer de plugin opnieuw voor exact herstel van rollen, bijlagen en toolparen.

## Fallback en grenzen

- Native compaction accepteert geen actieve afbeeldingen in de geselecteerde prefix. Gebruik `/compact-portable` voor zo’n prefix of stel bewust `nativeFallback: summary` in. Afbeeldingen in de ongewijzigde staart kunnen blijven staan.
- Bij een incompatibele modelwissel moet de oorspronkelijke context passen. Maak anders eerst een portable samenvatting of kies een groter model. Ook portable herstel kan mislukken als de oorspronkelijke geschiedenis niet meer past; het vervangt die geschiedenis dan niet.
- `nativeFallback` staat standaard op `error`. Optionele `summary`-fallback geldt alleen voor ontbrekende ondersteuning (waaronder HTTP 405), geselecteerde actieve afbeeldingen of toegestane incompatibele migratie; niet voor authenticatie-, netwerk-, timeout- of serverfouten.
- Algemene occupancy-statistieken schatten de portable transcriptie en kunnen groter zijn dan het native verzoek. Automatische native compaction gebruikt een aparte schatting en kan compaction weigeren als de winst niet aantoonbaar is.

Voor offline ontwikkelchecks, zie [Contributing](../../CONTRIBUTING.md).
