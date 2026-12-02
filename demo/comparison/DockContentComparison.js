import * as THREE from 'three';
import {Dock} from '../../src/components/Dock.js';
import {Button} from '../../src/components/Button.js';
import {makeText} from '../../src/core/look.js';
import {DockContentInput} from './DockContentInput.js';
import {DockContentPane,DockFlatAction,dockContent,disposeContentGroup} from './DockContentPane.js';
import {FlatGrip} from '../study/FlatControls.js';
import {DockRail} from '../../src/core/DockRail.js';
import {DEFAULTS} from '../../src/core/defaults.js';

// Q124 fixture contract (R8): both sides start with the same rail reference
// (fixed head at z .4, radius .4) and the same DockRail limits; sizes stay in
// DEFAULTS.look.dockPlate.[minSize, maxSize]. Flat: white end grips resize
// the seven-item row about its centre, the lower horizontal grip moves it.
// Contour: the plate ends resize, the sphere moves (existing Dock). Panes are
// siblings of the docks: manipulating a dock never moves an open pane.
export const FLAT_ROW = Object.freeze({pitch:.074,endGap:.018,handleDrop:.047,height:-.26,radius:.4});

export const DOCK_APPS=[
  {id:'planner',label:'Planner',icon:'house',color:0x2f7cf6,running:true},
  {id:'measure',label:'Measure',icon:'ruler',color:0xe08a1e},
  {id:'scan',label:'Scan',icon:'scan',color:0x23a26d},
  {id:'photos',label:'Photos',icon:'image',color:0xd9455f},
  {id:'settings',label:'Settings',icon:'settings',color:0x6b6f78},
  {id:'notes',label:'Notes',icon:'notes',color:0xf7d046},
  {id:'clock',label:'Clock',icon:'clock',color:0x3f8fd8},
];
export class DockContentComparison extends THREE.Group {
  constructor(T,input=null,options={}){
    super();this.input=input;this.options=options;this.sides={};this.pending=[];
    // Each side keeps a fixed reference head straight in front of it, owned by
    // the fixture: wherever the fixture is placed (XR translation/yaw), the
    // rails keep that side's axes, initial pose and limits.
    this.referenceHead=new THREE.Object3D();this.referenceHead.position.set(0,0,.4);this.referenceHead.updateMatrixWorld();
    for(const [key,sign]of [['flat',-1],['contour',1]]){
      const group=new THREE.Group();group.position.x=sign*.32;this.add(group);
      const side=this.sides[key]={group,content:null};
      side.head=new THREE.Object3D();side.head.position.set(0,0,.4);group.add(side.head);
      side.pane=new DockContentPane(T,options.photoTexture);side.pane.position.y=.065;group.add(side.pane);
      side.pane.back.addEventListener('select',()=>this.pending.push({side:key,close:true}));
      if(key==='contour'){
        side.dock=new Dock(T,{apps:DOCK_APPS.map(a=>({...a})),distance:.4});group.add(side.dock);side.dock.scale.setScalar(1.5);
        this.objectTextures=new Set();for(const icon of side.dock.icons)icon.object.traverse(o=>{for(const m of [o.material].flat().filter(Boolean))for(const value of Object.values(m))if(value?.isCanvasTexture)this.objectTextures.add(value);});
        // Fixed fixture reference; manipulation and head-follow are outside
        // this selection slice. Original DockRail/source remain unchanged.
        side.dock.rail.initial={radius:.4,height:-.29};side.dock.rail.reset();
        side.targets=side.dock.icons;
        side.dock.addEventListener('select',e=>this.choose(key,e.app));
      }else{
        side.row=new THREE.Group();side.strip=new THREE.Group();side.row.add(side.strip);group.add(side.row);
        side.rowWidth=DOCK_APPS.length*FLAT_ROW.pitch;side.size=1;side.held=null;
        side.targets=DOCK_APPS.map((app,i)=>{
          const target=new DockFlatAction(T,{label:app.label,width:90,height:56,distance:.6,thickness:'thin'});
          target.label.fontSize=.012;target.label.sync();
          target.position.set((i-3)*FLAT_ROW.pitch,0,0);side.strip.add(target);
          target.addEventListener('select',()=>this.choose(key,app));return target;
        });
        side.ends=[-1,1].map(sign=>{const h=new FlatGrip(.025,.045,false);h.userData.sign=sign;side.row.add(h);return h;});
        side.handle=new FlatGrip(.065,.022);side.handle.position.y=-FLAT_ROW.handleDrop;side.row.add(side.handle);
        side.rail=new DockRail(side.handle,{radius:FLAT_ROW.radius,height:FLAT_ROW.height,handleDrop:FLAT_ROW.handleDrop});
      }
      const heading=makeText(key==='flat'?'Flat app row':'Contour Dock',{size:.019});heading.position.y=.29;group.add(heading);
    }
    this.resetControl=new Button(T,{label:'Reset',width:110,distance:.6});this.resetControl.position.y=-.5;this.add(this.resetControl);
    this.resetControl.label.fontSize=.012;this.resetControl.label.sync();
    this.resetControl.addEventListener('select',()=>{this.resetRequested=true;});
    this.router=new DockContentInput(input,()=>this.targets,dt=>this.update(dt));
    this.update(0);
    // Captions follow their icons' world positions through dock move/resize.
    const s=this.sides.contour;s.captions=DOCK_APPS.map((app,i)=>{const caption=makeText(app.label,{size:.012});caption.userData.dockCaption=true;s.group.add(caption);return caption;});
    // The captions' flat line (y -.35, z .01 in the side's frame) moves with the
    // Dock's own translation; each caption's x follows its icon (size spread).
    s.dockStart=s.dock.position.clone();
    this.placeCaptions();
  }
  placeCaptions(){
    const s=this.sides.contour;if(!s.captions)return;
    s.dock.updateMatrixWorld(true);s.group.updateMatrixWorld(true);
    const shift=s.dock.position.clone().sub(s.dockStart);
    s.dock.icons.forEach((icon,i)=>{const p=s.group.worldToLocal(icon.getWorldPosition(new THREE.Vector3()));s.captions[i].position.set(p.x,-.35+shift.y,.01+shift.z);s.captions[i].visible=icon.visible!==false;});
  }
  // Flat row: same DockRail placement and end-grip sizing as the app's FlatDock.
  // A fixed head: the rail anchor and yaw are the head's current world pose.
  syncRail(rail,head){
    head.updateWorldMatrix(true,false);
    rail.anchor=head.getWorldPosition(new THREE.Vector3());
    const f=new THREE.Vector3(0,0,-1).applyQuaternion(head.getWorldQuaternion(new THREE.Quaternion()));
    rail.yaw=Math.atan2(-f.x,-f.z);
  }
  updateFlatRow(side,dt){
    this.syncRail(side.rail,side.head);
    const placing=side.rail.update(side.head,dt),offset=side.rail.position.clone().sub(side.rail.anchor);
    // World placement -> the row's parent frame (as the Dock does).
    side.row.position.copy(side.rail.position);
    side.row.rotation.set(Math.atan2(offset.y,Math.hypot(offset.x,offset.z)),Math.atan2(-offset.x,-offset.z),0,'YXZ'); // yaw, then tilt toward the head
    side.group.updateWorldMatrix(true,false);
    side.group.worldToLocal(side.row.position);
    side.row.quaternion.premultiply(side.group.getWorldQuaternion(new THREE.Quaternion()).invert());
    side.row.updateMatrixWorld(true);
    const down=p=>p.kind==='poke'?p.pinch:p.pressed&&p.captured;
    let h=side.held?.handle,p=h?.probes.find(q=>q.id===side.held.id);
    if(!side.held&&!placing)for(const end of side.ends){p=end.probes.find(q=>down(q)&&(q.kind==='ray'||end.faceDistance(q.point,q.radius)<=DEFAULTS.dockRail.handleReach));if(p){h=end;break;}}
    if(!p||!down(p)){if(side.held)side.held.handle.grab=null;side.held=null;}
    else{
      const point=side.row.worldToLocal(h.localToWorld(p.point.clone()));
      if(!side.held)side.held={id:p.id,handle:h,x:point.x,size:side.size};
      h.grab=side.held;
      side.size=THREE.MathUtils.clamp(side.held.size+2*(point.x-side.held.x)*h.userData.sign/side.rowWidth,DEFAULTS.look.dockPlate.minSize,DEFAULTS.look.dockPlate.maxSize);
    }
    side.strip.scale.setScalar(side.size);
    for(const end of side.ends)end.position.x=end.userData.sign*(side.rowWidth*side.size/2+FLAT_ROW.endGap);
    // A hand that holds a grip is not choosing an app.
    if(placing||side.held)for(const t of side.targets)t.probes=[];
    side.targets.forEach(t=>t.update(dt));
    for(const g of [...side.ends,side.handle])g.update(dt);
  }
  get targets(){return [...Object.values(this.sides).flatMap(s=>[...s.targets,s.pane.back]),this.resetControl];}
  choose(side,app){
    if(this.disposed)return;
    const index=DOCK_APPS.findIndex(a=>a.id===app.id),target=this.sides[side].targets[index];
    const owner=target.pressOwner??'unknown';
    // pressKind belongs to material recovery and can outlive that input mode.
    // Report the probe that actually produced this opening action instead.
    const kind=this.frameInputs?.get(target)?.find(p=>p.id===owner)?.kind??'unknown';
    const content=dockContent(app,{now:this.options.now?.()??new Date(),locale:this.options.locale??globalThis.navigator?.language??'unknown',inputSource:`${owner} / ${kind}`});
    this.pending.push({side,content});this.dispatchEvent({type:'select',side,app});
  }
  get grips(){const f=this.sides.flat,d=this.sides.contour.dock;return [...f.ends,f.handle,d.shelf,d.handle];}
  // End every grip hold now (or only those of one source): no release, no
  // velocity projection; a still-held select must be released before it can
  // acquire again.
  releaseGrips(sourceId=null){
    const f=this.sides.flat,d=this.sides.contour.dock,mine=id=>sourceId===null||id===sourceId||String(id).startsWith(sourceId+':');
    let released=false;
    if(f.held&&mine(f.held.id)){f.held.handle.grab=null;f.held=null;released=true;}
    if(f.rail.held&&mine(f.rail.held.id)){f.rail.held=null;f.handle.grab=null;released=true;}
    if(d.grip.held&&mine(d.grip.held.id)){d.grip.held=null;d.grip.history.length=0;d.sizing.v=0;d.sizing.target=THREE.MathUtils.clamp(d.sizing.x,...d.sizeRange);d.shelf.grab=null;released=true;}
    if(d.rail.held&&mine(d.rail.held.id)){d.rail.held=null;d.handle.grab=null;released=true;}
    for(const g of this.grips)g.probes=g.probes.filter(p=>!mine(p.id));
    return released;
  }
  // Each hold is cancelled only when the channel that holds it is lost: a far
  // ray hold by its ray; a near poke hold by its fingertip (hand) or grip
  // (controller). The cancelled source must release before it can acquire.
  dropLostHolds(){
    const f=this.sides.flat,d=this.sides.contour.dock;
    const holds=[[f.held?.handle,f.held?.id,'flat-size'],[f.handle,f.rail.held?.id,'flat-move'],[d.shelf,d.grip.held?.id,'contour-size'],[d.handle,d.rail.held?.id,'contour-move']];
    this.holdKind??=new Map();
    for(const [grip,id,which] of holds){
      if(!grip||id==null){this.holdKind.delete(which);continue;}
      // The channel is fixed when the hold is first seen; a later probe of
      // another kind from the same source never re-labels it.
      const probe=grip.probes.find(p=>p.id===id);
      if(probe&&!this.holdKind.has(which))this.holdKind.set(which,probe.kind);
      const kind=this.holdKind.get(which)??'ray';
      const source=this.input?.xr.find(s=>id===s.id||String(id).startsWith(s.id+':'));
      if(!source)continue;
      const tip=source.hand.joints?.['index-finger-tip'];
      const live=source.connected&&(kind==='ray'?source.ray.visible&&source.ray.matrixWorld.elements.every(Number.isFinite)
        :source.handSource?!!(source.hand.visible&&tip?.visible):source.grip.visible);
      if(live)continue;
      this.releaseHold(which);this.holdKind.delete(which);
      source.state={};source.resetBlocked||=source.selecting;
      // This frame the cancelled source acquires nothing on any grip, through
      // any channel; it must release before a new hold (resetBlocked).
      for(const g of this.grips)g.probes=g.probes.filter(p=>!(p.id===id||String(p.id).startsWith(source.id+':')||p.id===source.id));
    }
  }
  // Record each new hold's channel from the probe that acquired it, in the
  // same update (before any later frame can offer another kind).
  noteHoldKinds(){
    const f=this.sides.flat,d=this.sides.contour.dock;
    this.holdKind??=new Map();
    for(const [grip,id,which] of [[f.held?.handle,f.held?.id,'flat-size'],[f.handle,f.rail.held?.id,'flat-move'],[d.shelf,d.grip.held?.id,'contour-size'],[d.handle,d.rail.held?.id,'contour-move']]){
      if(!grip||id==null){this.holdKind.delete(which);continue;}
      if(this.holdKind.has(which))continue;
      const probe=grip.probes.find(p=>p.id===id)??this.frameGripProbes?.get(grip)?.find(p=>p.id===id);
      if(probe)this.holdKind.set(which,probe.kind);
    }
  }
  releaseHold(which){
    const f=this.sides.flat,d=this.sides.contour.dock;
    if(which==='flat-size'&&f.held){f.held.handle.grab=null;f.held=null;}
    if(which==='flat-move'&&f.rail.held){f.rail.held=null;f.handle.grab=null;}
    if(which==='contour-size'&&d.grip.held){d.grip.held=null;d.grip.history.length=0;d.sizing.v=0;d.sizing.target=THREE.MathUtils.clamp(d.sizing.x,...d.sizeRange);d.shelf.grab=null;}
    if(which==='contour-move'&&d.rail.held){d.rail.held=null;d.handle.grab=null;}
  }
  update(dt){
    if(this.disposed)return;
    this.router?.update();
    this.dropLostHolds();
    this.frameGripProbes=new Map(this.grips.map(g=>[g,g.probes.slice()])); // the probes of this frame, before consumers clear them
    this.frameInputs=new Map(this.targets.map(target=>[target,target.probes.slice()]));
    for(const side of Object.values(this.sides)){
      if(side.dock){this.syncRail(side.dock.rail,side.head);side.dock.update(dt,side.head,this.input?.handPoints??[]);}
      else this.updateFlatRow(side,dt);
      side.pane.back.update(dt);
    }
    this.noteHoldKinds();
    this.placeCaptions();
    this.resetControl.update(dt);this.router.rememberCaptures(this.frameInputs);
    if(this.resetRequested){this.resetRequested=false;this.reset();}
    const pending=this.pending;this.pending=[];
    for(const action of pending){if(this.disposed)break;const s=this.sides[action.side];s.content=action.content??null;if(action.close)s.pane.close();else s.pane.open(action.content);}
  }
  cancelInput(){this.input?.reset();this.pending=[];for(const t of this.targets){t.consumeProbes();this.router.cancelTarget(t);}this.releaseGrips();}
  // Full Reset: panes, sizes, size velocity, placement and grip ownership.
  reset(){
    this.cancelInput();
    for(const s of Object.values(this.sides)){s.content=null;s.pane.close();}
    const d=this.sides.contour.dock;
    d.resetPlacement();d.sizing.x=d.sizing.target=1;d.sizing.v=0;d.size=1;d.grip.held=null;d.grip.history.length=0;d.shelf.grab=null;
    const f=this.sides.flat;
    f.rail.reset();f.size=1;f.held=null;for(const g of [...f.ends,f.handle]){g.probes=[];g.grab=null;}
  }
  snapshot(){return Object.fromEntries(Object.entries(this.sides).map(([key,s])=>[key,s.content]));}
  dispose(){if(this.disposed)return;this.disposed=true;this.cancelInput();this.router.dispose();for(const texture of this.objectTextures??[])texture.dispose();this.sides.contour.dock.key.shadow?.dispose();disposeContentGroup(this);}
}
