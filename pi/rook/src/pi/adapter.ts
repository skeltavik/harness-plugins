import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

// Observation never drives a turn. Keep traces free of prompts and provider data.
export function observe(pi: ExtensionAPI, record: (event: string) => void) {
  pi.on('session_start', () => {
    record('session_start');
  });
  pi.on('before_agent_start', () => {
    record('before_agent_start');
  });
  pi.on('agent_start', () => {
    record('agent_start');
  });
  pi.on('turn_start', () => {
    record('turn_start');
  });
  pi.on('context_with_system', () => {
    record('context_with_system');
  });
  pi.on('before_provider_request', () => {
    record('before_provider_request');
  });
  pi.on('turn_end', () => {
    record('turn_end');
  });
  pi.on('agent_end', () => {
    record('agent_end');
  });
  pi.on('session_before_compact', () => {
    record('session_before_compact');
  });
  pi.on('session_compact', () => {
    record('session_compact');
  });
  pi.on('session_compact_failed', () => {
    record('session_compact_failed');
  });
  pi.on('agent_before_settle', () => {
    record('agent_before_settle');
  });
  pi.on('agent_settled', () => {
    record('agent_settled');
  });
}
