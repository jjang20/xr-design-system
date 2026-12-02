import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as THREE from 'three';
import {createTokens} from '../src/tokens.js';
import {InputSystem} from '../src/core/InputSystem.js';
import {DEFAULTS} from '../src/core/defaults.js';
import {DockContentComparison,DOCK_APPS} from '../demo/comparison/DockContentComparison.js';
const T=createTokens(JSON.parse(readFileSync(new URL('../tokens.json',import.meta.url))));
const vec=(x=0,y=0,z=0)=>new THREE.Vector3(x,y,z),dt=1/60;

// R8 · Q124 on the isolated R06 fixture: public ray acquisition of the real
// grips (same InputSystem.rayStep the fixture's tests use), two pointers.
function rig(){
  const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(),el=new THREE.EventDispatcher();el.setPointerCapture=()=>{};el.getBoundingClientRect=()=>({left:0,top:0,width:1000,height:1000});
  const xr={isPresenting:false,getController:()=>new THREE.Group(),getControllerGrip:()=>new THREE.Group(),getHand:()=>new THREE.Group()};
  const input=new InputSystem({T,scene,camera,renderer:{domElement:el,xr}}),view=new DockContentComparison(T,input);scene.add(view);
  const pointers=[{id:'ray-a',state:{}},{id:'ray-b',state:{}}];
  const tick=(n=1)=>{for(let i=0;i<n;i++){scene.updateMatrixWorld(true);view.update(dt);scene.updateMatrixWorld(true);}};
  const items=()=>input.collect().items;
  // A ray from a fixed origin in front of `object` toward a world point.
  // The Contour plate's front is its local +Y; other grips face local +Z.
  const at=(object,local,axis=object===view.sides.contour.dock.shelf?vec(0,1,0):vec(0,0,1))=>{scene.updateMatrixWorld(true);const world=object.localToWorld(local.clone()),n=axis.clone().transformDirection(object.matrixWorld);return {world,origin:world.clone().addScaledVector(n,.5)};};
  const step=(ptr,origin,world,down)=>{scene.updateMatrixWorld(true);input.rayStep(ptr,new THREE.Ray(origin,world.clone().sub(origin).normalize()),down,0,items());};
  const drag=(object,local,delta,{frames=6,ptr=pointers[0],release=true}={})=>{
    const {world,origin}=at(object,local);
    step(ptr,origin,world,false);tick();step(ptr,origin,world,true);tick();
    for(let f=1;f<=frames;f++){step(ptr,origin,world.clone().addScaledVector(delta,f/frames),true);tick();}
    if(release){step(ptr,origin,world.clone().add(delta),false);tick();}
    return {origin,end:world.clone().add(delta)};
  };
  const click=(t,ptr=pointers[0])=>{const {world,origin}=at(t,vec(0,t.rb??0,t.frontZ??t.t??0));step(ptr,origin,world,false);tick();step(ptr,origin,world,true);tick();step(ptr,origin,world,false);tick();};
  const plateEnd=d=>{const [x,z]=d.arc(d.length/2-d.pad/2,0);return vec(x,d.shelfShape.heightAt(0)*d.neck*d.size,z);};
  tick();return{scene,input,view,pointers,tick,drag,click,step,at,plateEnd,items};
}
const world=o=>o.getWorldPosition(vec());
const paneMatrices=v=>Object.values(v.sides).map(s=>s.pane.matrixWorld.clone());
const sameMatrices=(a,b)=>a.every((m,i)=>m.equals(b[i]));

