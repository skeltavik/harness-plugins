import { Button, ImageViewer, type ImageViewerItem } from "@earendil-works/elanor-react";
import { defineFacet, type SessionId, Translations, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type ItemCall, toolCard } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useEffectEvent, useState } from "react";
import { Screenshots } from "./contract.ts";
import { screenshots } from "./plugin.ts";
import css from "./picture.module.css";

const messages = screenshots.messages({
  en: {
    show: "Show screenshot", loading: "Loading screenshot…", failed: "Screenshot unavailable",
    retry: "Retry", close: "Close", download: "Download", actions: "Screenshot actions",
  },
  nl: {
    show: "Screenshot tonen", loading: "Screenshot laden…", failed: "Screenshot niet beschikbaar",
    retry: "Opnieuw", close: "Sluiten", download: "Downloaden", actions: "Screenshotacties",
  },
});

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  toolCard(self, "show_screenshot", {
    describe: () => ({ kind: "file", verb: messages.message("show") }),
    standalone: true, item: Screenshot,
  });
});

function Screenshot({ call }: { call: ItemCall }) {
  // A settled Code Mode call has only its subject, never its original details.
  const value = call.subject ?? call.details;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { screenshot: id, width, height } = value;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) return null;
  const size = typeof width === "number" && typeof height === "number" && width > 0 && height > 0
    ? { width, height } : undefined;
  return <Picture key={call.session + "/" + id} session={call.session} id={id} size={size} />;
}

function Picture({ session, id, size }: {
  session: SessionId; id: number; size?: { width: number; height: number };
}) {
  const { t } = useMessages(messages);
  const remote = useHeld(Screenshots, { session }, []);
  const reader = remote.kind === "ready" ? remote.held.can.read : undefined;
  const { overlap } = useAction(reader);
  const load = useEffectEvent(overlap);
  const [handle] = useState(() => ImageViewer.createHandle());
  const [picture, set] = useState<ImageViewerItem | null>();
  const [attempt, retry] = useState(0);

  useEffect(() => {
    set(undefined);
    if (!reader) return;
    const controller = new AbortController();
    const signal = controller.signal;
    let src: string | undefined;
    void load(ctx => reader.load(id, withAbortSignal(signal, ctx))).then(async result => {
      if (signal.aborted) return;
      if (result.kind !== "done") return set(null);
      const { mimeType, caption, data } = result.value;
      src = URL.createObjectURL(new Blob([data as Uint8Array<ArrayBuffer>], { type: mimeType }));
      const image = new Image();
      image.src = src;
      await image.decode();
      if (!signal.aborted) set({
        src, alt: caption, width: image.naturalWidth, height: image.naturalHeight,
        filename: "screenshot-" + id + "." + mimeType.split("/")[1],
      });
    }).catch(() => { if (!signal.aborted) set(null); });
    return () => {
      controller.abort();
      if (src) URL.revokeObjectURL(src);
    };
  }, [reader, id, attempt]);

  if (!reader || !picture) {
    const failed = picture === null || (remote.kind !== "loading" && !reader);
    return <div className={css.status} role="status">
      {!failed && size && <div className={css.placeholder}
        style={{ width: size.width, aspectRatio: size.width + " / " + size.height }} />}
      {failed ? t("failed") : t("loading")}
      {failed && reader && <Button hierarchy="tertiary" density="compact"
        onClick={() => retry(n => n + 1)}>{t("retry")}</Button>}
    </div>;
  }
  return <figure className={css.figure} data-inline-screenshot="">
    <ImageViewer.Trigger handle={handle} pictures={[picture]} index={0} className={css.thumbnail}>
      <img src={picture.src} alt={picture.alt} width={picture.width} height={picture.height} />
    </ImageViewer.Trigger>
    <figcaption>{picture.alt}</figcaption>
    <ImageViewer.Root handle={handle}>
      <ImageViewer.Popup zoom={{}} data-screenshot-viewer="">
        <ImageViewer.Picture />
        <ImageViewer.Actions aria-label={t("actions")}>
          <ImageViewer.Download aria-label={t("download")} />
        </ImageViewer.Actions>
        <ImageViewer.Close data-screenshot-close="" aria-label={t("close")} />
      </ImageViewer.Popup>
    </ImageViewer.Root>
  </figure>;
}
