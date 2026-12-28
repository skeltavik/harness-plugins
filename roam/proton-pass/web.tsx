// The owner's side of Proton Pass: a compact panel above the message field
// while the session's agent waits for a private form, choice, input or review.
import { Button, Checkbox, Input, SelectionControlAndLabel, TextArea } from "@earendil-works/elanor-react";
import { defineFacet, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import { useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { composerPart, type ComposerButtonProps, toolCard } from "@earendil-works/pi-roam/v1/web/transcript";
import { useId, useState } from "react";
import { itemTypeText } from "../../pi/proton-pass/item-types.ts";
import { Dialogs, type Dialog, type DialogResponse } from "./contract.ts";
import { messages } from "./messages.ts";
import { protonPass } from "./plugin.ts";
import css from "./panel.module.css";

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  composerPart(self, { slot: "below", part: protonPass.id("dialog"), component: Slot });
  toolCard(self, "proton_pass", {
    describe: () => ({ kind: "tool", verb: messages.message("ask") }),
    summary: count => ({ message: messages.message("title"), count }),
  });
});

function Slot({ where: { session } }: ComposerButtonProps) {
  return session ? <Watch key={session} session={session} /> : null;
}

function Watch({ session }: { session: SessionId }) {
  const hold = useHeld(Dialogs, { session }, ["pending"]);
  const held = hold.kind === "ready" ? hold.held : undefined;
  const action = useAction(held);
  const pending = held?.data.pending ?? null;
  if (!held || !pending) return null;
  const send = (response: DialogResponse) => void action.run(ctx => held.plain.respond(response, ctx));
  return <Panel key={pending.id} dialog={pending} busy={action.pending} error={action.error} send={send} />;
}

