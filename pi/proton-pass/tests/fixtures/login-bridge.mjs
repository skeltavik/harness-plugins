// Child-process fixture only: substitute all external programs before loading the real bridge.
import fs from 'node:fs';
import {EventEmitter} from 'node:events';
import cp from 'node:child_process';
import {PassThrough} from 'node:stream';
import {syncBuiltinESMExports} from 'node:module';

const scratch = process.cwd();
const virtual = new Set();
const {existsSync,lstatSync} = fs;
fs.existsSync = path => virtual.has(path) || existsSync(path);
fs.lstatSync = (path,opts) => virtual.has(path) ? {isSocket:()=>true,dev:1,ino:2} : lstatSync(path,opts);
fs.accessSync = () => {};
const secret = 'fixture-private-only';
let submitted = 0;
const refuse = () => { throw new Error('Unmocked invocation'); };
cp.execFile = (file,args,opts,reply) => {
  const cmd = args[0];
  let result;
  if (file === '/usr/bin/getconf') result = scratch + '/';
  else if (cmd === 'info') result = JSON.stringify({id:'N/A',personal_access_token_name:'[Agent] pi-proton-pass'});
  else if (cmd === 'share') result = JSON.stringify({shares:[{name:'Example',share_role:'Viewer',id:'share'}]});
  else if (file === '/usr/bin/ssh-add') result = 'ssh-ed25519 YWJj test';
  else if (file === '/usr/bin/ssh' && args.includes('check')) result = '';
  else if (cmd === 'item' && args[1] === 'list') result = JSON.stringify({items:[{title:'Example service',id:'item'}]});
  else if (cmd === 'item' && args[1] === 'view') result = args.includes('username') ? 'demo' : secret;
  else refuse();
  queueMicrotask(()=>reply(null,result));
  return {stdin:new PassThrough()};
};
cp.spawn = (file,args,options) => {
  if(JSON.stringify({args,options}).includes(secret)) refuse();
  const child = Object.assign(new EventEmitter(),{
    pid:1,exitCode:null,stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
    kill(){queueMicrotask(()=>child.emit('close'));},
  });
  if (args[0]==='ssh-agent') virtual.add(args.at(-1));
  else if (file==='/usr/bin/ssh' && args.includes('-M')) virtual.add(args[args.indexOf('-S')+1]);
  else if (file==='/usr/bin/ssh' && args.at(-1).includes('UNIX-CONNECT:/run/demo/terminal.sock')) {
    child.stdin.on('data',data=>{
      const text = data.toString();
      if(text==='\x15\r') child.stdout.write('node-7 login: ');
      else if(text==='demo\r') child.stdout.write('demo\r\nPassword: ');
      else if(text===secret+'\r'){submitted++;child.stdout.write(secret);}
      else if(text!=='x\x15') refuse();
    });
  } else refuse();
  return child;
};
// Keep runtime directories inside this disposable HOME on both supported platforms.
const {platform}=process;
if(platform==='linux') Object.defineProperty(process,'platform',{value:'darwin'});
syncBuiltinESMExports();
await import('../../bridge.ts');
if(submitted!==1) process.exitCode=2;
