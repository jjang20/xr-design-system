import * as THREE from 'three';

// Original Room planner artwork. Every tile has its own silhouette; these
// textures belong to the seven catalog entries and are shared across resets.
const art = {
  house: ['#5ee5f1', '#2860dc', `<path d="M0 91l50-30 82 47v26H0z" fill="#2468c9"/><path d="M23 64l38-25 44 24-39 27z" fill="#c3fffc"/><path d="M29 66l37 21v25L29 91z" fill="#59dbe5"/><path d="M66 87l34-20v25l-34 20z" fill="#286593"/><path d="M35 62V40l28-17 34 20v22L63 46z" fill="#f6ffff"/><path d="M63 23v23l34 19V43z" fill="#b7effc"/> `],
  ruler: ['#ffc45e', '#ec6825', `<g transform="rotate(-38 64 64)"><rect x="11" y="46" width="110" height="43" rx="7" fill="#ba4b20"/><rect x="9" y="40" width="110" height="43" rx="7" fill="#ffedaa"/><path d="M22 40v19m11-19v11m11-11v19m11-19v11m11-11v19m11-19v11m11-11v19m11-19v11" fill="none" stroke="#915322" stroke-width="4"/></g>`],
  scan: ['#3cdec6', '#006953', `<g fill="none" stroke="#d5fff1" stroke-width="6" stroke-linecap="round"><path d="M28 49V31h19m34 0h19v18m0 31v18H81m-34 0H28V80"/></g><path d="M39 56l25-14 26 14v27L64 97 39 83z" fill="#63dfbe"/><path d="M39 56l25 14 26-14-26-14z" fill="#d0fff0"/><path d="M64 70v27l26-14V56z" fill="#168e7f"/><path d="M18 69h92" stroke="white" stroke-width="3"/> `],
  image: ['#ffc19a', '#a45cb9', `<circle cx="86" cy="36" r="13" fill="#fff3bf"/><path d="M0 84l40-34 36 37 22-22 30 23v40H0z" fill="#9e63ab"/><path d="M0 100l48-35 38 42 42-25v46H0z" fill="#73489d"/><path d="M0 118q26-28 62-13t66-7v30H0z" fill="#e48aa1"/> `],
  settings: ['#96a5c3', '#47556f', `<g transform="translate(64 64)" fill="#e7edf7"><circle r="31"/>${Array.from({length:8},(_,i)=>`<rect x="-7" y="-44" width="14" height="22" rx="3" transform="rotate(${45*i})"/>`).join('')}<circle r="19" fill="#56637c"/><circle r="12" fill="#b1bfd3"/></g>`],
  notes: ['#ffe689', '#e8a132', `<g transform="rotate(-12 64 64)"><rect x="30" y="25" width="72" height="87" rx="7" fill="#cb881d"/><rect x="25" y="18" width="73" height="90" rx="7" fill="#fff9de"/><path d="M27 39h69M39 54h43m-43 12h36m-36 12h40" fill="none" stroke="#d6ad62" stroke-width="4"/><path d="M41 15v13m19-13v13m19-13v13" stroke="#9d793c" stroke-width="5" stroke-linecap="round"/></g>`],
  clock: ['#7285bb', '#293250', `<circle cx="64" cy="66" r="48" fill="#313b58"/><circle cx="64" cy="62" r="45" fill="#f4f2e9"/><g transform="translate(64 62)" stroke="#48516a" stroke-width="3">${Array.from({length:12},(_,i)=>`<path d="M0-34v-5" transform="rotate(${30*i})"/>`).join('')}<path d="M-16-14L0 0l20-17" fill="none" stroke-width="6" stroke-linecap="round"/><path d="M0 6v-35" stroke="#f36c49" transform="rotate(145)"/></g><circle cx="64" cy="62" r="4" fill="#f36c49"/>`],
};

const textures = new Map();
export function appArtwork(key, size) {
  let map = textures.get(key);
  if (!map) {
    const [start, end, illustration] = art[key];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="256" height="256"><defs><linearGradient id="g" x2=".65" y2="1"><stop stop-color="${start}"/><stop offset="1" stop-color="${end}"/></linearGradient><clipPath id="tile"><rect width="128" height="128" rx="30"/></clipPath></defs><g clip-path="url(#tile)"><rect width="128" height="128" fill="url(#g)"/>${illustration}</g></svg>`;
    const img = new Image();
    map = new THREE.Texture(img);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 4;
    img.onload = () => { map.needsUpdate = true; };
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    textures.set(key, map);
  }
  return new THREE.Mesh(new THREE.PlaneGeometry(size, size),
    new THREE.MeshBasicMaterial({map, transparent: true, toneMapped: false, depthWrite: false}));
}
