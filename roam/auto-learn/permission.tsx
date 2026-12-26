import { Button, Heading, Stack, Text } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { type Access, ErrorLine, useAction, useHeld, useMe, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useId } from "react";
import css from "./brain.module.css";
import { Permission, type PermissionState } from "./contract.ts";
import { PolicyEditor } from "./defense-panel.tsx";
import { messages } from "./messages.ts";

export function PermissionPrompt({ where: { session, conversation } }: ComposerButtonProps) {
  return session && conversation
    ? <Watch key={session + "/" + conversation} session={session} conversation={conversation} />
    : null;
}

function Watch(target: { session: SessionId; conversation: ConversationKey }) {
  const me = useMe();
  const hold = useHeld(Permission, target, ["current"]);
  if (me?.kind !== "person" || hold.kind !== "ready") return null;
  const pending = hold.held.data.current?.pending;
  const sender = hold.held.can.send;
  if (!sender || !pending || pending.person !== me.person) return null;
  return <Consent key={pending.task} pending={pending} sender={sender} />;
}

function Consent({ pending, sender }: {
  pending: NonNullable<PermissionState["pending"]>; sender: Access<typeof Permission, "send">;
}) {
  const { t } = useMessages(messages);
  const action = useAction(sender);
  const heading = useId();
  const respond = (allow: boolean) => action.run(ctx => sender.respond({ task: pending.task, allow }, ctx));
  return (
    <Stack role="region" aria-labelledby={heading} data-learn-permission={pending.english !== undefined ? (pending.english ? "english_on" : "english_off") : pending.deep ? "deep_sweep" : pending.sweep ? "sweep" : pending.thinking ? "thoughts_on" : pending.policy ? "defense_set" : pending.dreaming ? "dream_on" : "enable"} gap="small" align="stretch"
      style={{ inlineSize: "100%", maxBlockSize: "45dvh", overflowY: "auto" }}>
      <Heading id={heading} level={3} size={5}>{t(pending.english !== undefined ? (pending.english ? "englishPrompt" : "originalPrompt") : pending.deep ? "deepPrompt" : pending.sweep ? "sweepPrompt" : pending.thinking ? "thoughtPrompt" : pending.policy ? "defensePrompt" : pending.dreaming ? "dreamPrompt" : "enablePrompt")}</Heading>
      <Text className={css.meta}>{t(pending.english !== undefined ? (pending.english ? "englishScope" : "originalScope") : pending.deep ? "deepScope" : pending.sweep ? "sweepScope" : pending.thinking ? "thoughtScope" : pending.policy ? "defenseHelp" : pending.dreaming ? "dreamScope" : "learningScope")}</Text>
      {pending.deep && <Text className={css.meta}>{pending.deep.model} · {pending.deep.provider}</Text>}
      {pending.policy && <PolicyEditor value={pending.policy} />}
      <ErrorLine text={action.error} />
      <Stack direction="row" wrap="wrap" gap="small" align="center">
        <Button data-learn="deny" hierarchy="secondary" disabled={action.pending} onClick={() => respond(false)}>{t("cancel")}</Button>
        <Button data-learn="allow" disabled={action.pending} onClick={() => respond(true)}>{t(pending.policy ? "applyPolicy" : "allowEnable")}</Button>
      </Stack>
    </Stack>
  );
}
