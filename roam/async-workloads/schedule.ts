import type { Job } from "./jobs.ts";

export function canLaunch(job: Job, active: Iterable<{job:Job}>) {
  let n = 0;
  for (const {job: other} of active) {
    if (other.machine === job.machine && other.cwd === job.cwd && ++n >= 2) return false;
  }
  return true;
}
export function pendingNotice(job: Job, inFlight: ReadonlySet<string>): job is Job & {requestId: string} {
  return !!job.wake && !job.notified && !!job.requestId && !inFlight.has(job.id);
}
