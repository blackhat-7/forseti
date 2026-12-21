// Forseti 3D field — one sphere per model: x = tier score, y = solve speed
// (faster higher), z = cost/correct (cheaper toward viewer), size = attempts.
// Synced with the leaderboard via window events; purely visual, the table is
// the source of truth. Fails soft: any error hides the panel, never the data.
import * as THREE from "three";

const $ = (id) => document.getElementById(id);
const isNum = (v) => typeof v === "number" && isFinite(v);
const fmtPct = (v) => (isNum(v) ? Math.round(v * 100) + "%" : "—");
const fmtDur = (ms) => {
  if (!isNum(ms)) return "—";
  if (ms < 60000) return Math.round(ms / 1000) + "s";
  const m = Math.floor(ms / 60000), s = Math.round((ms % 60000) / 1000);
  return m + "m " + String(s).padStart(2, "0") + "s";
};
const fmtCost = (v) => (isNum(v) ? "$" + v.toFixed(3) : "—");

const LOW = new THREE.Color(0x5b7cff), MID = new THREE.Color(0xa78bfa), HIGH = new THREE.Color(0x5eead4);
function scoreColor(s) {
  const c = new THREE.Color();
  if (!isNum(s)) return c.set(0x5a6474);
  if (s < 0.5) return c.copy(LOW).lerp(MID, s / 0.5);
  return c.copy(MID).lerp(HIGH, (s - 0.5) / 0.5);
}

function textSprite(text) {
  const cv = document.createElement("canvas"); cv.width = cv.height = 96;
  const g = cv.getContext("2d");
  g.beginPath(); g.arc(48, 48, 44, 0, Math.PI * 2);
  g.fillStyle = "rgba(15,17,21,.85)"; g.fill();
  g.lineWidth = 4; g.strokeStyle = "#7aa2f7"; g.stroke();
  g.fillStyle = "#e9ebee"; g.font = "700 44px system-ui, sans-serif";
  g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(text, 48, 50);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  return new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
}