function Panel({ dialog, busy, error, send }: {
  dialog: Dialog;
  busy: boolean;
  error?: string;
  send: (response: DialogResponse) => void;
}) {
  const { t } = useMessages(messages);
  const heading = useId();
  const itemType = dialog.kind === "approve" && dialog.title === "api_item_type";
  const [values, setValues] = useState<readonly string[]>(() =>
    dialog.kind === "form" ? dialog.fields.map(() => "") : []
  );
  const [remember, setRemember] = useState(false);
  const [text, setText] = useState("");
  const cancel = () => {
    if (!busy) send({ id: dialog.id, cancelled: true });
  };
  const ready = dialog.kind === "form"
    ? dialog.fields.every((field, i) => field.optional === true || (values[i] ?? "").length > 0)
    : dialog.kind === "input" ? text.length > 0 : true;
  const submit = () => {
    if (busy || !ready) return;
    if (dialog.kind === "form") {
      send({ id: dialog.id, cancelled: false, values: [...values], remember: dialog.remember ? remember : false });
    } else if (dialog.kind === "input") {
      send({ id: dialog.id, cancelled: false, text });
    }
  };
  const patch = (index: number, value: string) => {
    setValues(now => now.map((item, i) => i === index ? value : item));
  };
  return (
    <section
      className={css.panel}
      data-protonpass={dialog.kind}
      aria-label={t("title")}
      onKeyDown={e => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          cancel();
        }
      }}
    >
      <header className={css.head}>
        <h3 id={heading}>{dialog.kind === "approve" ? t("review") : dialog.kind === "choose" && dialog.title === itemTypeText("en").review.typePicker ? t("typePicker") : dialog.title}</h3>
        {dialog.kind === "form" && dialog.remember && (
          <SelectionControlAndLabel className={css.remember} control={
            <Checkbox.Root checked={remember} disabled={busy} onCheckedChange={setRemember}>
              <Checkbox.Indicator />
            </Checkbox.Root>
          }>
            {t("remember")}
          </SelectionControlAndLabel>
        )}
      </header>
      {dialog.kind !== "approve" && dialog.kind !== "choose" && dialog.kind !== "input" && dialog.lines.length > 0 && (
        <div className={css.info}>
          {dialog.lines.map((line, i) => <div key={i}>{line}</div>)}
        </div>
      )}
      {itemType && (
        <div className={css.info}>
          <div className={css.strong}>{t("typeQuestion")}</div>
          {(["typeVault", "typeTitle", "typeProfile"] as const).map((label, index) => (
            <div key={label}><strong>{t(label)}</strong> <bdi>{dialog.lines[index + 1]}</bdi></div>
          ))}
          <div>{t("typeNotice")}</div>
        </div>
      )}
      {dialog.kind === "approve" && !itemType && (
        <div className={css.info}>
          {dialog.lines.map((line, i) => <div key={i} className={i === 0 ? css.strong : undefined}>{line}</div>)}
        </div>
      )}
      {dialog.kind === "choose" && (
        <div className={css.body}>
          <div className={css.options} aria-labelledby={heading}>
            {dialog.options.map((option, i) => (
              <button
                key={i}
                type="button"
                className={css.option}
                data-protonpass-choice={i}
                disabled={busy}
                onClick={() => send({ id: dialog.id, cancelled: false, choice: i })}
              >
                {option}
              </button>
            ))}
          </div>
          {error && <div className={css.error} role="alert">{error}</div>}
        </div>
      )}
      {dialog.kind === "input" && (
        <div className={css.body}>
          <form onSubmit={e => {
            e.preventDefault();
            submit();
          }}>
            <Input
              autoFocus
              autoComplete="off"
              aria-labelledby={heading}
              data-protonpass-input=""
              disabled={busy}
              maxLength={4096}
              placeholder={dialog.placeholder}
              value={text}
              onValueChange={setText}
            />
          </form>
          {error && <div className={css.error} role="alert">{error}</div>}
        </div>
      )}
      {dialog.kind === "form" && (
        <div className={css.body}>
          <div className={css.info}>
            {dialog.lines.map((line, i) => <div key={i}>{line}</div>)}
          </div>
          <form onSubmit={e => {
            e.preventDefault();
            submit();
          }}>
            {dialog.fields.map((field, i) => (
              <label key={i} className={css.field} data-protonpass-field={i}>
                <span className={css.label}>
                  {field.label}
                  {field.optional && <span className={css.muted}> · {t("optional")}</span>}
                </span>
                {field.multiline ? (
                  <TextArea
                    autoComplete="off"
                    disabled={busy}
                    maxLength={65536}
                    rows={3}
                    value={values[i] ?? ""}
                    onValueChange={value => patch(i, value)}
                  />
                ) : (
                  <Input
                    autoComplete="off"
                    disabled={busy}
                    maxLength={65536}
                    type={field.secret ? "password" : "text"}
                    value={values[i] ?? ""}
                    onValueChange={value => patch(i, value)}
                  />
                )}
              </label>
            ))}
          </form>
          {error && <div className={css.error} role="alert">{error}</div>}
        </div>
      )}
      <footer className={css.actions}>
        <Button density="compact" hierarchy="tertiary" disabled={busy} data-protonpass-cancel="" onClick={cancel}>
          {t("cancel")}
        </Button>
        {dialog.kind === "approve" && (
          <Button
            density="compact"
            disabled={busy}
            data-protonpass-authorize=""
            onClick={() => send({ id: dialog.id, cancelled: false, confirmed: true })}
          >
            {t("authorize")}
          </Button>
        )}
        {dialog.kind === "form" && (
          <Button density="compact" disabled={busy || !ready} data-protonpass-submit="" onClick={submit}>
            {dialog.submit === "signIn" ? t("signIn") : t("save")}
          </Button>
        )}
        {dialog.kind === "input" && (
          <Button density="compact" disabled={busy || !ready} data-protonpass-submit="" onClick={submit}>
            {t("next")}
          </Button>
        )}
      </footer>
    </section>
  );
}
