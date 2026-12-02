import {Text} from 'troika-three-text';
// Geometry/material ownership only: shared icon/font/environment textures remain
// in their existing caches and must not be destroyed by a round reset.
export function disposeTree(root){
 const geometry=new Set(),materials=new Set();
 root.traverse(o=>{if(o instanceof Text)o.dispose();if(o.geometry)geometry.add(o.geometry);for(const m of [o.material].flat().filter(Boolean))materials.add(m);o.shadow?.map?.dispose();o.shadow?.mapPass?.dispose();});
 geometry.forEach(x=>x.dispose());materials.forEach(x=>x.dispose());root.removeFromParent();
}
