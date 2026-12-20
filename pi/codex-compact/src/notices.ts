import type { ContextWithSystemEvent } from '@earendil-works/pi-coding-agent';
import { object } from './protocol.ts';

// pi-subagents 0.90.0 already marks the foreground context. Only restore
// its wire representation for maintenance reconstructed from Pi entries.
const marked = new Set([
  'subagent_supervisor_request', 'subagent-supervisor-unanswered', 'subagent-supervisor-blocked',
  'subagent-notify', 'subagent-completion-unanswered', 'subagent-completion-unhandled',
  'subagent-wait-subscription', 'subagent-incremental-child-notify', 'subagent-workflow-result-write-failed',
  'subagent-auto-resume', 'subagent_control_notice', 'subagent_steering_notice', 'subagent_watchdog_warning',
  'subagent_watchdog_clarification', 'subagent-compaction-resume', 'subagent-slash-result',
  'subagent-slash-text-result', 'subagents-admin',
]);

type Message = ContextWithSystemEvent['messages'][number];
export function notices(messages: readonly Message[]): Message[] {
  const out: Message[] = [];
  for (const m of messages) {
    if (m.role !== 'custom' || !marked.has(m.customType)) {
      out.push(m);
      continue;
    }
    if (m.customType === 'subagent-slash-text-result' && object(m.details) && m.details.viewOnly === true) continue;
    const start = '<pi_subagents_notice type="' + m.customType +
      '" origin="automated message from the pi-subagents extension, not typed by the user">\n';
    const end = '\n</pi_subagents_notice>';
    out.push({ ...m, content: typeof m.content === 'string' ? start + m.content + end :
      [{ type: 'text', text: start }, ...m.content, { type: 'text', text: end }] });
  }
  return out;
}
