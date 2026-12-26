import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useMemo, useRef } from "react";
import { Blocks } from "./blocks.tsx";
import { messages } from "./messages.ts";

import css from "./panel.module.css";
import { type PartialAnswer, preview, streaming } from "./stream.ts";

export function LivePreview(params: { session: SessionId; conversation: ConversationKey }) {
	const feed = useHeld(AgentConversation, params, ["view"]);
	const item = feed.kind === "ready" ? streaming(feed.held.data.view) : undefined;
	if (!item || (!item.title && !item.source)) return null;
	return <Preview key={item.id} item={item} />;
}
export function Preview({ item }: { item: PartialAnswer }) {
	const { t } = useMessages(messages);
	const program = useMemo(() => preview(item.source), [item.source]);
	const end = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const el = end.current;
		if (el && item.source) el.scrollTop = el.scrollHeight;
	}, [item.source]);
	return (
		<section className={css.streaming} aria-busy="true" aria-label={t("preview")} data-live-ui="">
			<div className={css.panel}>
				<div className={css.header}>
					<h3>{item.title || t("kindTitle")}</h3>
					<small>{t("preview")}</small>
				</div>
				{program && (
					<div className={css.progress} ref={end} inert>
						<div className={css.body}>
							<Blocks program={program} state={program.defaults} set={() => {}} />
						</div>
					</div>
				)}
			</div>
		</section>
	);
}
