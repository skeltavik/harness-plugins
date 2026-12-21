import type { ExtensionAPI, ExtensionFactory } from '@earendil-works/pi-coding-agent';
import { object } from './protocol.ts';

// Opt-in adapter for pi-goal 0.1.7. It still owns the tools, state, accounting,
// prompts and pause/resume command. Only its automatic follow-up is deferred.
export function withGoalGuard(goal: ExtensionFactory): ExtensionFactory {
  return pi => {
    type Message = Parameters<ExtensionAPI['sendMessage']>[0];
    let proposed: Message | undefined;
    let active = false, compactionFailed = false, idleSteps = 0;
    let stopReason: string | undefined;
    function reset() {
      active = compactionFailed = false;
      stopReason = undefined;
      proposed = undefined;
      idleSteps = 0;
    }
    pi.on('session_start', reset);
    pi.on('session_tree', reset);
    pi.on('session_shutdown', reset);
    pi.on('agent_settled', reset);
    pi.on('agent_start', () => { active = true; });
    pi.on('turn_start', () => {
      stopReason = undefined;
      proposed = undefined;
    });
    pi.on('turn_end', event => {
      if (event.outcome !== 'completed' || event.message.role !== 'assistant') return;
      stopReason = event.message.stopReason;
      // A failed threshold compaction need not stop Pi. Count only finalized work
      // after that failure, not a nested tool call or a goal status check.
      if (event.toolResults.some(r => !r.isError && !['get_goal', 'create_goal', 'update_goal'].includes(r.toolName))) {
        compactionFailed = false;
        idleSteps = 0;
      }
    });
    pi.on('session_compact_failed', () => { if (active) compactionFailed = true; });
    pi.on('session_compact', () => { compactionFailed = false; });
    pi.on('agent_before_settle', (event, ctx) => {
      const message = proposed;
      proposed = undefined;
      if (!message || event.continue || ctx.hasPendingMessages() || event.context.pendingMessages.length) return;
      let reason: string | undefined;
      if (ctx.signal?.aborted || event.outcome === 'aborted') reason = 'run aborted';
      else if (compactionFailed) reason = 'context compaction failed or was cancelled without recovery';
      else if (event.outcome !== 'completed') reason = `turn ended with ${event.outcome}`;
      else if (stopReason !== 'stop') reason = `no clean assistant stop (${stopReason ?? 'missing response'})`;
      else if (idleSteps >= 3) reason = 'three consecutive steps without successful non-goal tool work';
      if (reason) {
        ctx.ui.notify(`Goal follow-up withheld: ${reason}. The goal is unchanged.`, 'warning');
        return;
      }
      idleSteps++;
      return { entries: [...event.entries, { type: 'custom_message', ...message }], continue: true };
    });
    return goal({
      ...pi,
      sendMessage(message, options) {
        const details = message.details;
        if (message.customType === 'pi-goal-event' && object(details)) {
          if (active && options?.triggerTurn && (details.kind === 'continuation' || details.kind === 'budget_limited')) {
            proposed = message;
            return;
          }
          // A pause, completion or replacement invalidates an older proposal.
          proposed = undefined;
        }
        pi.sendMessage(message, options);
      },
    });
  };
}
