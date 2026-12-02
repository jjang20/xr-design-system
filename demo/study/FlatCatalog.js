import * as THREE from 'three';
import {markComponent} from '../../src/core/Interactable.js';
import {DEFAULTS as D} from '../../src/core/defaults.js';
import {WindowControls} from '../../src/core/WindowControls.js';
import {catalogLevelLayout} from '../../src/components/PackagingPanel.js';
import {makeIcon, makeText} from '../../src/core/look.js';
import {HorizonAction, FlatGrip, plate, surface as panelColor} from './FlatControls.js';
import {disposeTree} from './resources.js';

const categoryColor = {sofa: 0x644c58, armchair: 0x465f69, 'table-2': 0x66553e, 'lamp-floor': 0x545876};

// One window, one level at a time. Its title and Back follow the actual path.
export class FlatCatalog extends THREE.Group {
  constructor(T, options) {
    super();
    markComponent(this);
    this.T = T;
    this.distance = options.distance;
    this.maxDepth = T.get('packaging.depth.max');
    this.path = [{label: options.title, subtitle: options.subtitle, items: options.items}];
    this.controls = new WindowControls(this);
    this.levels = [];
    this.renderPage();
  }

  get active() { return this.path.length - 1; }

  renderPage() {
    this.controls.cancel();
    for (const level of this.levels) disposeTree(level.group);
    const item = this.path.at(-1);
    const subtitle = item.subtitle ?? this.path.slice(0, -1).map(node => node.label).join('  /  ');
    const {W, H, rowH, headerH, dmm, items} = catalogLevelLayout(this.T, this.distance, {...item, subtitle});
    const group = new THREE.Group();
    this.add(group);
    const background = plate(W, H, dmm(23), panelColor);
    group.add(background);

    const left = -W / 2 + dmm(15), top = H / 2 - dmm(16);
    const symbolSize = dmm(37);
    let back = null;
    if (this.active) {
      back = new HorizonAction(this.T, {icon: 'chevron-left', shape: 'circle', width: 45, height: 45,
        distance: this.distance, thickness: 'thin'});
      back.name = 'Back';
      back.position.set(left + symbolSize / 2, top - symbolSize / 2, .0004);
      back.addEventListener('select', () => { this.pending = () => this.back(); });
      group.add(back);
    } else {
      const mark = plate(symbolSize, symbolSize, dmm(11), 0x514d64);
      mark.position.set(left + symbolSize / 2, top - symbolSize / 2, .0004);
      const layers = makeIcon('layers', dmm(24));
      layers.position.z = .0003;
      mark.add(layers);
      group.add(mark);
    }
    const title = makeText(item.label, {size: dmm(22), weight: 700, anchorX: 'left'});
    const textX = left + symbolSize + dmm(11);
    title.position.set(textX, top - dmm(11), .001);
    const context = makeText(subtitle, {size: dmm(11), color: 0xc9c9ce, anchorX: 'left'});
    context.position.set(textX, top - dmm(32), .001);
    group.add(title, context);

    const listTop = H / 2 - dmm(D.panelPadTop) - headerH;
    const divider = plate(W - dmm(30), dmm(1), 0, 0x4a4a50);
    divider.position.set(0, listTop + dmm(3), .0007);
    group.add(divider);
    const rows = items.map((child, i) => {
      const count = child.items?.length ?? 0;
      const row = new HorizonAction(this.T, {
        label: child.label, icon: child.icon, layout: 'row',
        sublabel: child.sublabel ?? (count ? `${count} ${count === 1 ? 'item' : 'items'}` : undefined),
        accessory: count ? 'chevron' : null, color: panelColor,
        badgeColor: categoryColor[this.path[1]?.icon ?? child.icon],
        width: D.panelWidth - D.rowInset * 2, height: D.rowHeight, radius: 11,
        thickness: 'thin', distance: this.distance, disabled: count > 0 && this.active >= this.maxDepth
      });
      row.position.set(0, listTop - rowH * (i + .5), .0004);
      group.add(row);
      row.addEventListener('select', () => {
        if (this.pending) return;
        if (!count) { this.dispatchEvent({type: 'select', item: child}); return; }
        this.pending = () => {
          this.path.push(child);
          this.renderPage();
          this.dispatchEvent({type: 'open', item: child});
        };
      });
      return row;
    });
    const gripSize = dmm(D.windowManipulation.cornerSize);
    const surface = new FlatGrip(W * .42, gripSize);
    surface.position.set(0, -H / 2 - surface.h * .8, 0);
    group.add(surface);
    const corners = [-1, 1].map(sign => {
      const handle = new FlatGrip(gripSize, gripSize, false, sign);
      handle.userData.resize = true;
      handle.position.set(sign * (W / 2 + handle.w / 2 + dmm(D.windowManipulation.handleGap)), -H / 2, 0);
      group.add(handle);
      return handle;
    });
    this.levels = [{group, background, item, size: {W, H}, rows, corners, surface, back, panel: null}];
  }

  back() {
    if (!this.active) return;
    this.path.pop();
    this.renderPage();
    this.dispatchEvent({type: 'back'});
  }

  update(dt) {
    this.controls.update();
    const level = this.levels[0];
    for (const button of [...level.rows, level.back].filter(Boolean)) button.update(dt);
    for (const grip of [...level.corners, level.surface]) grip.update(dt);
    const pending = this.pending;
    this.pending = null;
    pending?.();
  }

  resetInteraction() {
    this.pending = null;
    this.controls.cancel();
    this.traverse(o => {
      if (o.isInteractable) { o.probes = []; o.grab = null; o.press?.update(0, null, false); }
    });
  }
}
