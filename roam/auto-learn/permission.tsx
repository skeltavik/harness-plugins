import { Button, Heading, Stack, Text } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { type Access, ErrorLine, useAction, useHeld, useMe, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useId } from "react";
import css from "./brain.module.css";
import { Permission, type PermissionState } from "./contract.ts";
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
  const enable = pending.mode === "enable";
  const respond = (allow: boolean) => action.run(ctx => sender.respond({ task: pending.task, allow }, ctx));
  return (
    <Stack role="region" aria-labelledby={heading} data-learn-permission={pending.mode} gap="small" align="stretch"
      style={{ inlineSize: "100%", maxBlockSize: "45dvh", overflowY: "auto" }}>
      <Heading id={heading} level={3} size={5}>{t(enable ? "enablePrompt" : "managePrompt")}</Heading>
      {enable && <Text className={css.meta}>{t("learningScope")}</Text>}
      <Text className={css.meta}>{t("manageAccess")}</Text>
      <ErrorLine text={action.error} />
      <Stack direction="row" wrap="wrap" gap="small" align="center">
        <Button data-learn="deny" hierarchy="secondary" disabled={action.pending} onClick={() => respond(false)}>{t("cancel")}</Button>
        <Button data-learn="allow" disabled={action.pending} onClick={() => respond(true)}>{t(enable ? "allowEnable" : "allowOnce")}</Button>
      </Stack>
    </Stack>
  );
}