test('Flat: end grips resize the row about its centre, the lower grip moves it within the rail; panes stay; every target opens its own app',()=>{
  const r=rig(),f=r.view.sides.flat;
  try{
    r.click(f.targets[0]);assert.equal(r.view.snapshot().flat.id,'planner');
    const panes=paneMatrices(r.view),centre=world(f.row),width0=world(f.targets[6]).distanceTo(world(f.targets[0]));
    r.drag(f.ends[1],vec(),vec(.06,0,0));
    assert.ok(f.size>1.05,`resized (${f.size})`);const size=f.size;r.tick(30);assert.equal(f.size,size,'release keeps the size');
    assert.ok(world(f.row).distanceTo(centre)<1e-9,'about its centre');
    assert.ok(Math.abs(world(f.targets[6]).distanceTo(world(f.targets[0]))-width0*size)<1e-6);
    r.drag(f.handle,vec(),vec(.08,.05,0));
    assert.ok(world(f.row).distanceTo(centre)>.03,'moved');
    const {radius,height,angle}=f.rail,D=DEFAULTS.dockRail;
    assert.ok(height>=D.heightRange[0]&&height<=D.heightRange[1]&&Math.abs(angle)<=D.angleLimit&&radius>=D.radiusRange[0]&&radius<=D.radiusRange[1],'within the shared rail limits');
    assert.ok(sameMatrices(panes,paneMatrices(r.view)),'open panes keep their world transform');
    for(const [i,app] of DOCK_APPS.entries()){r.click(f.targets[i]);assert.equal(r.view.snapshot().flat.id,app.id,`target ${i} after move/resize`);}
  }finally{r.view.dispose();}
});

test('Contour: the plate end resizes and the sphere moves the Dock; captions follow their icons; panes stay; icons open their own apps',()=>{
  const r=rig(),c=r.view.sides.contour,d=c.dock;
  try{
    r.click(c.targets[2]);assert.equal(r.view.snapshot().contour.id,'scan');
    const panes=paneMatrices(r.view),start=world(d);
    r.drag(d.shelf,r.plateEnd(d),vec(.05,0,0));r.tick(90);
    assert.ok(d.size>1.02,`plate resized (${d.size})`);
    r.drag(d.handle,vec(),vec(-.06,.04,0));r.tick(2);
    assert.ok(world(d).distanceTo(start)>.02,'sphere moved the Dock');
    assert.ok(sameMatrices(panes,paneMatrices(r.view)),'open panes keep their world transform');
    c.captions.forEach((caption,i)=>{const dx=world(caption).x-world(d.icons[i]).x;assert.ok(Math.abs(dx)<1e-6,`caption ${i} follows its icon (${dx})`);});
    for(const [i,app] of DOCK_APPS.entries()){r.click(c.targets[i]);assert.equal(r.view.snapshot().contour.id,app.id,`icon ${i} after move/resize`);}
  }finally{r.view.dispose();}
});

test('one owner per grip: a second pointer cannot take it; a lost pointer ends the hold without throwing the size',()=>{
  const r=rig(),f=r.view.sides.flat,d=r.view.sides.contour.dock,[a,b]=r.pointers;
  try{
    // Flat: A holds the right end; B presses the same end and moves away.
    const {origin,end}=r.drag(f.ends[1],vec(),vec(.04,0,0),{release:false});
    const size=f.size,{world:bw,origin:bo}=r.at(f.ends[1],vec());
    const both=(bDown,bTo=bw)=>{r.step(a,origin,end,true);r.step(b,bo,bTo,bDown);r.tick();}; // A keeps holding every frame
    both(false);both(true);both(true,bw.clone().add(vec(-.1,0,0)));
    assert.equal(f.held.id,'ray-a');assert.ok(Math.abs(f.size-size)<1e-6,'B moved nothing');
    both(false);
    // A is lost (no further probe): the hold ends where it was.
    r.tick(3);assert.equal(f.held,null);assert.ok(Math.abs(f.size-size)<1e-6);
    // Contour plate: a fast stretch whose pointer is lost keeps its last size (Q157), no velocity projection.
    const p0=r.plateEnd(d);const {world:pw,origin:po}=r.at(d.shelf,p0);
    r.step(a,po,pw,false);r.tick();r.step(a,po,pw,true);r.tick();
    for(let i=1;i<=3;i++){r.step(a,po,pw.clone().add(vec(.03*i,0,0)),true);r.tick();}
    const held=d.sizing.x;r.tick(60);
    assert.ok(Math.abs(d.sizing.x-Math.min(Math.max(held,d.sizeRange[0]),d.sizeRange[1]))<1e-3,`no throw on loss (${held} -> ${d.sizing.x})`);
  }finally{r.view.dispose();}
});

