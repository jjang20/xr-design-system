import * as THREE from 'three';
import { Interactable, markComponent, pickProbe } from '../../src/core/Interactable.js';

// Comparison fixture only; not a Contour component export or a token default.
export class PlanarSlider extends Interactable {
  constructor(T, { value = 0.4, width = 0.16, height = 0.032, thumbRadius = 0.009, endPadding = 0 } = {}) {
    super();
    markComponent(this);
    this.T = T;
    this.width = width;
    this.trackWidth = width + 2 * endPadding;
    this.height = height;
    this.frontZ = 0.003;
    // A captured drag keeps its ray mapping until release/loss, even if
    // the hand or controller enters the direct-touch distance meanwhile.
    this.retainRayCapture = true;
    this.trackedPinch = true;
    this.retainPokeCapture = true;
    this.grab = null;
    this.rayPressed = new Set();
    this.rayBlocked = new Set();
    this.contacts = new Map();
    this.track = new THREE.Mesh(new THREE.PlaneGeometry(this.trackWidth, this.height),
      new THREE.MeshBasicMaterial({ color: 0x333b47 }));
    const line = this.line = new THREE.Mesh(new THREE.PlaneGeometry(this.width, 0.003),
      new THREE.MeshBasicMaterial({ color: 0xaab3c1 }));
    line.position.z = 0.001;
    this.thumb = new THREE.Mesh(new THREE.CircleGeometry(thumbRadius, 48),
      new THREE.MeshBasicMaterial({ color: 0xffffff }));
    this.thumb.position.z = this.frontZ;
    this.add(this.track, line, this.thumb);
    this.hitMeshes = [this.track, this.thumb];
    this.setValue(value, { silent: true });
  }

  setValue(value, { silent = false } = {}) {
    if (!Number.isFinite(value)) return;
    const before = this.value;
    this.value = THREE.MathUtils.clamp(value, 0, 1);
    this.thumb.position.x = (this.value - 0.5) * this.width;
    if (!silent && this.value !== before) this.dispatchEvent({ type: 'change', value: this.value });
  }

  pokeDistance(point) {
    const scale = this.getWorldScale(new THREE.Vector3());
    const track = Math.hypot(Math.max(0, Math.abs(point.x) - this.trackWidth / 2) * scale.x,
      Math.max(0, Math.abs(point.y) - this.height / 2) * scale.y);
    const dx = point.x - this.thumb.position.x, dy = point.y;
    const distance = Math.hypot(dx, dy);
    const outside = Math.max(0, distance - this.thumbRadius) / Math.max(distance, Number.EPSILON);
    const thumb = Math.hypot(dx * scale.x, dy * scale.y) * outside;
    return Math.hypot(Math.min(track, thumb), (point.z - this.frontZ) * scale.z);
  }

  get thumbRadius() { return this.thumb.geometry.parameters.radius * this.thumb.scale.x; }

  rayPoint(ray, out) {
    // A coplanar or nearly parallel ray has no stable, unique track point.
    return Math.abs(ray.direction.z) < 1e-6 ? null : super.rayPoint(ray, out);
  }

  update() {
    const probes = this.consumeProbes();
    const { probe } = pickProbe(probes, p => p.kind === 'ray' ? 0 : this.pokeDistance(p.point), this.grab?.id);
    if (this.grab?.kind === 'ray' && (!probe || probe.kind !== 'ray')) this.rayBlocked.add(this.grab.id);
    for (const p of probes) if (p.kind === 'ray' && !p.pressed) this.rayBlocked.delete(p.id);
    const wasPressed = probe && this.rayPressed.has(probe.id);
    this.rayPressed = new Set(probes.filter(p => p.kind === 'ray' && p.pressed).map(p => p.id));
    const scale = this.getWorldScale(new THREE.Vector3());
    const previous = probe && this.contacts.get(probe.id);
    this.contacts = new Map(probes.filter(p => p.kind === 'poke').map(p => {
      const radius = (p.radius ?? 0) / Math.abs(scale.z);
      return [p.id, { z: p.point.z, radius, gap: p.point.z - radius - this.frontZ }];
    }));
    let active = false;
    if (probe?.kind === 'ray' && probe.captured && probe.pressed
      && !this.rayBlocked.has(probe.id)
      && (this.grab?.kind === 'ray' || (!this.grab && !wasPressed))) {
      this.grab ??= { id: probe.id, kind: 'ray' };
      active = true;
      // Recheck the actual plane: InputSystem retains a previous point on
      // a ray-plane miss. That fallback must not fabricate a fresh value.
      const point = probe.ray ? this.rayPoint(probe.ray, new THREE.Vector3()) : probe.point;
      if (point) this.setValue(point.x / this.width + 0.5);
    } else if (probe?.kind === 'poke') {
      const contact = this.contacts.get(probe.id);
      const insideY = Math.abs(probe.point.y) <= this.height / 2;
      // The visible endpoint thumb extends beyond the track. Acquire on
      // that drawn disk too, rather than making half the handle inert.
      const onThumb = Math.hypot(probe.point.x - this.thumb.position.x, probe.point.y)
        <= this.thumbRadius;
      const onFace = (Math.abs(probe.point.x) <= this.trackWidth / 2 && insideY) || onThumb;
      const crossing = previous?.gap > 0 && contact.gap <= 0
        && probe.point.z - previous.radius <= this.frontZ;
      const holding = this.grab?.kind === 'poke';
      const pinched = this.grab?.kind === 'pinch';
      // Unpinched contact acquires on a front crossing. X may leave the ends
      // (clamp), but retreat, deep penetration, lateral exit or loss releases.
      const contactActive = (holding ? insideY : onFace) && contact.gap >= -0.02 / Math.abs(scale.z)
        && (holding ? contact.gap <= this.T.get('input.poke.distance.release') / Math.abs(scale.z)
          : !this.grab && crossing);
      const pinchStart = !this.grab && probe.pinchStarted !== false && onFace
        && contact.gap >= -0.02 / Math.abs(scale.z)
        && contact.gap <= this.T.get('input.poke.distance.release') / Math.abs(scale.z);
      active = probe.pinch ? pinched || holding || pinchStart : !pinched && contactActive;
      if (active) {
        this.grab ??= { id: probe.id, kind: 'poke' };
        if (probe.pinch) this.grab.kind = 'pinch';
        this.setValue(probe.point.x / this.width + 0.5);
      }
    }
    if (!active) this.grab = null;
    const hovered = probe && (probe.kind === 'ray'
      || this.pokeDistance(probe.point) < this.T.get('input.hover.distance.enter'));
    this.hovered = !!hovered;
    this.track.material.color.set(this.grab ? 0x53647d : hovered ? 0x434f61 : 0x333b47);
    this.thumb.material.color.set(this.grab ? 0x78cfff : hovered ? 0xd1efff : 0xffffff);
    this.thumb.scale.setScalar(this.grab ? 1.15 : hovered ? 1.08 : 1);
  }
}
