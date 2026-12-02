import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as THREE from 'three';
import {createTokens} from '../src/tokens.js';
import {InputSystem} from '../src/core/InputSystem.js';
import {StudySession} from '../demo/study/StudySession.js';
const T=createTokens(JSON.parse(readFileSync(new URL('../tokens.json',import.meta.url))));
function rig(){
 const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(),el=new THREE.EventDispatcher();
 const xr={isPresenting:false,getController:()=>new THREE.Group(),getControllerGrip:()=>new THREE.Group(),getHand:()=>new THREE.Group()};
 const input=new InputSystem({T,scene,camera,renderer:{domElement:el,xr}}),brightness=[];
 const session=new StudySession({T,scene,input,camera,setBrightness:v=>brightness.push(v)});
 const ptr={id:'test-ray',state:{}};
 const ray=(b,down,x=0)=>{scene.updateMatrixWorld(true);input.rayStep(ptr,new THREE.Ray(b.localToWorld(new THREE.Vector3(x,0,.3)),new THREE.Vector3(0,0,-1).transformDirection(b.matrixWorld)),down,0,input.collect().items);session.update(1/60,camera);};
 const click=b=>{ray(b,false);ray(b,true);ray(b,false);};
 return {session,input,scene,camera,brightness,ray,click};
}
for(const first of ['flat','contour'])test(`study ${first}-first: public actions, navigation and clean next round`,()=>{
 const r=rig();try{
 r.session.start(first);const a=r.session.view;
 assert.equal(a.condition,first);assert.equal(a.catalog.levels[0].rows.length,4);assert.equal(a.dock.icons.length,7);assert.equal(a.slider.value,.4);
 r.click(a.toolbar.buttons[0]);assert.equal(a.notice,'Place');
 r.click(a.toolbar.buttons[3]);assert.equal(a.notice,'Place','disabled Delete is inert');
 r.click(a.catalog.levels.at(-1).rows[1]);for(let i=0;i<120;i++)r.session.update(1/60,r.camera);
 assert.equal(a.catalog.levels.at(-1).item.label,'Chairs');
 r.click(a.catalog.levels.at(-1).rows[0]);assert.equal(a.notice,'Lounge chair selected');
 a.slider.setValue(.8);assert.equal(r.brightness.at(-1),.8);
 r.session.next();assert.notEqual(r.session.view,a);assert.equal(a.disposed,true);
 assert.equal(r.session.view.condition,first==='flat'?'contour':'flat');assert.equal(r.session.view.catalog.levels.length,1);
 assert.equal(r.session.view.slider.value,.4);assert.equal(r.session.view.notice,'');assert.equal(r.brightness.at(-1),.4);
 r.session.next();assert.equal(r.session.view,null);assert.equal(r.session.phase,'complete');
 }finally{r.session.dispose();}
});
test('reset retires pending owner and all scene state; old release cannot publish into replacement',()=>{
 const r=rig();try{r.session.start('flat');const old=r.session.view;r.click(old.toolbar.buttons[1]);
 r.ray(old.toolbar.buttons[0],true);old.catalog.position.x=3;old.dock.size=1.4;old.slider.setValue(.9);
 r.input.mouse.pressed=true;r.session.reset();const fresh=r.session.view;
 assert.equal(r.input.mouse.resetBlocked,true);assert.equal(old.disposed,true);assert.equal(fresh.notice,'');
 assert.equal(fresh.catalog.position.x,-.02);assert.equal(fresh.dock.size,1);assert.equal(fresh.slider.value,.4);
 old.toolbar.buttons[0].dispatchEvent({type:'select'});assert.equal(fresh.notice,'');
 r.click(fresh.toolbar.buttons[0]);assert.equal(fresh.notice,'Place');
 }finally{r.session.dispose();}
});

