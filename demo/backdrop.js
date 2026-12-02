// The room behind the UI: a photographed interior (Poly Haven "lebombo",
// CC0) used as background and as the light the UI is lit by. Window glass
// shows a blurred view of it (setBackdrop). In mixed reality the real room
// replaces it, and glass falls back to a tinted surface.
import * as THREE from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { setBackdrop, setBackdropIntensity } from '../src/core/look.js';

// The HDR backdrop is inserted first by WebGLRenderer. Put a single black
// source-over layer after it and before room UI (including transparent labels).
// Clip-space positions cover each eye's viewport regardless of head pose.
function createMenuScrim() {
  const material = new THREE.ShaderMaterial({
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: 'void main() { gl_FragColor = vec4(0.0, 0.0, 0.0, 0.68); }',
    // The opaque queue gives us ordering before opaque icons as well as text.
    // Custom blending preserves 0.68 alpha over an empty passthrough frame.
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    depthTest: false, depthWrite: false, toneMapped: false
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.name = 'Flat Apps background scrim';
  mesh.frustumCulled = false;
  mesh.layers.enableAll();
  mesh.renderOrder = -Infinity;
  mesh.raycast = () => {};
  return mesh;
}

export async function loadBackdrop(renderer, scene, { yaw = 1.6, url = './env/lebombo_1k.hdr' } = {}) {
  const hdr = await new HDRLoader().loadAsync(url);
  hdr.mapping = THREE.EquirectangularReflectionMapping;
  const rotation = new THREE.Euler(0, yaw, 0);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const blurred = pmrem.fromEquirectangular(hdr).texture;
  scene.backgroundRotation.copy(rotation);
  scene.environmentRotation.copy(rotation);
  const show = on => {
    scene.background = on ? hdr : null;
    scene.environment = hdr; // keeps lighting the UI in mixed reality too
    setBackdrop(on ? blurred : null, { rotation });
  };
  show(true);
  let scrim;
  return {
    show,
    setMenuOpen(open) {
      if (open) {
        scrim ??= createMenuScrim();
        if (!scrim.parent) scene.add(scrim);
      } else {
        scrim?.removeFromParent();
      }
    },
    // Room brightness (the demo's "Lamp"): 0..1.
    setBrightness(v) {
      const k = THREE.MathUtils.lerp(0.35, 1.15, v);
      scene.backgroundIntensity = k;
      setBackdropIntensity(k);
    },
  };
}
