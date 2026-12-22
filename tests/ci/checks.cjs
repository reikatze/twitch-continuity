'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict'),vm=require('node:vm'),crypto=require('node:crypto');
const {parse}=require('./parse.cjs');
const filename='twitch-continuity.user.js';
function validate(source){
 new vm.Script(source,{filename}); // JavaScript syntax, no execution.
 const header=source.match(/^\/\/ ==UserScript==\r?\n([\s\S]*?)^\/\/ ==\/UserScript==\s*$/m);
 assert(header,'Missing userscript metadata block');
 assert.equal(header.index,0,'Metadata must be at the beginning of the file');
 const tags=new Map();
 for(const line of header[1].split(/\r?\n/)){
  const item=line.match(/^\/\/\s+@([\w-]+)(?:\s+(.*))?$/);
  if(item){const list=tags.get(item[1])||[];list.push((item[2]||'').trim());tags.set(item[1],list);}
 }
 const values=key=>tags.get(key)||[];
 const only=key=>{assert.equal(values(key).length,1,'Expected exactly one @'+key);return values(key)[0];};
 const root='https://github.com/reikatze/twitch-continuity';
 const url='https://raw.githubusercontent.com/reikatze/twitch-continuity/refs/heads/main/twitch-continuity.user.js';
 for(const [key,expected] of Object.entries({name:'Twitch Continuity',namespace:'local.twitch.continuity',author:'reikatze',homepageURL:root,supportURL:root+'/discussions',license:'Custom',updateURL:url,downloadURL:url,'run-at':'document-start','inject-into':'page',sandbox:'raw',grant:'none',noframes:'',attribution:'Original project ('+root+')'})){
   assert.equal(only(key),expected,'Incorrect @'+key);
 }
 assert(only('description').length>0,'Missing description');
 assert.deepEqual([...values('match')].sort(),['https://player.twitch.tv/*','https://www.twitch.tv/*']);
 assert.equal(values('contributionURL').length,0,'Unexpected contribution URL');
 const version=only('version');
 assert(/^\d+\.\d+\.\d+$/.test(version),'Expected numeric X.Y.Z version');
 const runtimeVersions=[
  ['diagnostic session',/debug\(\s*['"]session-start['"]\s*,\s*\{\s*kind\s*:\s*['"](\d+\.\d+\.\d+)['"]/g],
  ['diagnostic export',/\bversion\s*:\s*['"](\d+\.\d+\.\d+)['"]/g],
  ['overlay',/Twitch Continuity v(\d+\.\d+\.\d+)/g],
 ];
 for(const [label,pattern] of runtimeVersions){
  const found=[...source.matchAll(pattern)].map(m=>m[1]);
  assert(found.length>0,'Missing '+label+' version');
  for(const value of found)assert.equal(value,version,label+' version mismatch');
 }
 // Only decoded string and template tokens; regex definitions are not credentials.
 const literals=parse(source).tokens.filter(t=>['string','template'].includes(t.type.label));
 const shapes=[
  /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/,
  /\b(?:gh[pousr]_|github_pat_|xox[baprs]-|sk-(?:proj-|live-|test-)?|(?:sk|rk)_(?:live|test)_)[A-Za-z0-9_-]{12,}/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\bAIza[A-Za-z0-9_-]{35}\b/,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/,
  /\b(?:OAuth|Bearer|Basic)\s+[A-Za-z0-9._~+\/=-]{20,}\b/i,
  /https?:\/\/[^/\s:@]+:[^/\s@]+@[^/\s]+/,
  /(?:[?&]|\b)(?:access_token|refresh_token|client_secret|password|api_key|signature|token|sig)=[A-Za-z0-9_.~%+-]{20,}/i
 ];
 for(const t of literals)for(const shape of shapes)assert(!shape.test(String(t.value)),'Possible embedded credential at source offset '+t.start);
 return version;
}
if(require.main===module){
 const bytes=fs.readFileSync(filename);
 const version=validate(bytes.toString('utf8'));
 if(process.env.GITHUB_REF_TYPE==='tag')assert.equal(process.env.GITHUB_REF_NAME,'v'+version,'Release tag must match @version');
 console.log('PASS: syntax, userscript metadata, runtime versions, and recognizable static credentials; v'+version);
 console.log('Distribution SHA-256: '+crypto.createHash('sha256').update(bytes).digest('hex'));
}
module.exports={validate};
