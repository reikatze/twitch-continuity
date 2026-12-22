'use strict';
// Historical results only: SHA-256 of ordered synthetic fixture output.
// No old source, live data, or recordings are required.
const assert=require('node:assert/strict'),crypto=require('node:crypto');
module.exports=name=>{
 const expected=require('./golden-'+name+'.json');
 const hash=crypto.createHash('sha256');let count=0;
 return {
   check(actual){hash.update(JSON.stringify(actual)+'\n');count++;},
   finish(){assert.equal(count,expected.count,'Fixture output count changed: '+name);assert.equal(hash.digest('hex'),expected.sha256,'Historical fixture output changed: '+name);}
 };
};
