import { defineFacet, Translations, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type FileViewerProps, fileViewer } from "@earendil-works/pi-roam/v1/web/files";
import { useEffect, useEffectEvent, useState } from "react";
import { messages } from "./messages.ts";
import { xlsxPlugin } from "./plugin.ts";
import { Workbook } from "./view.tsx";
import { type Book, maxBytes, openBook, SizeLimit } from "./workbook.ts";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	fileViewer(self, {
		viewer: xlsxPlugin.id("workbook"),
		title: messages.message("title"),
		extensions: ["xlsx"],
		holds: "bytes",
		component: Viewer,
	});
});

export function Viewer({ file, onStatus }: FileViewerProps) {
	const { t } = useMessages(messages);
	const [book, setBook] = useState<Book>(),
		action = useAction();
	const run = useEffectEvent(action.overlap);
	const report = useEffectEvent((error?: "load" | "large" | "bad") =>
		onStatus(error ? { kind: "failed", text: t(error) } : { kind: "shown" }),
	);
	useEffect(() => {
		const ctrl = new AbortController();
		setBook(undefined);
		if (file.size > maxBytes) {
			report("large");
			return;
		}
		void run(async (context) => {
			const ctx = withAbortSignal(ctrl.signal, context);
			const res = await fetch(await file.url("once", ctx), {
				signal: ctx.abortSignal,
			});
			if (!res.ok) return "load" as const;
			const bytes = await res.arrayBuffer();
			if (ctrl.signal.aborted) return "load" as const;
			try {
				return await openBook(new Uint8Array(bytes));
			} catch (e) {
				return e instanceof SizeLimit ? ("large" as const) : ("bad" as const);
			}
		}).then((r) => {
			if (ctrl.signal.aborted) return;
			if (r.kind !== "done") return report("load");
			if (typeof r.value === "string") return report(r.value);
			setBook(r.value);
			report();
		});
		return () => ctrl.abort();
	}, [file]);
	return book ? <Workbook book={book} /> : null;
}