test('full Reset restores sizes, size velocity, placement, panes and grip ownership on both sides',()=>{
  const fresh=rig(),r=rig(),f=r.view.sides.flat,d=r.view.sides.contour.dock;
  try{
    const initial={flatRow:world(fresh.view.sides.flat.row),flatSize:fresh.view.sides.flat.size,dock:world(fresh.view.sides.contour.dock),dockSize:fresh.view.sides.contour.dock.size};
    r.click(f.targets[1]);r.click(r.view.sides.contour.targets[3]);
    r.drag(f.ends[0],vec(),vec(-.05,0,0));r.drag(f.handle,vec(),vec(.05,.03,0));
    r.drag(d.shelf,r.plateEnd(d),vec(.05,0,0),{frames:3});r.drag(d.handle,vec(),vec(.05,-.03,0));
    r.drag(f.ends[1],vec(),vec(.03,0,0),{release:false});
    assert.ok(f.held);
    r.click(r.view.resetControl,r.pointers[1]);r.tick(2);
    assert.deepEqual(r.view.snapshot(),{flat:null,contour:null});
    assert.equal(f.held,null);assert.equal(f.size,initial.flatSize);assert.ok(world(f.row).distanceTo(initial.flatRow)<1e-9);
    assert.equal(d.size,initial.dockSize);assert.equal(d.sizing.v,0);assert.ok(world(d).distanceTo(initial.dock)<1e-9);
    assert.equal(d.grip.held,null);assert.equal(d.rail.held,null);
  }finally{fresh.view.dispose();r.view.dispose();}
});

// ---- PB R8 returns ----------------------------------------------------------
test('PB R8 return 1: with the fixture placed at a translation and ±90° yaw, the lower grips move with the user (right is right) on both sides; panes and limits hold',()=>{
  for(const yaw of [0,Math.PI/2,-Math.PI/2]){
    const r=rig(),v=r.view;
    try{
      v.position.set(.38,1.48,-1.11);v.rotation.y=yaw;r.tick(2);
      const right=new THREE.Vector3(1,0,0).applyAxisAngle(new THREE.Vector3(0,1,0),yaw); // user's right in world
      const panes=paneMatrices(v);
      for(const [side,grip] of [['flat',v.sides.flat.handle],['contour',v.sides.contour.dock.handle]]){
        const object=side==='flat'?v.sides.flat.row:v.sides.contour.dock,before=world(object);
        r.drag(grip,vec(),right.clone().multiplyScalar(.06));
        const moved=world(object).sub(before).dot(right);
        assert.ok(moved>.03,`${side} yaw ${yaw.toFixed(2)}: moved right (${moved})`);
      }
      assert.ok(sameMatrices(panes,paneMatrices(v)),'panes keep their world transform');
      const D=DEFAULTS.dockRail;for(const rail of [v.sides.flat.rail,v.sides.contour.dock.rail])assert.ok(Math.abs(rail.angle)<=D.angleLimit&&rail.height>=D.heightRange[0]&&rail.height<=D.heightRange[1]);
      r.click(v.resetControl);r.tick(2);
      const fresh=rig();fresh.view.position.copy(v.position);fresh.view.rotation.y=yaw;fresh.tick(2);
      assert.ok(world(v.sides.flat.row).distanceTo(world(fresh.view.sides.flat.row))<1e-9&&world(v.sides.contour.dock).distanceTo(world(fresh.view.sides.contour.dock))<1e-9,'Reset returns to the placed initial pose');
      fresh.view.dispose();
    }finally{v.dispose();}
  }
});

