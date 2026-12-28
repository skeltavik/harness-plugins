// Only these ItemSummary.item_type literals from pass-cli can become a result.
// Never forward arbitrary CLI text, custom labels or nested item content.
const kinds = Object.freeze({
  login:'itemLogin', note:'itemNote', alias:'itemAlias', credit_card:'itemCreditCard',
  identity:'itemIdentity', ssh_key:'itemSshKey', wifi:'itemWifi', custom:'itemCustom',
} as const);
export type ItemTypeStatus = typeof kinds[keyof typeof kinds];
export const itemTypeStatuses = Object.freeze(Object.values(kinds));
export function knownItemType(value:unknown): ItemTypeStatus | undefined {
  return typeof value === 'string' && Object.hasOwn(kinds,value) ? kinds[value as keyof typeof kinds] : undefined;
}

// The CLI bridge, TUI and Roam share the same closed, translated result set.
type Labels = Record<ItemTypeStatus | 'itemTypeUnknown' | 'itemLoginMismatch' | 'apiDiagList' | 'apiDiagMissing' | 'apiDiagDuplicate' | 'apiDiagTitle',string>;
type Review = Record<'typeQuestion'|'typeNotice'|'typeVault'|'typeTitle'|'typeProfile'|'typePicker',string>;
const translations:Record<string,{results:Labels;review:Review}> = {
  en:{
    results:{
      apiDiagList: 'Could not verify a complete, correctly scoped list of active vault items. Check the CLI and Viewer grant.',
      apiDiagMissing: 'No matching active item in the configured vault. Check the profile title and vault.',
      apiDiagDuplicate: 'Multiple active items match this title, including spelling variants. Use a unique title.',
      apiDiagTitle: 'The item title differs in case, whitespace or Unicode spelling. The profile requires an exact title.',
      itemLogin:'Proton Pass item type: Login (login).',
      itemNote:'Proton Pass item type: Secure note (note).',
      itemAlias:'Proton Pass item type: Email alias (alias).',
      itemCreditCard:'Proton Pass item type: Credit card (credit_card).',
      itemIdentity:'Proton Pass item type: Identity (identity).',
      itemSshKey:'Proton Pass item type: SSH key (ssh_key).',
      itemWifi:'Proton Pass item type: Wi-Fi (wifi).',
      itemCustom:'Proton Pass item type: Custom item (custom).',
      itemTypeUnknown:'The CLI did not provide a recognized item type. No type was inferred.',
      itemLoginMismatch:'The CLI reported Login (login), but the login filter did not confirm it. No fields read.',
    },
    review:{
      typePicker:'Select API profile',
      typeQuestion:'Share the Proton Pass item type for this profile?',
      typeNotice:'Only the type or a fixed lookup status is shared. No item fields are requested and the API provider is not contacted.',
      typeVault:'Vault', typeTitle:'Item title', typeProfile:'Profile',
    },
  },
  nl:{
    results:{
      apiDiagList:'De actieve kluisitems konden niet volledig worden gecontroleerd. Controleer de CLI en de Viewer-toegang.',
      apiDiagMissing:'Geen actief item met deze titel in de ingestelde kluis. Controleer de profieltitel en kluis.',
      apiDiagDuplicate:'Meerdere actieve items hebben deze titel of een schrijfvariant. Gebruik een unieke titel.',
      apiDiagTitle:'De titel verschilt in hoofdletters, spaties of Unicode-spelling. De titel moet exact overeenkomen.',
      itemLogin:'Proton Pass-itemtype: inloggegevens (login).',
      itemNote:'Proton Pass-itemtype: beveiligde notitie (note).',
      itemAlias:'Proton Pass-itemtype: e-mailalias (alias).',
      itemCreditCard:'Proton Pass-itemtype: kredietkaart (credit_card).',
      itemIdentity:'Proton Pass-itemtype: identiteit (identity).',
      itemSshKey:'Proton Pass-itemtype: SSH-sleutel (ssh_key).',
      itemWifi:'Proton Pass-itemtype: wifi (wifi).',
      itemCustom:'Proton Pass-itemtype: aangepast item (custom).',
      itemTypeUnknown:'De CLI gaf geen herkenbaar itemtype door. Het type is niet afgeleid uit andere gegevens.',
      itemLoginMismatch:'De CLI meldde inloggegevens (login), maar het loginfilter bevestigde dit niet. Geen velden gelezen.',
    },
    review:{
      typePicker:'Kies een API-profiel',
      typeQuestion:'Wil je het Proton Pass-itemtype voor dit profiel delen?',
      typeNotice:'Alleen het type of een vaste status wordt gedeeld. Er worden geen velden opgevraagd en de API-aanbieder wordt niet gecontacteerd.',
      typeVault:'Kluis', typeTitle:'Itemtitel', typeProfile:'Profiel',
    },
  },
};
export function itemTypeText(locale = Intl.DateTimeFormat().resolvedOptions().locale) {
  const language = locale.toLowerCase().split('-')[0];
  return Object.hasOwn(translations,language) ? translations[language] : translations.en;
}
