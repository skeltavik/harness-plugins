import { Button, Card, Heading, SegmentedControl, Stack, Text } from "@earendil-works/elanor-react";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import type { Defense, Policy } from "./contract.ts";
import css from "./brain.module.css";
import { messages } from "./messages.ts";

export function PolicyEditor({ value, change }: { value: Policy; change?: (policy: Policy) => void }) {
  const { t } = useMessages(messages);
  return <Stack gap="small" align="stretch">
    {(["sensitive_data", "detect_secrets", "eu_pii", "base64_decode"] as const).map(rule => (
      <Stack key={rule} direction="row" gap="auto" wrap="wrap" align="center">
        <Text>{t(rule)}</Text>
        {change ? <SegmentedControl.Root<"block" | "redact"> density="compact" aria-label={t(rule)} value={[value[rule]]}
          onValueChange={([next]) => { if (next) change({ ...value, [rule]: next }); }}>
          {(["block", "redact"] as const).map(mode => <SegmentedControl.Item key={mode} value={mode}
            data-defense={rule + "-" + mode}>{t(mode)}</SegmentedControl.Item>)}
        </SegmentedControl.Root> : <Text>{t(value[rule])}</Text>}
      </Stack>
    ))}
    {(["credit_card", "bsn"] as const).map(key => {
      const yes = value.exclude.includes(key);
      const label = t(key === "credit_card" ? "skipCard" : "skipBsn");
      return change ? <Button key={key} data-defense={key} aria-pressed={yes} hierarchy={yes ? "primary" : "secondary"}
        onClick={() => change({ ...value, exclude: yes ? value.exclude.filter(x => x !== key) : [...value.exclude, key] })}>
        {yes ? "✓ " : ""}{label}</Button> : yes ? <Text key={key}>{label}</Text> : null;
    })}
  </Stack>;
}

export function DefensePanel({ value, busy, save }: {
  value: Defense; busy: boolean; save: (policy: Policy) => Promise<boolean>;
}) {
  const { t, locale } = useMessages(messages);
  const [draft, set] = useState<{ base: string; next: Policy }>();
  const base = JSON.stringify(value.policy);
  const stale = draft && draft.base !== base;
  return <Stack align="stretch" gap="small">
    <Button data-learn="defense" hierarchy="tertiary" aria-expanded={!!draft} disabled={busy}
      onClick={() => set(draft ? undefined : { base, next: value.policy })}>{t("defense")} · {value.audit.length}</Button>
    {draft && <Card><Stack align="stretch" gap="medium">
      <Text className={css.meta}>{t("defenseHelp")}</Text>
      <PolicyEditor value={draft.next} change={next => set({ ...draft, next })} />
      {stale && <Text>{t("policyChanged")}</Text>}
      <Stack direction="row" gap="small" wrap="wrap">
        <Button data-learn="defense-save" disabled={!!stale || busy || JSON.stringify(draft.next) === base}
          onClick={async () => { if (await save(draft.next)) set(undefined); }}>{t("applyPolicy")}</Button>
        <Button hierarchy="tertiary" onClick={() => set(undefined)}>{t("cancel")}</Button>
      </Stack>
      <Heading level={2} size={5}>{t("auditTitle")}</Heading>
      {!value.audit.length && <Text className={css.meta}>{t("noAudit")}</Text>}
      {value.audit.slice(-8).reverse().map((entry, index) => <Text className={css.meta} key={index}>
        {new Date(entry.at).toLocaleString(locale)} · {t(entry.source)} · {t(entry.action)} · {entry.patterns.join(", ")}
      </Text>)}
    </Stack></Card>}
  </Stack>;
}
