// Isolated bridge only. No raw fields, exception strings or API data in IPC.
import https from 'node:https';
import type { IncomingMessage } from 'node:http';
import type { Ask } from './dialogs.ts';
import { validApiValue, type loginReader } from './logins.ts';
import { check, type ApiBinding, type Config } from './policy.ts';
import type { Status } from './workflow.ts';

type Owner = {
  ask: Ask;
  approve: (message:string) => Promise<void>;
  signal: AbortSignal;
};

// Only a small, closed set of conclusions can leave the bridge. Do not treat
// a proxy login page, an arbitrary JSON object or a redirect as success.
async function summary(response: IncomingMessage, service: ApiBinding['service']): Promise<Status> {
  try {
    if (response.statusCode === 401 || response.statusCode === 403) return 'apiRejected';
    if (response.statusCode !== 200 || !/^application\/json(?:\s*;|$)/i.test(response.headers['content-type'] ?? '')) {
      return 'apiUncertain';
    }
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of response) {
      size += chunk.length;
      if (size > 65536) return 'apiUncertain';
      chunks.push(chunk);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (service === 'github') {
      return Number.isSafeInteger(body?.id) && body.id > 0 && typeof body.login === 'string' && body.login.length > 0
        ? 'apiGitHub' : 'apiUncertain';
    }
    if (!Array.isArray(body?.data)) return 'apiUncertain';
    if (body.data.length === 0) return 'apiEmpty';
    const id = body.data[0]?.[service === 'unifi-console' ? 'id' : 'siteId'];
    return typeof id === 'string' && id.length > 0 ? 'apiSites' : 'apiUncertain';
  } finally { response.destroy(); }
}

function request(binding:ApiBinding, key:string, signal:AbortSignal): Promise<Status> {
  // One direct TLS connection, no redirects, proxy, cookie jar, retries or pool.
  const headers = binding.service === 'github' ? {Authorization:'Bearer ' + key} : {'X-API-Key':key};
  return new Promise((resolve,reject) => {
    https.get(binding.url, {
      headers:{Accept:'application/json','User-Agent':'pi-proton-pass',...headers},
      agent:false, rejectUnauthorized:true, minVersion:'TLSv1.2', maxHeaderSize:16384,
      signal:AbortSignal.any([signal,AbortSignal.timeout(10000)]),
    }, response => {
      summary(response,binding.service).then(resolve,reject);
    }).once('error',reject);
  });
}

async function pick(config:Config, deps:Pick<Owner,'ask'|'signal'>):Promise<ApiBinding | 'cancelled' | 'apiProfile'> {
  const {signal} = deps;
  if (signal.aborted) return 'cancelled';
  if (!config.apiKeys.size) return 'apiProfile';
  const choice = await deps.ask({kind:'api_profile',options:[...config.apiKeys.keys()]});
  const profile = config.apiKeys.get(choice[0]);
  check(choice.length === 1 && profile, 'denied');
  return signal.aborted ? 'cancelled' : profile;
}

// A separate approval and callback: the type request has no key consumer or provider path.
export async function identifyApiItem(config:Config, deps:Pick<Owner,'ask'|'signal'> & {
  identify:(title:string)=>Promise<Status>;
}):Promise<Status> {
  const profile = await pick(config,deps);
  if (typeof profile === 'string') return profile;
  const reply = await deps.ask({kind:'api_item_type',vault:config.vault,title:profile.title,profile:profile.name});
  check(reply.length === 1 && reply[0] === '', 'denied');
  if (deps.signal.aborted) return 'cancelled';
  const status = await deps.identify(profile.title);
  return deps.signal.aborted ? 'cancelled' : status;
}

// Deliberately separate from the HTTPS path. No URL, headers, key or sending
// callback enters this operation, and approval does not authorize use_api_key.
export async function diagnoseApiKey(config:Config, deps:Owner & {inspect:(title:string)=>Promise<Status>}):Promise<Status> {
  const profile = await pick(config,deps);
  if (typeof profile === 'string') return profile;
  await deps.approve([
    'Check ONE saved API key in Proton Pass? No request to the API provider.',
    'Vault: ' + config.vault, 'Title: ' + profile.title, 'Profile: ' + profile.name,
    'Check title, login type, empty username and password field format privately.',
    'Only a fixed diagnostic status will be shared with the agent.',
  ].join('\n'));
  if (deps.signal.aborted) return 'cancelled';
  const status = await deps.inspect(profile.title);
  return deps.signal.aborted ? 'cancelled' : status;
}

export async function useApiKey(config:Config, deps:Owner & {read:ReturnType<typeof loginReader>}):Promise<Status> {
  const {signal} = deps;
  const profile = await pick(config,deps);
  if (typeof profile === 'string') return profile;
  await deps.approve([
    'Send this stored API key ONCE to the following service?',
    'Vault: ' + config.vault, 'Title: ' + profile.title, 'Profile: ' + profile.name,
    'Service: ' + profile.service, 'GET ' + profile.url,
    'The recipient receives the key. Only a fixed result is shared with the agent.',
  ].join('\n'));
  if (signal.aborted) return 'cancelled';
  let started = false;
  let result:Status = 'apiItem';
  try {
    // save_secret creates a login without a username. Never fall back to a named account.
    await deps.read({title:profile.title,username:''}, async key => {
      check(!started && !signal.aborted && validApiValue(key), 'apiItem');
      started = true;
      result = await request(profile,key,signal);
    });
    return signal.aborted ? (started ? 'apiUncertain' : 'cancelled') : result;
  } catch {
    return started ? 'apiUncertain' : signal.aborted ? 'cancelled' : 'apiItem';
  }
}