test('PB R8 return 2: an owner ray lost for one frame ends every grip hold at once and needs a fresh press; cancelInput ends them now; a normal up keeps its velocity handoff while aim changes after it do not',()=>{
  const r=rig(),v=r.view,f=v.sides.flat,d=v.sides.contour.dock,src=r.input.xr[0];
  try{
    r.input.renderer.xr.isPresenting=true;src.ray.dispatchEvent({type:'connected',data:{targetRayMode:'tracked-pointer',handedness:'right'}});src.ray.visible=true;src.grip.visible=false;
    const aim=(object,local,axis)=>{const {world:w,origin}=r.at(object,local,axis);src.ray.position.copy(origin);src.ray.quaternion.setFromUnitVectors(vec(0,0,-1),w.clone().sub(origin).normalize());r.scene.updateMatrixWorld(true);r.input.update();r.tick();return {w,origin};};
    const aimAt=(origin,w)=>{src.ray.position.copy(origin);src.ray.quaternion.setFromUnitVectors(vec(0,0,-1),w.clone().sub(origin).normalize());r.scene.updateMatrixWorld(true);r.input.update();r.tick();};
    for(const [name,object,local] of [['flat size',f.ends[1],vec()],['flat move',f.handle,vec()],['contour size',d.shelf,r.plateEnd(d)],['contour move',d.handle,vec()]]){
      const {w,origin}=aim(object,local);
      src.ray.dispatchEvent({type:'selectstart'});r.input.update();r.tick();
      for(let i=1;i<=3;i++)aimAt(origin,w.clone().add(vec(.01*i,0,0)));
      const held=()=>f.held||f.rail.held||d.grip.held||d.rail.held;
      assert.ok(held(),`${name}: acquired`);
      const size={f:f.size,d:d.sizing.x},place={f:world(f.row),d:world(d)};
      src.ray.visible=false;r.input.update();r.tick();
      assert.ok(!held(),`${name}: released at once on loss`);
      src.ray.visible=true;for(let i=4;i<=8;i++)aimAt(origin,w.clone().add(vec(.01*i,0,0)));r.tick(60);
      assert.ok(!held(),`${name}: no resume without a fresh press`);
      assert.ok(Math.abs(f.size-size.f)<1e-9&&Math.abs(d.sizing.x-size.d)<1e-3,`${name}: size kept`);
      assert.ok(world(f.row).distanceTo(place.f)<1e-9&&world(d).distanceTo(place.d)<1e-9,`${name}: placement kept`);
      src.ray.dispatchEvent({type:'selectend'});r.input.update();r.tick(5);
      v.reset();r.tick(2);
    }
    // cancelInput ends a hold immediately, before any later update.
    const {w}=aim(f.ends[1],vec());src.ray.dispatchEvent({type:'selectstart'});r.input.update();r.tick();assert.ok(f.held);
    v.cancelInput();assert.equal(f.held,null);assert.equal(d.grip.held,null);
    src.ray.dispatchEvent({type:'selectend'});r.input.update();r.tick(3);v.reset();r.tick(2);
    // Contour plate: a normal up keeps the release velocity handoff; a later aim change does not alter it.
    const finalSize=after=>{v.reset();r.tick(2);const p0=r.plateEnd(d),{world:pw,origin:po}=r.at(d.shelf,p0);const ptr={id:'p',state:{}};
      r.step(ptr,po,pw,false);r.tick();r.step(ptr,po,pw,true);r.tick();for(let i=1;i<=3;i++){r.step(ptr,po,pw.clone().add(vec(.01*i,0,0)),true);r.tick();}
      r.step(ptr,po,pw.clone().add(vec(.03,0,0)),false);r.tick();
      if(after==='hover')for(let i=0;i<60;i++){r.step(ptr,po,pw.clone().add(vec(.03,0,0)),false);r.tick();}
      if(after==='away')for(let i=0;i<60;i++){r.step(ptr,po,pw.clone().add(vec(0,1,0)),false);r.tick();}
      if(after==='loss')r.tick(60);
      return d.sizing.x;};
    const hover=finalSize('hover'),away=finalSize('away'),leave=finalSize('loss');
    assert.ok(Math.abs(hover-away)<1e-9,`aim after a normal up does not change the result (${hover} vs ${away})`);
    assert.ok(Math.abs(hover-leave)<1e-9,'a normal up and the same pointer simply leaving end the same');
    // Positive control: the normal up hands its stretch velocity on; a real loss mid-stretch keeps the last size.
    v.reset();r.tick(2);const p0=r.plateEnd(d),{world:pw,origin:po}=r.at(d.shelf,p0),ptr={id:'q',state:{}};
    r.step(ptr,po,pw,false);r.tick();r.step(ptr,po,pw,true);r.tick();for(let i=1;i<=3;i++){r.step(ptr,po,pw.clone().add(vec(.01*i,0,0)),true);r.tick();}
    const atLoss=d.sizing.x;r.tick(60);
    assert.ok(Math.abs(d.sizing.x-THREE.MathUtils.clamp(atLoss,...d.sizeRange))<1e-3,'real loss: no projection');
    assert.ok(hover>THREE.MathUtils.clamp(atLoss,...d.sizeRange)+.01,`normal up: velocity handoff carries it further (${hover} > ${atLoss})`);
  }finally{v.dispose();}
});

