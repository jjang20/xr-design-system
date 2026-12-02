import * as THREE from 'three';
import {PackagingPanel} from '../../src/components/PackagingPanel.js';
import {Toolbar} from '../../src/components/Toolbar.js';
import {Dock} from '../../src/components/Dock.js';
import {ZSlider} from '../../src/components/ZSlider.js';
import {DEFAULTS} from '../../src/core/defaults.js';
import {HierarchyInput} from '../comparison/HierarchyInput.js';
import {catalogItems} from '../catalog-data.js';
import {tools,apps} from '../room-planner-data.js';
import {FlatCatalog} from './FlatCatalog.js';
import {FlatToolbar,FlatLamp} from './FlatControls.js';
import {FlatDock} from './FlatDock.js';
import {disposeTree} from './resources.js';

export class RoomPlanner extends THREE.Group {
 constructor(T,condition,{setBrightness=()=>{},setMenuOpen=()=>{},showCloseButton=false}={}){
  super();this.condition=condition;this.notice='';const flat=condition==='flat',D=.6,scale=DEFAULTS.windowPreview.scale;
  const place=(obj,x,y,z)=>{obj.position.set(x,y,z);obj.lookAt(0,1.6,0);this.add(obj);return obj;};
  this.catalog=place(new (flat?FlatCatalog:PackagingPanel)(T,{title:'Catalog',subtitle:'Living room · 4 categories',items:catalogItems,showCloseButton,distance:D,layerSpacing:DEFAULTS.windowPreview.layerSpacing/scale}),-.02,1.62,-.68);
  this.catalog.scale.setScalar(scale);
  this.toolbar=place(new (flat?FlatToolbar:Toolbar)(T,{tools,distance:D}),-.02,1.455,-.66);
  this.toolbar.position.y-=this.catalog.levels[0].size.H*(scale-1)/2;
  this.slider=place(new (flat?FlatLamp:ZSlider)(T,{label:'Lamp',icon:'sun',value:.4,distance:D}),.215,1.53,-.6);this.slider.rotateY(-.45);
  this.dock=new (flat?FlatDock:Dock)(T,{apps});this.add(this.dock);
  this.initialPoses=[this.catalog,this.toolbar,this.slider].map(object=>({object,position:object.position.clone(),quaternion:object.quaternion.clone()}));
  const say=text=>{if(this.disposed)return;this.notice=text;this.dispatchEvent({type:'notice',text});};
  this.catalog.addEventListener('open',e=>say(`Opened ${e.item.label}`));
  this.catalog.addEventListener('back',()=>say('Back'));this.catalog.addEventListener('select',e=>say(`${e.item.label} selected`));
  this.toolbar.addEventListener('select',e=>say(e.tool.label??e.tool.name));
  this.dock.addEventListener('select',e=>say(`Opened ${e.app.label}`));
  this.dock.addEventListener('menu', e=>{
   setMenuOpen(e.open);
   this.catalog.resetInteraction();
   for(const object of [this.catalog,this.toolbar,this.slider]){
    object.traverse(o=>{if(o.isInteractable){o.probes=[];o.grab=null;o.press?.update(0,null,false);o.clearHoverFeedback?.();}});
    object.visible=!e.open;
   }
   this.dispatchEvent({type:'menu',open:e.open});
  });
  this.slider.addEventListener('change',e=>{if(!this.disposed)setBrightness(e.value);});setBrightness(.4);
 }
 placeForViewer(head){
  const origin=head.getWorldPosition(new THREE.Vector3()),forward=new THREE.Vector3(0,0,-1).applyQuaternion(head.getWorldQuaternion(new THREE.Quaternion())),yaw=Math.atan2(-forward.x,-forward.z),rotation=new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0),yaw);
  for(const p of this.initialPoses){p.object.position.copy(p.position).sub(new THREE.Vector3(0,1.6,0)).applyQuaternion(rotation).add(origin);p.object.quaternion.copy(p.quaternion).premultiply(rotation);}
  this.catalog.resetInteraction();this.dock.resetPlacement();this.updateMatrixWorld(true);
 }
 get buttons(){const list=[];this.traverse(o=>{if(typeof o.updatePress==='function')list.push(o);});return list;}
 update(dt,head,hands=[]){const previous=[...(this.catalog.stack?.all??[])];if(!this.dock.opened)this.catalog.update(dt);for(const level of previous)if(!this.catalog.stack.all.includes(level)){level.listOpacity?.dispose();disposeTree(level.group);}if(!this.dock.opened){this.toolbar.update(dt);this.slider.update(dt);}this.dock.update(dt,head,hands);}
 dispose(){if(this.disposed)return;this.disposed=true;this.catalog.resetInteraction();this.dock.resetPlacement();this.dock.dispose?.();this.catalog.stack?.all.forEach(l=>l.listOpacity?.dispose());disposeTree(this);}
}

export class StudySession extends THREE.EventDispatcher {
 constructor({T,scene,input,camera,setBrightness,setMenuOpen}){super();Object.assign(this,{T,scene,input,camera,setBrightness,setMenuOpen});this.phase='setup';this.round=0;this.view=null;this.adapter=new HierarchyInput(input,()=>this.view?.buttons??[],dt=>this.update(dt,this.currentHead??camera));}
 start(first){if(!['flat','contour'].includes(first))throw new Error('Unknown study order');this.order=[first,first==='flat'?'contour':'flat'];this.round=0;this.phase='running';this.replace();}
 replace(){this.input?.reset();this.view?.dispose();this.view=new RoomPlanner(this.T,this.order[this.round],{setBrightness:this.setBrightness,setMenuOpen:this.setMenuOpen});this.scene.add(this.view);this.view.addEventListener('menu',()=>this.input?.reset());this.view.addEventListener('notice',e=>this.dispatchEvent({type:'notice',text:e.text}));this.dispatchEvent({type:'notice',text:''});this.dispatchEvent({type:'round',round:this.round,condition:this.view.condition});}
 reset(){if(this.phase==='running')this.replace();}
 next(){if(this.phase!=='running')return;if(this.round===0){this.round=1;this.replace();}else this.finish();}
 finish(){this.input?.reset();this.view?.dispose();this.view=null;this.phase='complete';this.setBrightness?.(.4);this.dispatchEvent({type:'notice',text:''});this.dispatchEvent({type:'complete'});}
 update(dt,head=this.camera){this.currentHead=head;this.adapter.update();this.view?.update(dt,head,this.input?.handPoints??[]);}
 dispose(){this.finish();this.adapter.dispose();}
}