test('viewer placement reuses original local poses, never compounds a recenter transform',()=>{
 const r=rig();try{r.session.start('flat');const v=r.session.view,head=new THREE.Object3D();head.position.set(2,1.8,1);head.rotation.y=.6;head.updateMatrixWorld(true);
 v.placeForViewer(head);const first=v.initialPoses.map(p=>[p.object.position.toArray(),p.object.quaternion.toArray()]);
 v.placeForViewer(head);assert.deepEqual(v.initialPoses.map(p=>[p.object.position.toArray(),p.object.quaternion.toArray()]),first);
 }finally{r.session.dispose();}
});
test('flat Dock exposes all seven public actions and end grip changes icon/plate size together',()=>{
 const r=rig();try{r.session.start('flat');const dock=r.session.view.dock;r.session.update(0,r.camera);
 for(const b of dock.icons){r.click(dock.appsButton);r.click(b);assert.equal(r.session.view.notice,`Opened ${b.app.label}`);}
 const end=dock.ends[1];r.ray(end,false);r.ray(end,true);assert.ok(dock.held,'visible end acquired');
 r.ray(end,true,.04);assert.ok(dock.size>1&&dock.size<=1.5);assert.equal(dock.menu.scale.x,dock.size);
 r.session.update(1/60,r.camera);assert.equal(dock.held,null,'missing owner sample cancels');
 }finally{r.session.dispose();}
});


test('Flat Apps is a spatial drawer: hidden targets excluded, current-view pose frozen, selection and close restore scene',()=>{
 const r=rig();try{r.session.start('flat');const v=r.session.view,d=v.dock;r.session.update(0,r.camera);
 assert.equal(d.opened,false);assert.ok(d.icons.every(b=>!r.input.collect().items.includes(b)));
 r.camera.position.set(1,1.6,2);r.camera.rotation.y=.4;r.camera.updateMatrixWorld(true);
 r.click(d.appsButton);assert.equal(d.opened,true);assert.equal(d.menu.parent,v);assert.equal(v.catalog.visible,false);assert.equal(v.toolbar.visible,false);
 assert.ok(d.icons.every(b=>r.input.collect().items.includes(b)));assert.ok(!r.input.collect().items.includes(v.catalog.levels[0].rows[0]));
 const pose=d.menu.getWorldPosition(new THREE.Vector3()).toArray();r.camera.rotation.y=1;r.camera.updateMatrixWorld(true);r.session.update(1/60,r.camera);assert.deepEqual(d.menu.getWorldPosition(new THREE.Vector3()).toArray(),pose,'world fixed after opening');
 r.click(d.icons[3]);assert.equal(v.notice,'Opened Photos');assert.equal(d.opened,false);assert.equal(v.catalog.visible,true);assert.ok(d.icons.every(b=>!r.input.collect().items.includes(b)));
 r.click(d.appsButton);r.click(d.closeButton);assert.equal(d.opened,false);assert.equal(v.notice,'Opened Photos');
 r.click(d.appsButton);r.session.reset();assert.equal(r.session.view.dock.opened,false);assert.equal(d.menu.parent,null);
 }finally{r.session.dispose();}
});
test('Flat Catalog idle equals panel color at every depth; grips have no visible pad even when held',()=>{
 const r=rig();try{r.session.start('flat');let l=r.session.view.catalog.levels[0];
 for(let depth=0;depth<2;depth++){
  r.session.update(1/60,r.camera);assert.ok(l.rows.every(b=>b.plane.material.color.equals(l.background.material.color)));
  const row=l.rows[0];r.ray(row,false);assert.ok(!row.plane.material.color.equals(l.background.material.color));r.session.update(1/60,r.camera);assert.ok(row.plane.material.color.equals(l.background.material.color));
  for(const grip of [l.surface,...l.corners,r.session.view.dock.handle,...r.session.view.dock.ends]){assert.equal(grip.pad.material.visible,false);const color=grip.mark.material.color.getHex();grip.grab={id:'held'};grip.update();assert.equal(grip.mark.material.color.getHex(),color);}
  if(depth===0){r.click(row);l=r.session.view.catalog.levels[0];}
 }
 }finally{r.session.dispose();}
});