test('PB R8 return ①: under a placed ±90° yaw the Flat row keeps the same user-relative pose (no sideways tilt); Contour too',()=>{
  const pose=yaw=>{const r=rig(),v=r.view;try{v.position.set(.38,1.48,-1.11);v.rotation.y=yaw;r.tick(4);
    const t=v.sides.flat.targets,dy=world(t[6]).y-world(t[0]).y,c=v.sides.contour.dock.icons,cy=world(c[6]).y-world(c[0]).y;
    const rel=v.sides.flat.row.getWorldQuaternion(new THREE.Quaternion()).premultiply(v.getWorldQuaternion(new THREE.Quaternion()).invert());
    return {dy,cy,rel};}finally{v.dispose();}};
  const base=pose(0);
  for(const yaw of [Math.PI/2,-Math.PI/2]){const p=pose(yaw);
    assert.ok(Math.abs(p.dy)<1e-6,`Flat row level (${(p.dy*1000).toFixed(3)} mm)`);assert.ok(Math.abs(p.cy-base.cy)<1e-6,'Contour unchanged');
    assert.ok(p.rel.angleTo(base.rel)<1e-6,'same pose relative to the placed fixture as at yaw 0');}
});

test('PB R8 return ②: a near hold ends only when its own fingertip/grip is lost, not the ray; a far ray seeing the grip does not keep a grip-lost hold',()=>{
  for(const kind of ['hand','controller']){
    const r=rig(),v=r.view,f=v.sides.flat,d=v.sides.contour.dock,src=r.input.xr[0];
    try{
      r.input.renderer.xr.isPresenting=true;src.ray.visible=true;src.hand.joints={};
      if(kind==='hand'){for(const n of ['index-finger-tip','thumb-tip']){const j=new THREE.Group();j.jointRadius=.008;src.hand.joints[n]=j;src.hand.add(j);}src.hand.visible=true;src.grip.visible=false;}
      else{src.hand.visible=false;src.grip.visible=true;}
      src.ray.dispatchEvent({type:'connected',data:{targetRayMode:'tracked-pointer',handedness:'right',...(kind==='hand'?{hand:{}}:{})}});
      const tipAt=w=>{if(kind==='hand'){src.hand.joints['index-finger-tip'].position.copy(w);src.hand.joints['thumb-tip'].position.copy(w).add(vec(.012,0,0));}else src.grip.position.copy(w);src.ray.position.copy(w).add(vec(0,.3,.3));};
      const frame=()=>{r.scene.updateMatrixWorld(true);r.input.update();r.tick();};
      const held=()=>f.held?.id??f.rail.held?.id??d.grip.held?.id??d.rail.held?.id??null;
      for(const [name,object,local,up] of [['flat end',f.ends[1],vec(0,0,.004),vec(1,0,0)],['flat lower',f.handle,vec(0,0,.004),vec(1,0,0)],['contour plate',d.shelf,()=>r.plateEnd(d).add(vec(0,.004,0)),vec(1,0,0)],['contour sphere',d.handle,vec(0,0,.004),vec(1,0,0)]]){
        v.reset();r.tick(2);
        const at=()=>{r.scene.updateMatrixWorld(true);return object.localToWorld((typeof local==='function'?local():local).clone());};
        const w0=at();tipAt(w0);frame();frame();
        src.ray.dispatchEvent({type:'selectstart'});frame();
        assert.equal(held(),'xr0',`${kind} ${name}: near hold`);
        src.ray.visible=false;
        for(let i=1;i<=3;i++){tipAt(w0.clone().addScaledVector(up,.006*i));frame();}
        assert.equal(held(),'xr0',`${kind} ${name}: the ray's loss does not end a near hold`);
        src.ray.visible=true;
        // The owning channel lost (fingertip or grip) for one frame while the ray still sees the grip.
        if(kind==='hand')src.hand.joints['index-finger-tip'].visible=false;else src.grip.visible=false;
        frame();
        assert.equal(held(),null,`${kind} ${name}: the holding channel's loss ends the hold`);
        if(kind==='hand')src.hand.joints['index-finger-tip'].visible=true;else src.grip.visible=true;
        for(let i=0;i<3;i++){tipAt(w0);frame();}
        assert.equal(held(),null,`${kind} ${name}: no resume without a fresh select`);
        src.ray.dispatchEvent({type:'selectend'});frame();frame();
        tipAt(at());frame();frame(); // the grip moved during the hold: press where it is now
        src.ray.dispatchEvent({type:'selectstart'});frame();
        assert.equal(held(),'xr0',`${kind} ${name}: a fresh select acquires`);
        src.ray.dispatchEvent({type:'selectend'});frame();
      }
    }finally{v.dispose();}
  }
});

