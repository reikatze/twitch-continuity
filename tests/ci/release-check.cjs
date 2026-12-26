'use strict';
// Verify what a tag packages, without uploading or publishing a release.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process'),zlib=require('node:zlib'),crypto=require('node:crypto');
const {validate}=require('./checks.cjs');
const {versionOf}=require('../../tools/check-publication.cjs');
const name='twitch-continuity.user.js',bytes=fs.readFileSync(name);
const verified=process.env.TC_VERIFIED_SHA256;
if(verified){
 assert(/^[a-f0-9]{64}$/.test(verified),'Malformed verified digest');
 assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),verified,'Release differs from verified candidate');
}
const version=verified?versionOf(bytes):validate(bytes.toString('utf8'));
if(process.env.GITHUB_REF_TYPE==='tag')assert.equal(process.env.GITHUB_REF_NAME,'v'+version,'Tag/version mismatch');
const committed=execFileSync('git',['show','HEAD:'+name],{maxBuffer:4*1024*1024});
assert(bytes.equals(committed),'Working tree differs from tagged/checked-out file');
const zip=execFileSync('git',['archive','--format=zip','HEAD',name],{maxBuffer:4*1024*1024});
const eocd=zip.lastIndexOf(Buffer.from([0x50,0x4b,0x05,0x06]));
assert(eocd>=0,'Invalid ZIP end record');
assert.equal(zip.readUInt16LE(eocd+10),1,'Archive must include exactly one file');
const central=zip.readUInt32LE(eocd+16);
assert.equal(zip.readUInt32LE(central),0x02014b50,'Invalid ZIP central directory');
const method=zip.readUInt16LE(central+10),crc=zip.readUInt32LE(central+16),compressed=zip.readUInt32LE(central+20),uncompressed=zip.readUInt32LE(central+24),n=zip.readUInt16LE(central+28);
assert.equal(zip.subarray(central+46,central+46+n).toString(),name);
const local=zip.readUInt32LE(central+42);
assert.equal(zip.readUInt32LE(local),0x04034b50);
const offset=local+30+zip.readUInt16LE(local+26)+zip.readUInt16LE(local+28);
const data=zip.subarray(offset,offset+compressed);
assert([0,8].includes(method),'Unsupported ZIP compression');
const extracted=method===8?zlib.inflateRawSync(data):data;
assert.equal(extracted.length,uncompressed);assert.equal(zlib.crc32(extracted),crc);assert(extracted.equals(bytes),'ZIP contained different userscript bytes');
const out=path.join(process.env.RUNNER_TEMP||os.tmpdir(),'Twitch-Continuity-v'+version+'.zip');
fs.writeFileSync(out,zip);
console.log('PASS: v'+version+' Git archive contains exactly the committed userscript; CRC and bytes verified.');
console.log('SHA-256: '+crypto.createHash('sha256').update(extracted).digest('hex'));
console.log('Temporary validation ZIP: '+out+' (not published)');
