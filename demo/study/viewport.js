// Frame the same room in both 2D entries. WebXR supplies its own eye projections.
import {MathUtils} from 'three';

export function fitRoomCamera(camera, width, height) {
  camera.aspect = width / height;
  const halfField = Math.tan(MathUtils.degToRad(25)) * Math.max(1, 1.25 / camera.aspect);
  camera.fov = MathUtils.radToDeg(2 * Math.atan(halfField));
  camera.updateProjectionMatrix();
}
