'use strict';
const assert=require('node:assert/strict'),http=require('node:http'),path=require('node:path');
const {chromium,firefox}=require('playwright');
const {testMultiVideo}=require('./multi-video.cjs');
const script=path.resolve('twitch-continuity.user.js');
async function run(name,engine,url){
 const options={headless:true};
 if(process.env.CI_BROWSER_EXECUTABLE)options.executablePath=process.env.CI_BROWSER_EXECUTABLE;
 const browser=await engine.launch(options);
 try{
  const context=await browser.newContext({viewport:{width:1280,height:950}});
  await context.route('**/*',route=>route.request().url().startsWith(url+'/')?route.continue():route.abort());
  const page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript({path:script});
  await page.goto(url+'/test');
  const panel=page.locator('aside[aria-label="Twitch Continuity diagnostics"]');
  await panel.waitFor({state:'visible',timeout:15000});
  assert((await panel.textContent()).includes('Twitch Continuity v'));
  assert.equal(await panel.getByText('ALT + SHIFT + B — hide overlay',{exact:true}).count(),1);
  const body=panel.locator('#twitch-continuity-overlay-body');
  const projectUrl='https://github.com/reikatze/twitch-continuity';
  const projectLink=panel.getByRole('link',{name:projectUrl,exact:true});
  await projectLink.waitFor({state:'visible'});
  assert((await panel.boundingBox()).width>=439,'Wider default overlay did not apply');
  const wraps=await panel.locator('#twitch-continuity-overlay-body > details > summary').evaluateAll(nodes=>nodes.some(node=>{
    const range=document.createRange();range.selectNodeContents(node);
    return range.getBoundingClientRect().height>parseFloat(getComputedStyle(node).lineHeight)*1.55;
  }));
  assert.equal(wraps,false,'Compact summary wrapped at standard desktop viewport');
  assert.equal(await projectLink.getAttribute('href'),projectUrl);
  assert.equal(await projectLink.getAttribute('target'),'_blank');
  assert.equal(await projectLink.getAttribute('rel'),'noopener noreferrer');
  assert(await projectLink.evaluate(link=>link===link.parentElement.lastElementChild),'Project link must be the last overlay child');

  await panel.getByTitle('Minimize overlay',{exact:true}).click();
  await body.waitFor({state:'hidden'});
  await projectLink.waitFor({state:'visible'});
  await panel.getByTitle('Restore overlay',{exact:true}).click();
  await body.waitFor({state:'visible'});
  await projectLink.waitFor({state:'visible'});
  // Keyboard-based move and resize; VM suite also covers pointer input.
  const header=panel.locator('pre[aria-label*="drag to move"]');
  const original=await panel.boundingBox();
  await header.focus();await page.keyboard.press('ArrowLeft');
  const moved=await panel.boundingBox();assert.notEqual(moved.x,original.x,'Keyboard movement did not change position');
  const grip=panel.getByRole('button',{name:'Resize overlay from bottom right; use arrow keys'});
  await grip.focus();await page.keyboard.press('ArrowRight');
  const resized=await panel.boundingBox();assert.notEqual(resized.width,moved.width,'Keyboard resizing did not change width');
  await panel.getByRole('button',{name:'Restore default overlay size and position'}).click();
  assert(Math.abs((await panel.boundingBox()).width-original.width)<2,'Default size was not restored');
  await page.keyboard.press('Alt+Shift+b');await panel.waitFor({state:'detached'});
  await page.keyboard.press('Alt+Shift+b');await panel.waitFor({state:'visible'});
  await projectLink.waitFor({state:'visible'});
  assert.equal(await panel.getByText('ALT + SHIFT + B — hide overlay',{exact:true}).count(),0,'First-use hint should not return');
  await panel.getByText('Configurable options',{exact:true}).click();
  const logging=panel.getByLabel('Logging detail:');
  await logging.selectOption('verbose');
  assert.equal(await logging.inputValue(),'verbose');
  await page.reload();await panel.waitFor({state:'visible'});
  if(!(await logging.isVisible()))await panel.getByText('Configurable options',{exact:true}).click();
  assert.equal(await logging.inputValue(),'verbose','Logging mode was not persisted');
  await panel.getByRole('button',{name:'Reset options to defaults'}).click();
  assert.equal(await logging.inputValue(),'adaptive','Defaults not restored');
  const download=page.waitForEvent('download');
  await panel.getByRole('button',{name:'Export',exact:true}).click();
  assert((await download).suggestedFilename().endsWith('.json'),'Expected diagnostic export');
  assert(!(await panel.textContent()).includes('Export requested'));
  assert(!(await panel.textContent()).includes('Export failed'));
  assert.deepEqual(errors,[],'Uncaught browser JavaScript errors on local fixture');
  console.log('PASS: '+name+' initialization, overlay minimize/move/resize/reset/toggle, first-use hint, option persistence and reset');
  await testMultiVideo(context,url,name);
 }finally{await browser.close();}
}
(async()=>{
 const server=http.createServer((req,res)=>{res.writeHead(200,{'Content-Type':'text/html'});res.end('<!doctype html><html><head><title>Continuity CI fixture</title></head><body><main>Local playback fixture</main></body></html>');});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
  const url='http://127.0.0.1:'+server.address().port;
  const selected=process.env.CI_BROWSER||'both';
  assert(['both','chromium','firefox'].includes(selected),'Invalid CI_BROWSER');
  if(selected!=='firefox')await run('Chromium',chromium,url);
  if(selected!=='chromium')await run('Firefox',firefox,url);
 }finally{server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
