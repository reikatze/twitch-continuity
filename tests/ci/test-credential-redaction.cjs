const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const {findAnchor} = require('./source-anchor.cjs');
const source=fs.readFileSync('twitch-continuity.user.js','utf8');
const create=vm.runInNewContext('('+source.slice(findAnchor(source,'function createDebugLog('),findAnchor(source,'\nconst debugLog ='))+')');
const log=create();
const short='SYNTHETIC_VALUE_0123456789';
const other='SYNTHETIC_SECOND_12345';
const cases=[
 ['OAuth header', 'Authorization: OAuth '+short, short],
 ['Bearer header', 'authorization=Bearer '+short, short],
 ['Basic header', 'Proxy-Authorization: Basic '+short, short],
 ['Standalone scheme', 'server returned Bearer '+short, short],
 ['Lowercase scheme', 'oauth '+short, short],
 ['Form-encoded scheme', 'OAuth+'+short, short],
 ['Quoted JSON header', JSON.stringify({authorization:'OAuth '+short}), short],
 ['Escaped JSON header', String.raw`{\"Authorization\":\"Bearer `+short+String.raw`\"}`, short],
 ['Single-quoted header', "'Authorization': 'OAuth "+short+"'", short],
 ['Folded header', 'Authorization:\r\n\tBearer '+short, short],
 ['Multivalue cookie', 'Cookie: first='+short+'; second='+other, short],
 ['Set-Cookie', 'Set-Cookie: first='+short+'; Secure', short],
 ['Refresh token', 'refreshToken = '+short, short],
 ['Access token', 'access_token='+short, short],
 ['ID token', 'id_token='+short, short],
 ['Client integrity', 'client-integrity: '+short, short],
 ['Client secret', 'clientSecret: '+short, short],
 ['Device ID', 'X-Device-ID: '+short, short],
 ['Session identifier', 'sessionID: '+short, short],
 ['Session token', 'session-token='+short, short],
 ['API key', 'X-API-Key: '+short, short],
 ['Credential value with spaces', 'password="first '+short+' then '+other+'"', short],
 ['CSRF token', 'csrf_token='+short, short],
 ['Private key', '-----BEGIN PRIVATE KEY-----\n'+short+'\n-----END PRIVATE KEY-----', short],
 ['Encoded header', encodeURIComponent('Authorization: Bearer '+short), short],
 ['Double-encoded header', encodeURIComponent(encodeURIComponent('Authorization: Bearer '+short)), short],
 ['Unicode escaped label', String.raw`\\u0061uthorization: Bearer `+short, short],
 ['Hex escaped label', String.raw`\\x61uthorization: `+short, short],
 ['Signed URL', 'https://video.example.test/stream.m3u8?sig='+short, short],
 ['Encoded signed URL', encodeURIComponent('https://example.test/?token='+short), short],
 ['JWT-shaped synthetic value', 'eyJTESTONLY.eyJ'+short+'.dummySignature', short],
 ['Recognizable GitHub token prefix', 'ghp_'+short, short],
 ['Recognizable API key prefix', 'sk-proj-'+short, short],
 ['Long unlabeled opaque value', 'prefix '+'a'.repeat(48)+short, short],
 ['Before truncation', 'x '.repeat(140)+'Authorization: OAuth '+short, short],
 ['Oversized scalar', 'x'.repeat(17000)+short, short]
];
for(const [name,text,secret] of cases){
  const test=create();
  test.add(text,{reason:text,variants:[text,'1080p60'],tokenRef:'token-1',fingerprint:'fp-1234567890abcdef12345678',channel:'channel-1'},text);
  test.record({status:text,reason:text,channel:'SYNTHETIC_CHANNEL',token:short,headers:{authorization:short}},'worker-1');
  const snapshot=test.snapshot();
  const raw=JSON.stringify(snapshot);
  const exported=JSON.stringify(snapshot,test.exportReplacer,2);
  assert(!raw.includes(secret)&&!raw.includes(other),name+' leaked before export');
  assert(!exported.includes(secret)&&!exported.includes(other),name+' leaked on export');
  assert(raw.includes('[redacted'),name+' did not produce a redaction');
  assert(raw.includes('1080p60'),name+' accidentally truncated variant label');
  assert(!raw.includes('SYNTHETIC_CHANNEL'),name+' leaked channel name');
}
const ordinary={
  reason:'HTTP 429: rate limited',status:'Native playback',channel:'channel-1',tokenRef:'token-20',
  fingerprint:'fp-1234567890abcdef12345678',tokenPresent:true,signed:true,ttlSeconds:600,
  claimPlayer:'site',claimPlatform:'web',variants:['360p','1080p60'],context:'background-pip',
  continuityFlags:['show','\x61\x64\x73=true'].join('_'),count:2
};
log.add('request',ordinary,'worker-1');
const saved=JSON.parse(JSON.stringify(log.snapshot()));
assert.deepEqual(saved.entries[0].data,ordinary);
assert.deepEqual(JSON.parse(JSON.stringify(saved,log.exportReplacer)),saved);
const note='A normal diagnostic summary. '.repeat(20);
const summary={note,nested:{authorization:'Bearer '+short,sessionId:other,client_integrity:{value:short},unstructured:'OAuth '+other},count:1,active:true};
const exported=JSON.parse(JSON.stringify(summary,log.exportReplacer));
assert.equal(exported.note,note);
assert.equal(exported.nested.authorization,'[redacted]');
assert.equal(exported.nested.sessionId,'[redacted]');
assert.equal(exported.nested.client_integrity,'[redacted]');
assert.equal(exported.nested.unstructured,'[redacted]');
assert.equal(exported.count,1);
assert.equal(exported.active,true);
assert(!JSON.stringify(exported).includes(short)&&!JSON.stringify(exported).includes(other));
assert(findAnchor(source,'JSON.stringify(payload, debugLog.exportReplacer, 2)')>=0);
assert.deepEqual(JSON.parse(JSON.stringify(log.snapshot())),saved);
console.log('PASS: 36 synthetic credential cases; event storage, worker input, variant list, and export redaction; normal diagnostics and metadata preserved');
// Static scan of literal (not regex) values, in addition to log fixtures.
// Prefix-based checks are not a guarantee that arbitrary opaque secrets are absent.
const {parse}=require('./parse.cjs');
const literals=parse(source).tokens.filter(t=>['string','template'].includes(t.type.label));
const secretShapes=[
 /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/,
 /\b(?:gh[pousr]_|github_pat_|xox[baprs]-|sk-(?:proj-|live-|test-)?|(?:sk|rk)_(?:live|test)_)[A-Za-z0-9_-]{12,}/,
 /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
 /\bAIza[A-Za-z0-9_-]{35}\b/,
 /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/,
 /\b(?:OAuth|Bearer)\s+[A-Za-z0-9._~-]{20,}\b/i,
 /https?:\/\/[^/\s:@]+:[^/\s@]+@[^/\s]+/
];
for(const token of literals)for(const pattern of secretShapes){
  assert(!pattern.test(String(token.value)),'Potential embedded credential at source offset '+token.start);
}
console.log('PASS: no recognizable hard-coded credentials in script strings or template literals');