test('PB R8 return: a controller near hold is lost with its grip even while the same ray aims exactly at that grip; no same-frame or held re-acquire; release then fresh works',()=>{
  const r=rig(),v=r.view,f=v.sides.flat,d=v.sides.contour.dock,src=r.input.xr[0];
  try{
    r.input.renderer.xr.isPresenting=true;src.ray.visible=src.grip.visible=true;src.hand.visible=false;src.hand.joints={};
    src.ray.dispatchEvent({type:'connected',data:{targetRayMode:'tracked-pointer',handedness:'right'}});
    const held=()=>f.held?.id??f.rail.held?.id??d.grip.held?.id??d.rail.held?.id??null;
    for(const [name,object,local,axis] of [['flat end',f.ends[1],vec(),vec(0,0,1)],['flat lower',f.handle,vec(),vec(0,0,1)],['contour plate',d.shelf,null,vec(0,1,0)],['contour sphere',d.handle,vec(),vec(0,0,1)]]){
      v.reset();r.tick(2);
      // Each frame: grip on the grip's face, ray from in front aimed exactly at it.
      const frame=()=>{r.scene.updateMatrixWorld(true);const p=object.localToWorld((local??r.plateEnd(d)).clone()),n=axis.clone().transformDirection(object.matrixWorld);
        src.grip.position.copy(p).addScaledVector(n,.002);src.ray.position.copy(p).addScaledVector(n,.3);src.ray.quaternion.setFromUnitVectors(vec(0,0,-1),n.clone().negate());
        r.scene.updateMatrixWorld(true);r.input.update();r.tick();};
      frame();frame();src.ray.dispatchEvent({type:'selectstart'});frame();
      assert.equal(held(),'xr0',`${name}: near (grip) hold`);
      src.grip.visible=false;frame();
      assert.equal(held(),null,`${name}: the holding grip's loss ends the hold although the ray hits the grip`);
      assert.equal(src.resetBlocked,true,`${name}: must release first`);
      src.grip.visible=true;for(let i=0;i<3;i++)frame();
      assert.equal(held(),null,`${name}: no re-acquire while the select is still held`);
      src.ray.dispatchEvent({type:'selectend'});frame();frame();
      src.ray.dispatchEvent({type:'selectstart'});frame();
      assert.equal(held(),'xr0',`${name}: fresh select acquires`);
      src.ray.dispatchEvent({type:'selectend'});frame();
    }
  }finally{v.dispose();}
});
