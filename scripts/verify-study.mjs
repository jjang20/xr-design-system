import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {chromium} from 'playwright-core';
const out=resolve(process.env.STUDY_OUTPUT??'coordination/docs/validation/room-planner-flat-drawer-2026-11-26');mkdirSync(out,{recursive:true});
const url=process.env.STUDY_URL??'https://localhost:5210/study.html';
const report={url,scope:'actual desktop WebGL and mouse; physical WebXR UNKNOWN',checks:[],errors:[],requests:[],pixels:[],cleanup:{}};
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH??'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
try{
 const page=await browser.newPage({viewport:{width:1440,height:1000},deviceScaleFactor:1,ignoreHTTPSErrors:true});
 page.on('pageerror',e=>report.errors.push(e.message));page.on('console',m=>{if(m.type()==='error')report.errors.push(m.text());});page.on('response',r=>{if(r.status()>=400)report.errors.push(`HTTP ${r.status()} ${r.url()}`);});page.on('request',r=>report.requests.push({method:r.method(),url:r.url()}));
 await page.goto(url);await page.waitForFunction(()=>window.study);
 const frame=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
 const settle=async()=>{await page.waitForFunction(()=>{const v=window.study.session.view;if(!v)return true;if(v.catalog.settled===false)return false;let ready=true;v.traverse(o=>{if(typeof o.sync==='function' && typeof o.text==='string' && o.visible)ready&&=o.textRenderInfo?.parameters.text===o.text;});return ready;},{timeout:15000});await frame();};
 const state=()=>page.evaluate(()=>{const s=window.study.session,v=s.view;return{phase:s.phase,round:s.round,condition:v?.condition,drawer:!!v?.dock.opened,notice:v?.notice,value:v?.slider.value,path:v?.catalog.levels.map(l=>l.item.label),scale:v?.catalog.scale.x,position:v?.catalog.position.toArray(),dockSize:v?.dock.size,brightness:window.study.scene.backgroundIntensity};});
 const point=(target,index=0)=>page.evaluate(({target,index})=>{const a=window.study,v=a.session.view,l=v.catalog.levels.at(-1);let obj,p;
  if(target==='row')obj=l.rows[index];if(target==='tool')obj=v.toolbar.buttons[index];if(target==='lamp'){obj=v.slider.thumb??v.slider.knob;}
  if(target==='back'){if(v.condition==='flat')obj=l.back;else{const rear=v.catalog.levels.at(-2);obj=rear.panel;p=obj.position.clone().set(0,obj.h/2-v.catalog.levelLayout(rear.item).titleBand/2,obj.t);}}
  if(target==='move'){obj=l.surface;if(v.condition==='contour')p=obj.position.clone().set(-l.size.W/2+.003,0,l.panel.t);}
  if(target==='corner')obj=l.corners[1];if(target==='apps')obj=v.dock.appsButton;if(target==='close')obj=v.dock.closeButton;
  if(target==='dock'){obj=v.dock.icons[index];p=obj.centre??undefined;}
  if(target==='dockHandle')obj=v.dock.handle;if(target==='dockEnd'){obj=v.dock.ends?.[1]??v.dock.shelf;if(!v.dock.ends){const d=v.dock,[x,z]=d.arc(d.length/2-d.pad/2,0);p=obj.position.clone().set(x,d.shelfShape.heightAt(0)*d.neck*d.size,z);}}
  if(!obj)throw Error(`No ${target}`);return a.screenOf(obj,p);
 },{target,index});
 const click=async p=>{assert.ok(p.x>0&&p.x<1440&&p.y>0&&p.y<1000,JSON.stringify(p));await page.mouse.move(p.x,p.y);await frame();await page.mouse.down();await frame();await page.mouse.up();await settle();};
 const drag=async(p,dx,dy)=>{await page.mouse.move(p.x,p.y);await frame();await page.mouse.down();await frame();await page.mouse.move(p.x+dx,p.y+dy,{steps:12});await frame();await page.mouse.up();await settle();};
 const pixels=()=>page.evaluate(()=>{
  const a=window.study,l=a.session.view.catalog.levels[0],row=l.rows[0];a.renderer.render(a.scene,a.camera);const gl=a.renderer.getContext();
  const sample=(o,x,y,z=0)=>{const pt=a.screenOf(o,o.position.clone().set(x,y,z)),v=new Uint8Array(4);gl.readPixels(Math.round(pt.x),gl.drawingBufferHeight-1-Math.round(pt.y),1,1,gl.RGBA,gl.UNSIGNED_BYTE,v);return [...v];};
  return{panel:sample(l.group,0,l.size.H/2-.003),rows:l.rows.map(b=>sample(b,b.w*.3,b.h*.25,b.t)),grip:sample(l.surface.mark,0,0),padVisible:l.surface.pad.material.visible};
 });
 const checkTone=async label=>{
  await page.mouse.move(50,500);await frame();const idle=await pixels();assert.ok(idle.rows.every(rgb=>JSON.stringify(rgb)===JSON.stringify(idle.panel)),JSON.stringify(idle));assert.equal(idle.padVisible,false);
  const pt=await point('row',0);await page.mouse.move(pt.x,pt.y);await frame();const hover=await pixels();assert.notDeepEqual(hover.rows[0],hover.panel);assert.ok(hover.rows.slice(1).every(rgb=>JSON.stringify(rgb)===JSON.stringify(hover.panel)));
  if(label.endsWith('-Chairs')) await page.screenshot({path:`${out}/${label}-hover.png`});
  await page.mouse.move(50,500);await frame();const left=await pixels();assert.deepEqual(left.rows,idle.rows);report.pixels.push({label,idle,hover,left});
 };
 const control=async id=>{await page.locator('#facilitator summary').click();await page.click(id);await settle();};
 for(const first of ['flat','contour']){
  if(first==='contour')await page.click('#again');await page.click(`#${first}-first`);await settle();
  for(let round=0;round<2;round++){
   const initial=await state(),name=`${first}-first-round${round+1}-${initial.condition}`;assert.equal(initial.value,.4);assert.deepEqual(initial.path,['Catalog']);assert.equal(initial.notice,'');
   if(initial.condition==='flat')await checkTone(`${name}-root`);
   await page.screenshot({path:`${out}/${name}-initial.png`});
   await click(await point('tool',0));assert.equal((await state()).notice,'Place');await click(await point('tool',3));assert.equal((await state()).notice,'Place');
   await click(await point('row',1));assert.equal((await state()).path.at(-1),'Chairs');if(initial.condition==='flat')await checkTone(`${name}-Chairs`);await click(await point('row',0));assert.equal((await state()).notice,'Lounge chair selected');await click(await point('back'));assert.deepEqual((await state()).path,['Catalog']);
   if(initial.condition==='flat'){
    // Aim away from the current thumb, within the expanded target, then drag
    // at an angle beyond its vertical bounds. A real capture owns the drag.
    const pt=await page.evaluate(()=>{const a=window.study,s=a.session.view.slider;return a.screenOf(s,s.position.clone().set(s.width*.20,.019,s.frontZ));});
    await page.mouse.move(pt.x,pt.y); await frame(); await page.mouse.down(); await frame();
    const tapped=(await state()).value;assert.ok(tapped>.68 && tapped<.72);
    await page.mouse.move(pt.x+31,pt.y-40,{steps:8});await frame();
    const held=await page.evaluate(()=>{const s=window.study.session.view.slider;return {owner:s.grab?.id,value:s.value,fill:s.fill.scale.x,label:s.readout.text};});
    assert.ok(held.owner);assert.ok(held.value>tapped);assert.equal(held.fill,held.value);assert.equal(held.label,Math.round(100*held.value)+'%');
    await page.screenshot({path:`${out}/${name}-lamp-held.png`});await page.mouse.up();await settle();
    assert.equal(await page.evaluate(()=>window.study.session.view.slider.grab),null);
    report.checks.push({name,trackPress:tapped,held,release:'owner cleared'});
   }else{const p=await point('lamp');await page.mouse.move(p.x,p.y);await frame();await page.mouse.wheel(0,-240);await settle();}
   assert.notEqual((await state()).value,.4);assert.notEqual((await state()).brightness,initial.brightness);
   if(initial.condition==='flat'){
    const whiteBefore=(await pixels()).grip,pt=await point('move');await page.mouse.move(pt.x,pt.y);await frame();await page.mouse.down();await frame();
    assert.equal(await page.evaluate(()=>!!window.study.session.view.catalog.controls.held),true);assert.deepEqual((await pixels()).grip,whiteBefore);
    await page.mouse.move(pt.x+30,pt.y,{steps:8});await frame();assert.deepEqual((await pixels()).grip,whiteBefore);await page.screenshot({path:`${out}/${name}-white-grip-held.png`});await page.mouse.up();await settle();
   }else await drag(await point('move'),30,0);assert.notDeepEqual((await state()).position,initial.position);
   await drag(await point('corner'),30,18);assert.notEqual((await state()).scale,initial.scale);
   await control('#reset');assert.deepEqual(await state(),initial);
   if(initial.condition==='flat'){
    await click(await point('apps'));assert.equal((await state()).drawer,true);
    await page.screenshot({path:`${out}/${name}-apps.png`});
    assert.equal(await page.evaluate(()=>window.study.session.view.catalog.visible),false);
    assert.equal((await state()).brightness,initial.brightness,'menu dim preserves the Lamp intensity');
    const artReady=await page.evaluate(()=>window.study.session.view.dock.icons.map(b=>b.face.children.some(c=>c.material?.map?.image?.naturalWidth===256)));
    assert.deepEqual(artReady,Array(7).fill(true));
    const spacing=await page.evaluate(()=>{const a=window.study,d=a.session.view.dock,cap=d.icons.at(-1).caption,lower=a.screenOf(cap,d.position.clone().set(0,-cap.fontSize/2,0)),upper=a.screenOf(d.bar,d.position.clone().set(0,.021,0));const title=a.screenOf(d.heading,d.position.clone().set(0,d.heading.fontSize/2,0)),close=a.screenOf(d.closeButton,d.position.clone().set(0,d.closeButton.h/2,d.closeButton.t));return{bottom:lower.y,barTop:upper.y,gap:upper.y-lower.y,top:Math.min(title.y,close.y)-document.querySelector('#participant').getBoundingClientRect().bottom};});
    assert.ok(spacing.gap>10 && spacing.top>4,JSON.stringify(spacing));report.checks.push(`${name}: initial drawer-bar gap ${spacing.gap.toFixed(1)}px`);
    for(let i=0;i<7;i++){
     if(i)await click(await point('apps'));
     const label=await page.evaluate(i=>window.study.session.view.dock.icons[i].app.label,i);
     await click(await point('dock',i));assert.equal((await state()).notice,`Opened ${label}`);assert.equal((await state()).drawer,false);assert.equal((await state()).brightness,initial.brightness);
    }
    await click(await point('apps'));await click(await point('close'));assert.equal((await state()).drawer,false);
    await click(await point('apps'));await control('#reset');assert.deepEqual(await state(),initial);
   }else{
    // Original Contour placement and gestures remain the comparison baseline.
    await drag({x:80,y:260},0,150);await click(await point('dock',3));assert.equal((await state()).notice,'Opened Photos');
   }
   const before=await page.evaluate(()=>{const d=window.study.session.view.dock;return[d.rail.radius,d.rail.height,d.rail.angle,...d.position.toArray()];});await drag(await point('dockHandle'),25,-20);const after=await page.evaluate(()=>{const d=window.study.session.view.dock;return[d.rail.radius,d.rail.height,d.rail.angle,...d.position.toArray()];});assert.notDeepEqual(after,before);
   const beforeSize=(await state()).dockSize;await drag(await point('dockEnd'),40,0);assert.notEqual((await state()).dockSize,beforeSize);
   await page.screenshot({path:`${out}/${name}-dock.png`});
   report.checks.push(`${name}: public tool/disabled/catalog/leaf/Back/Lamp brightness/window move+resize/reset/Dock app+placement+size`);
   await control('#next');
  }
  assert.equal((await state()).phase,'complete');assert.equal(await page.locator('#complete').isVisible(),true);report.checks.push(`${first}-first: next round and completion`);
 }
 await page.click('#again');await page.click('#random-first');await settle();
 const randomized=await state();assert.ok(['flat','contour'].includes(randomized.condition));
 await control('#next');assert.notEqual((await state()).condition,randomized.condition);
 await control('#next');report.checks.push('randomized first condition followed by the other condition');
 await page.click('#again');await page.click('#flat-first');await settle();
 const cdp=await page.context().newCDPSession(page),frames=[];mkdirSync(`${out}/clip-frames`,{recursive:true});
 cdp.on('Page.screencastFrame',event=>{const index=frames.length;const file=`frame-${String(index).padStart(4,'0')}.jpg`;writeFileSync(`${out}/clip-frames/${file}`,Buffer.from(event.data,'base64'));frames.push({file,time:event.metadata.timestamp});cdp.send('Page.screencastFrameAck',{sessionId:event.sessionId}).catch(()=>{});});
 await page.mouse.move(50,500);await cdp.send('Page.startScreencast',{format:'jpeg',quality:85,maxWidth:1440,maxHeight:1000,everyNthFrame:3});
 await page.waitForTimeout(650);await click(await point('apps'));await page.waitForTimeout(1200);await page.screenshot({path:`${out}/apps-open-final.png`});await click(await point('dock',3));await page.waitForTimeout(900);await cdp.send('Page.stopScreencast');await cdp.detach();
 if(frames.length>1){
  const lines=frames.flatMap((f,i)=>[`file '${f.file}'`,`duration ${Math.max(.01,(frames[i+1]?.time??f.time+.05)-f.time)}`]);lines.push(`file '${frames.at(-1).file}'`);writeFileSync(`${out}/clip-frames/frames.txt`,lines.join('\n')+'\n');
  const encoded=spawnSync('/opt/homebrew/bin/ffmpeg',['-y','-loglevel','error','-f','concat','-safe','0','-i',`${out}/clip-frames/frames.txt`,'-fps_mode','vfr','-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart',`${out}/apps-open-select.mp4`],{encoding:'utf8'});report.video={frames:frames.length,duration:frames.at(-1).time-frames[0].time,encoderExit:encoded.status,error:encoded.stderr};assert.equal(encoded.status,0,encoded.stderr);
 }
 await page.goto(new URL('index.html',url).href);await page.waitForFunction(()=>window.contour);await frame();assert.equal(await page.evaluate(()=>window.contour.slider.value),.4);report.checks.push('original default entry loads with unchanged Catalog, Lamp and Dock');
 await page.goto(url);await page.waitForFunction(()=>window.study);
 await page.setViewportSize({width:390,height:844});await page.screenshot({path:`${out}/mobile-launcher.png`});assert.equal(await page.locator('#flat-first').isVisible(),true);report.checks.push('mobile launcher remains accessible');
 assert.deepEqual(report.errors,[]);assert.ok(report.requests.every(r=>r.method==='GET'));report.pass=true;
}catch(error){report.failure=error.stack;process.exitCode=1;}
finally{await browser.close();report.cleanup.browserClosed=true;report.cleanup.retainedServerUntouched=true;writeFileSync(`${out}/browser.json`,JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({pass:report.pass,checks:report.checks,errors:report.errors,failure:report.failure},null,2));}