async function init() {
  const canvas = $("sceneCanvas"), tip = $("sceneTip"), panel = $("scenePanel");
  if (!canvas || !panel) return;
  const res = await fetch("data.json");
  if (!res.ok) throw new Error("data.json " + res.status);
  const json = await res.json();
  const boards = json.boards || {};
  const latest = Object.keys(boards).reverse().find(v => boards[v].models.some(m => !m.synthetic && m.counted > 0)) || "legacy";
  const requested = new URLSearchParams(location.search).get("version");
  const version = requested === "legacy" || Object.hasOwn(boards, requested) ? requested : latest;
  const data = Object.hasOwn(boards, version) ? boards[version] : json;
  const tasks = data.tasks || [];

  const tierScore = (m, tier) => {
    const rates = tasks.filter((t) => t.tier === tier)
      .map((t) => { const c = (m.tasks || {})[t.id] || {}; return isNum(c.rate) ? c.rate : null; })
      .filter(isNum);
    return rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : null;
  };
  const tierAttempts = (m, tier) => { const pt = m.perTier && m.perTier[tier]; return pt && isNum(pt.attempted) ? pt.attempted : 0; };

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100);
  const target = new THREE.Vector3(0, 1.35, 0);
  let theta = 0.72, phi = 1.02, dist = 8.1, tTheta = theta, tPhi = phi, tDist = dist;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let running = false, visible = true;

  scene.add(new THREE.AmbientLight(0x8ea2c9, 0.85));
  const key = new THREE.DirectionalLight(0xffffff, 1.6); key.position.set(4, 7, 3); scene.add(key);
  const rim = new THREE.DirectionalLight(0x7aa2f7, 0.9); rim.position.set(-5, 3, -4); scene.add(rim);

  const floor = new THREE.GridHelper(6.6, 14, 0x39435a, 0x232a3a);
  floor.material.transparent = true; floor.material.opacity = 0.75; scene.add(floor);
  const bounds = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(6.4, 2.7, 3.2)),
    new THREE.LineBasicMaterial({ color: 0x39435a, transparent: true, opacity: 0.6 }));
  bounds.position.set(0, 1.35, 0); scene.add(bounds);

  // Ambient starfield for depth.
  const starPos = new Float32Array(450 * 3);
  for (let i = 0; i < 450; i++) {
    const r = 11 + Math.random() * 7, th = Math.random() * Math.PI * 2, ph = Math.acos(2 * Math.random() - 1);
    starPos[i * 3] = r * Math.sin(ph) * Math.cos(th);
    starPos[i * 3 + 1] = Math.abs(r * Math.cos(ph)) * 0.6 - 1;
    starPos[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th);
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3));
  scene.add(new THREE.Points(starGeo, new THREE.PointsMaterial({ color: 0x8ea2c9, size: 0.06, transparent: true, opacity: 0.55 })));

  const geo = new THREE.SphereGeometry(1, 36, 24);
  const meshes = new Map(); // id -> {mesh, from, to, fromColor, toColor, t, baseR, sprite}
  (data.models || []).forEach((m) => {
    const mat = new THREE.MeshStandardMaterial({ color: 0x5a6474, emissive: 0x111111, roughness: 0.32, metalness: 0.15 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.userData.id = m.id; mesh.position.set(0, 0.3, 0); mesh.scale.setScalar(0.25);
    const sprite = textSprite(""); sprite.scale.setScalar(0.001); sprite.position.y = 0.55; sprite.userData.baseScale = 0; mesh.add(sprite);
    scene.add(mesh);
    meshes.set(m.id, { mesh, from: mesh.position.clone(), to: mesh.position.clone(), t: 1, baseR: 0.25, sprite });
  });

  let tier = "hard", hideSynthetic = true, hovered = null, highlighted = null;

  function place(m) {
    const s = tierScore(m, tier), att = tierAttempts(m, tier);
    const visible = !hideSynthetic || !m.synthetic;
    const entry = meshes.get(m.id); if (!entry) return;
    entry.mesh.visible = visible;
    const x = isNum(s) ? -3.2 + s * 6.4 : -3.2;
    const msList = (data.models || []).filter((o) => isNum(o.medianSolveMs) && (!hideSynthetic || !o.synthetic))
      .map((o) => Math.log10(o.medianSolveMs));
    const lo = Math.min(...msList), hi = Math.max(...msList);
    const y = isNum(m.medianSolveMs) ? 0.35 + ((hi - Math.log10(m.medianSolveMs)) / Math.max(hi - lo, 1e-6)) * 2.2 : 0.35;
    const costs = (data.models || []).filter((o) => isNum(o.costPerCorrect) && o.costPerCorrect > 0)
      .map((o) => Math.log10(o.costPerCorrect));
    const clo = Math.min(...costs), chi = Math.max(...costs);
    // Free/local models sit on a distinct front plane instead of sharing the
    // cheapest paid position; paid models spread by log cost.
    const z = !isNum(m.costPerCorrect) ? 0 : m.costPerCorrect <= 0 ? -1.85 : -1.25 + ((Math.log10(m.costPerCorrect) - clo) / Math.max(chi - clo, 1e-6)) * 2.9;
    // Small deterministic jitter so models sharing a score/speed don't z-fight.
    let h = 0; for (const ch of String(m.id)) h = (h * 31 + ch.charCodeAt(0)) % 997;
    entry.from.copy(entry.mesh.position);
    entry.to.set(x + ((h % 21) - 10) * 0.024, y + (((h >> 3) % 13) - 6) * 0.032, z + (((h >> 5) % 11) - 5) * 0.06);
    entry.baseR = 0.22 + 0.27 * Math.sqrt(Math.min(att, 60) / 60);
    entry.t = reduced ? 1 : 0;
    entry.fromColor = entry.mesh.material.color.clone();
    entry.toColor = scoreColor(s);
    entry.mesh.material.emissive.copy(entry.toColor).multiplyScalar(0.28);
  }

  function refresh() {
    (data.models || []).forEach(place);
    // Rank badges for the current tier's top 3.
    const ranked = (data.models || [])
      .filter((m) => tierAttempts(m, tier) > 0 && isNum(tierScore(m, tier)) && (!hideSynthetic || !m.synthetic))
      .sort((a, b) => tierScore(b, tier) - tierScore(a, tier)).slice(0, 3);
    meshes.forEach((e) => { e.sprite.userData.baseScale = 0; });
    ranked.forEach((m, i) => {
      const e = meshes.get(m.id); if (!e) return;
      // Rebuild texture with the rank; cheap (3 sprites, on tier change only).
      e.mesh.remove(e.sprite);
      const sp = textSprite(String(i + 1)); sp.userData.baseScale = 0.58; sp.position.y = 1.7; // in mesh-local units; un-scaled in tick
      e.mesh.add(sp); e.sprite = sp;
    });
  }

  function resize() {
    const r = canvas.parentElement.getBoundingClientRect();
    if (r.width < 10 || r.height < 10) return;
    renderer.setSize(r.width, r.height, false);
    camera.aspect = r.width / r.height; camera.updateProjectionMatrix();
  }

  const ray = new THREE.Raycaster(), ptr = new THREE.Vector2();
  function pick(e) {
    const r = canvas.getBoundingClientRect();
    ptr.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ptr, camera);
    const hits = ray.intersectObjects([...meshes.values()].map((e) => e.mesh).filter((m) => m.visible));
    return hits.length ? hits[0].object.userData.id : null;
  }
  function showTip(e, id) {
    const m = (data.models || []).find((o) => o.id === id); if (!m || !tip) return;
    const s = tierScore(m, tier);
    tip.innerHTML = "";
    const head = document.createElement("strong"); head.textContent = m.label || m.id;
    const sub = document.createElement("span");
    sub.textContent = fmtPct(s) + " " + tier + " · " + tierAttempts(m, tier) + " attempts · " + fmtDur(m.medianSolveMs) + " median · " + fmtCost(m.costPerCorrect) + " / correct";
    tip.append(head, sub);
    tip.hidden = false;
    const r = canvas.getBoundingClientRect();
    tip.style.left = Math.min(e.clientX - r.left + 14, r.width - 230) + "px";
    tip.style.top = Math.max(e.clientY - r.top - 10, 8) + "px";
    canvas.style.cursor = "pointer";
  }
  canvas.addEventListener("pointermove", (e) => {
    const id = pick(e); hovered = id;
    if (id) showTip(e, id); else { if (tip) tip.hidden = true; canvas.style.cursor = "grab"; }
  });
  canvas.addEventListener("pointerleave", () => { hovered = null; if (tip) tip.hidden = true; });
  canvas.addEventListener("click", (e) => { const id = pick(e); if (id) window.dispatchEvent(new CustomEvent("forseti:select-model", { detail: id })); });

  let dragging = false, lx = 0, ly = 0;
  canvas.style.cursor = "grab";
  canvas.addEventListener("pointerdown", (e) => { dragging = true; lx = e.clientX; ly = e.clientY; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener("pointerup", () => { dragging = false; });
  canvas.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    tTheta -= (e.clientX - lx) * 0.005; tPhi = Math.max(0.45, Math.min(1.45, tPhi - (e.clientY - ly) * 0.004));
    lx = e.clientX; ly = e.clientY;
  });
  canvas.addEventListener("wheel", (e) => { e.preventDefault(); tDist = Math.max(6, Math.min(12, tDist + e.deltaY * 0.004)); }, { passive: false });

  window.addEventListener("forseti:board", (e) => {
    const d = e.detail || {};
    if (d.tier) tier = d.tier;
    if (typeof d.hideSynthetic === "boolean") hideSynthetic = d.hideSynthetic;
    refresh();
  });
  window.addEventListener("forseti:highlight", (e) => { highlighted = e.detail || null; });

  const clock = new THREE.Clock();
  function tick() {
    if (!running) return;
    const dt = Math.min(clock.getDelta(), 0.05);
    if (!dragging && !reduced) tTheta += dt * 0.12;
    theta += (tTheta - theta) * 0.06; phi += (tPhi - phi) * 0.08; dist += (tDist - dist) * 0.08;
    camera.position.set(
      target.x + dist * Math.sin(phi) * Math.sin(theta),
      target.y + dist * Math.cos(phi),
      target.z + dist * Math.sin(phi) * Math.cos(theta));
    camera.lookAt(target);
    meshes.forEach((e) => {
      if (e.t < 1) {
        e.t = Math.min(1, e.t + dt / 0.75);
        const k = e.t < 0.5 ? 4 * e.t ** 3 : 1 - Math.pow(-2 * e.t + 2, 3) / 2;
        e.mesh.position.lerpVectors(e.from, e.to, k);
        e.mesh.material.color.lerpColors(e.fromColor, e.toColor, k);
      }
      const scale = (hovered === e.mesh.userData.id || highlighted === e.mesh.userData.id) ? e.baseR * 1.4 : e.baseR;
      e.mesh.scale.setScalar(e.mesh.scale.x + (scale - e.mesh.scale.x) * 0.18);
      if (e.sprite.userData.baseScale) e.sprite.scale.setScalar(e.sprite.userData.baseScale / e.mesh.scale.x);
    });
    renderer.render(scene, camera);
    requestAnimationFrame(tick);
  }
  function start() { if (!running && visible && !document.hidden) { running = true; clock.getDelta(); requestAnimationFrame(tick); } }
  function stop() { running = false; }

  new IntersectionObserver((es) => { visible = es[0].isIntersecting; visible ? start() : stop(); }).observe(canvas);
  document.addEventListener("visibilitychange", () => document.hidden ? stop() : start());
  window.addEventListener("resize", resize);
  canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); stop(); panel.classList.add("scene-fallback"); const fb = $("sceneFallback"); if (fb) fb.hidden = false; const w = canvas.parentElement; if (w) w.style.display = "none"; });

  resize(); refresh();
  if (reduced) { meshes.forEach((e) => { e.t = 1; e.mesh.position.copy(e.to); e.mesh.material.color.copy(e.toColor); e.mesh.scale.setScalar(e.baseR); if (e.sprite.userData.baseScale) e.sprite.scale.setScalar(e.sprite.userData.baseScale / e.baseR); }); renderer.render(scene, camera); }
  else start();
}

init().catch(() => {
  const panel = $("scenePanel");
  if (panel) { panel.classList.add("scene-fallback"); const fb = $("sceneFallback"); if (fb) fb.hidden = false; const w = $("sceneCanvas"); if (w) w.parentElement.style.display = "none"; }
});
