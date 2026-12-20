import type { ExtensionAPI, ExtensionFactory } from '@earendil-works/pi-coding-agent';
import { object } from './protocol.ts';

// Opt-in adapter for pi-goal 0.1.7. It still owns the tools, state, accounting,
// prompts and pause/resume command. Only its automatic follow-up is deferred.
export function withGoalGuard(goal: ExtensionFactory): ExtensionFactory {
  return pi => {
    type Message = Parameters<ExtensionAPI['sendMessage']>[0];
    let proposed: Message | undefined;
    let active = false, clean = false, failed = false, idleSteps = 0;
    function reset() {
      active = clean = failed = false;
      proposed = undefined;
      idleSteps = 0;
    }
    pi.on('session_start', reset);
    pi.on('session_tree', reset);
    pi.on('session_shutdown', reset);
    pi.on('agent_settled', reset);
    pi.on('agent_start', () => { active = true; });
    pi.on('turn_start', () => {
      clean = false;
      proposed = undefined;
    });
    pi.on('turn_end', event => {
      clean = event.outcome === 'completed' && event.message.role === 'assistant' && event.message.stopReason === 'stop';
    });
    pi.on('tool_result', event => {
      if (!event.isError && !['get_goal', 'create_goal', 'update_goal'].includes(event.toolName)) idleSteps = 0;
    });
    pi.on('session_compact_failed', () => { if (active) failed = true; });
    pi.on('agent_before_settle', (event, ctx) => {
      const message = proposed;
      proposed = undefined;
      if (!message || event.continue || ctx.hasPendingMessages() || event.context.pendingMessages.length) return;
      if (failed || !clean || event.outcome !== 'completed' || ctx.signal?.aborted || idleSteps >= 3) {
        ctx.ui.notify('Goal follow-up withheld after a failed turn or three steps without successful tool work. The goal is unchanged.', 'warning');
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
