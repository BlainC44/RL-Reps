// Replay lab, 3D tab: a simple 3D version of the game rebuilt from the replay's
// positions and rotations (three.js, vendored in /vendor/three/). Loaded by
// public/replay-lab.js only when someone opens the 3D tab.
//
// Rocket League's axes are left-handed (x, y along the field, z up); three.js is
// right-handed with y up. Swapping y and z flips handedness, so a position maps
// to (x, z, y) and a rotation quaternion (qx, qy, qz, qw) to (-qx, -qz, -qy, qw).

import * as THREE from '/vendor/three/three.module.js';

const F = { x: 4096, y: 5120, corner: 1152, goalW: 893, goalD: 880, goalH: 642, wallH: 2044 };
const CAR = { l: 118, h: 36, w: 84 };
const BALL_R = 92.75;
// Like the game's default camera: 110° across, 270 behind, 100 up.
const CAM = { dist: 270, height: 100, fov: 110 };

const toV = (x, y, z) => new THREE.Vector3(x, z, y);
const toQ = (q) => new THREE.Quaternion(-q[0], -q[2], -q[1], q[3]);
const yawOf = (q) => Math.atan2(2 * (q[3] * q[2] + q[0] * q[1]), 1 - 2 * (q[1] ** 2 + q[2] ** 2));

// An original panelled ball in the style of the game's: light grey hexagon panels
// (and the 12 pentagons any such ball needs) with dark seams between them. Built
// from a subdivided icosahedron: each corner of it becomes one panel.
function buildBall(R, n = 4) {
  const t = (1 + Math.sqrt(5)) / 2;
  const base = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]]
    .map((v) => new THREE.Vector3(...v).normalize());
  const faces = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  const verts = [];
  const seen = new Map();
  const add = (v) => {
    const k = `${v.x.toFixed(4)},${v.y.toFixed(4)},${v.z.toFixed(4)}`;
    if (!seen.has(k)) { seen.set(k, verts.length); verts.push(v); }
    return seen.get(k);
  };
  const tris = [];
  for (const [a, b, c] of faces) {
    const id = (i, j) => add(new THREE.Vector3().addScaledVector(base[a], (n - i - j) / n).addScaledVector(base[b], i / n).addScaledVector(base[c], j / n).normalize());
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n - i; j++) {
        tris.push([id(i, j), id(i + 1, j), id(i, j + 1)]);
        if (i + j < n - 1) tris.push([id(i + 1, j), id(i + 1, j + 1), id(i, j + 1)]);
      }
    }
  }
  // the corners of each panel: middles of the triangles around its centre point
  const around = verts.map(() => []);
  for (const tr of tris) {
    const c = new THREE.Vector3().add(verts[tr[0]]).add(verts[tr[1]]).add(verts[tr[2]]).normalize();
    for (const k of tr) around[k].push(c);
  }
  const pos = [];
  const col = [];
  const hex = new THREE.Color(0xdde2e9);
  const pent = new THREE.Color(0xa9b2be);
  const up = new THREE.Vector3(0, 1, 0);
  const side = new THREE.Vector3(1, 0, 0);
  verts.forEach((v, k) => {
    const u = new THREE.Vector3().crossVectors(v, Math.abs(v.y) < 0.9 ? up : side).normalize();
    const w = new THREE.Vector3().crossVectors(v, u);
    const ring = around[k]
      .sort((p, q) => Math.atan2(p.dot(w), p.dot(u)) - Math.atan2(q.dot(w), q.dot(u)))
      .map((c) => v.clone().lerp(c, 0.84).normalize().multiplyScalar(R * 1.003));
    const centre = v.clone().multiplyScalar(R * 1.012);
    const color = ring.length === 5 ? pent : hex;
    for (let i = 0; i < ring.length; i++) {
      const p1 = ring[i];
      const p2 = ring[(i + 1) % ring.length];
      pos.push(centre.x, centre.y, centre.z, p1.x, p1.y, p1.z, p2.x, p2.y, p2.z);
      for (let r = 0; r < 3; r++) col.push(color.r, color.g, color.b);
    }
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  // round shading: each point's normal points straight out from the middle
  const nrm = pos.slice();
  for (let i = 0; i < nrm.length; i += 3) {
    const l = Math.hypot(nrm[i], nrm[i + 1], nrm[i + 2]) || 1;
    nrm[i] /= l; nrm[i + 1] /= l; nrm[i + 2] /= l;
  }
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  const group = new THREE.Group();
  group.add(
    new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.15, emissive: 0x1b2028 })),
    new THREE.Mesh(new THREE.SphereGeometry(R * 0.998, 32, 20), new THREE.MeshStandardMaterial({ color: 0x252b33, roughness: 0.7 })),
  );
  return group;
}

export function createScene(container, { teamColors }) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.domElement.className = 'rl-3d-canvas';
  const labels = document.createElement('div');
  labels.className = 'rl-3d-labels';
  container.append(renderer.domElement, labels);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b1016);
  scene.fog = new THREE.Fog(0x0b1016, 9000, 22000);
  const camera = new THREE.PerspectiveCamera(70, 16 / 9, 10, 40000);
  scene.add(new THREE.HemisphereLight(0xdde8ff, 0x2a3328, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.4);
  sun.position.set(2000, 6000, -1500);
  scene.add(sun);
  const fill = new THREE.DirectionalLight(0xbcd4ff, 0.6);
  fill.position.set(-3000, 2500, 4000);
  scene.add(fill);

  // ----- arena -----
  const outline = [[-F.x, -F.y + F.corner], [-F.x + F.corner, -F.y], [F.x - F.corner, -F.y], [F.x, -F.y + F.corner], [F.x, F.y - F.corner], [F.x - F.corner, F.y], [-F.x + F.corner, F.y], [-F.x, F.y - F.corner]];
  const wallMat = new THREE.MeshBasicMaterial({ color: 0x9fb8d8, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false });
  const edge = new THREE.LineBasicMaterial({ color: 0x8fa6c4, transparent: true, opacity: 0.45 });
  for (let i = 0; i < outline.length; i++) {
    const [ax, ay] = outline[i];
    const [bx, by] = outline[(i + 1) % outline.length];
    const isBack = Math.abs(ay) === F.y && Math.abs(by) === F.y;
    // back walls have the goal mouth cut out
    const pieces = isBack ? [[ax, Math.sign(bx - ax) * -F.goalW], [Math.sign(bx - ax) * F.goalW, bx]] : [[ax, bx]];
    for (const [x1, x2] of pieces) wallQuad([x1, ay], [x2, by], 0, F.wallH);
    if (isBack) wallQuad([-F.goalW, ay], [F.goalW, by], F.goalH, F.wallH);
  }
  scene.add(floor());
  for (const [team, s] of [[0, -1], [1, 1]]) goal(team, s);

  function wallQuad([x1, y1], [x2, y2], z1, z2) {
    const g = new THREE.BufferGeometry().setFromPoints([toV(x1, y1, z1), toV(x2, y2, z1), toV(x2, y2, z2), toV(x1, y1, z2)]);
    g.setIndex([0, 1, 2, 0, 2, 3]);
    scene.add(new THREE.Mesh(g, wallMat));
    scene.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints([toV(x1, y1, z1), toV(x2, y2, z1), toV(x1, y1, z2), toV(x2, y2, z2)]), edge));
  }

  function goal(team, s) {
    const color = new THREE.Color(teamColors[team]);
    const box = new THREE.Mesh(new THREE.BoxGeometry(F.goalW * 2, F.goalH, F.goalD),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false }));
    box.position.copy(toV(0, s * (F.y + F.goalD / 2), F.goalH / 2));
    scene.add(box);
    const frame = new THREE.LineSegments(new THREE.EdgesGeometry(box.geometry), new THREE.LineBasicMaterial({ color }));
    frame.position.copy(box.position);
    scene.add(frame);
  }

  function floor() {
    const c = document.createElement('canvas');
    c.width = 820;
    c.height = 1024;
    const g = c.getContext('2d');
    const sx = c.width / (2 * F.x);
    const sy = c.height / (2 * F.y);
    const P = (x, y) => [(x + F.x) * sx, (F.y - y) * sy];
    const grad = g.createLinearGradient(0, 0, 0, c.height);
    grad.addColorStop(0, '#5a3a1e');
    grad.addColorStop(0.5, '#2a4a30');
    grad.addColorStop(1, '#1e3d5a');
    g.fillStyle = grad;
    g.fillRect(0, 0, c.width, c.height);
    g.strokeStyle = 'rgba(255,255,255,.55)';
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(...P(-F.x, 0));
    g.lineTo(...P(F.x, 0));
    g.stroke();
    g.beginPath();
    g.arc(...P(0, 0), 1000 * sx, 0, Math.PI * 2);
    g.stroke();
    for (const s of [-1, 1]) g.strokeRect(P(-1800, s * F.y)[0], Math.min(P(0, s * F.y)[1], P(0, s * (F.y - 1400))[1]), 3600 * sx, 1400 * sy);
    g.fillStyle = 'rgba(255,214,80,.9)';
    for (const [x, y] of [[3072, -4096], [-3072, -4096], [3584, 0], [-3584, 0], [3072, 4096], [-3072, 4096]]) { g.beginPath(); g.arc(...P(x, y), 150 * sx, 0, Math.PI * 2); g.fill(); }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    const shape = new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, -y)));
    const geo = new THREE.ShapeGeometry(shape);
    // UVs from field position
    const pos = geo.attributes.position;
    const uv = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      uv[i * 2] = (pos.getX(i) + F.x) / (2 * F.x);
      uv[i * 2 + 1] = (F.y - pos.getY(i)) / (2 * F.y); // the shape holds -y; the picture's top is the orange end
    }
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.rotateX(-Math.PI / 2); // (x, -y) in the shape lands on world (x, 0, y) = field (x, y)
    const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ map: tex }));
    return mesh;
  }

  // ----- ball and cars -----
  const ball = buildBall(BALL_R);
  scene.add(ball);
  let ballLast = null;
  const shadowMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35, depthWrite: false });
  const ballShadow = new THREE.Mesh(new THREE.CircleGeometry(BALL_R, 24).rotateX(-Math.PI / 2), shadowMat);
  scene.add(ballShadow);

  const cars = [];
  // An original low-poly sports car (not a game model), sized to the Octane
  // hitbox: 118 long, 84 wide, 36 tall. Local axes: +x forward, +y up, z across.
  // The car's origin sits on the ground under the middle of its wheelbase.
  const carParts = buildCarParts();
  const teamPaint = [
    { body: 0x1e6fe0, accent: 0x9fd0ff, flame: 0x7cc4ff },
    { body: 0xf26a12, accent: 0xffd08a, flame: 0xffb347 },
  ];

  function buildCarParts() {
    const extrude = (pts, depth, bevel) => {
      const shape = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
      const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 4 });
      g.translate(0, 0, -depth / 2);
      g.computeVertexNormals();
      return g;
    };
    // side profile of the lower body: low wedge nose, rising hood, flat rear deck
    const body = extrude([[-57, 9], [50, 9], [61, 13], [62, 19], [40, 25], [18, 30], [-38, 33], [-58, 33], [-61, 26], [-60, 13]], CAR.w - 8, 4);
    // glass cabin, set back like a sports car, narrower than the body
    const glass = extrude([[-40, 32], [14, 31], [-6, 47], [-30, 49], [-44, 37]], CAR.w - 24, 3);
    // roof panel in team paint over the glass
    const roof = new THREE.BoxGeometry(22, 2.5, CAR.w - 30);
    roof.translate(-18, 49.5, 0);
    // side stripe
    const stripe = new THREE.BoxGeometry(84, 3.5, CAR.w + 0.6);
    stripe.translate(-4, 22, 0);
    // rear wing on two posts
    const wing = new THREE.BoxGeometry(12, 2.5, CAR.w - 6);
    wing.translate(-56, 45, 0);
    const posts = [-1, 1].map((sd) => { const g = new THREE.BoxGeometry(4, 11, 3); g.translate(-53, 38, sd * 22); return g; });
    // lights
    const head = [-1, 1].map((sd) => { const g = new THREE.BoxGeometry(3, 3.5, 14); g.translate(60.5, 17, sd * 26); return g; });
    const tail = [-1, 1].map((sd) => { const g = new THREE.BoxGeometry(3, 4, 18); g.translate(-62, 27, sd * 24); return g; });
    const exhaust = new THREE.CylinderGeometry(6, 7, 6, 12).rotateZ(Math.PI / 2).translate(-63, 20, 0);
    // wheels: tyre + rim with spokes, so turning is visible
    const wheel = (r, w) => {
      const tyre = new THREE.CylinderGeometry(r, r, w, 18).rotateX(Math.PI / 2);
      const rim = new THREE.CylinderGeometry(r * 0.62, r * 0.62, w + 0.8, 12).rotateX(Math.PI / 2);
      const spokes = [0, 1, 2].map((i) => new THREE.BoxGeometry(r * 1.15, r * 0.16, w + 1.2).rotateZ((i * Math.PI) / 3));
      return { tyre, rim, spokes, r };
    };
    return { body, glass, roof, stripe, wing, posts, head, tail, exhaust, front: wheel(12.5, 11), rear: wheel(15, 13) };
  }

  const glassMat = new THREE.MeshStandardMaterial({ color: 0x0c1118, metalness: 0.6, roughness: 0.15 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x14171c, roughness: 0.8 });
  const tyreMat = new THREE.MeshStandardMaterial({ color: 0x0d0e10, roughness: 0.95 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0xc9ced6, metalness: 0.8, roughness: 0.3 });
  const headMat = new THREE.MeshBasicMaterial({ color: 0xfff6d8 });
  const tailMat = new THREE.MeshBasicMaterial({ color: 0xff2a3a });

  function makeCar(team) {
    const P = carParts;
    const colors = teamPaint[team] || teamPaint[0];
    const paint = new THREE.MeshStandardMaterial({ color: colors.body, metalness: 0.35, roughness: 0.35 });
    const accent = new THREE.MeshStandardMaterial({ color: colors.accent, metalness: 0.2, roughness: 0.4 });
    const group = new THREE.Group();
    group.add(new THREE.Mesh(P.body, paint), new THREE.Mesh(P.glass, glassMat), new THREE.Mesh(P.roof, paint),
      new THREE.Mesh(P.stripe, accent), new THREE.Mesh(P.wing, accent), new THREE.Mesh(P.exhaust, darkMat),
      ...P.posts.map((g) => new THREE.Mesh(g, darkMat)), ...P.head.map((g) => new THREE.Mesh(g, headMat)), ...P.tail.map((g) => new THREE.Mesh(g, tailMat)));
    const wheels = [];
    for (const [w, x] of [[P.front, 36], [P.rear, -38]]) {
      for (const sd of [-1, 1]) {
        const hub = new THREE.Group();
        hub.add(new THREE.Mesh(w.tyre, tyreMat), new THREE.Mesh(w.rim, rimMat), ...w.spokes.map((g) => new THREE.Mesh(g, darkMat)));
        hub.position.set(x, w.r, sd * (CAR.w / 2 - 3));
        hub.userData.r = w.r;
        group.add(hub);
        wheels.push(hub);
      }
    }
    // boost: a bright core inside a softer team-coloured flame
    const flame = new THREE.Group();
    const outer = new THREE.Mesh(new THREE.ConeGeometry(11, 70, 12, 1, true), new THREE.MeshBasicMaterial({ color: colors.flame, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
    const core = new THREE.Mesh(new THREE.ConeGeometry(5, 40, 10), new THREE.MeshBasicMaterial({ color: 0xfff3d0, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending }));
    outer.rotation.z = core.rotation.z = Math.PI / 2;
    outer.position.x = -35;
    core.position.x = -20;
    flame.add(outer, core);
    flame.position.set(-64, 20, 0);
    group.add(flame);
    const shadow = new THREE.Mesh(new THREE.PlaneGeometry(CAR.l + 10, CAR.w).rotateX(-Math.PI / 2), shadowMat);
    scene.add(group, shadow);
    const label = document.createElement('div');
    label.className = 'rl-3d-label';
    label.innerHTML = '<span class="n"></span><span class="b"><i></i></span>';
    labels.append(label);
    return { group, flame, outer, wheels, shadow, label, last: null, name: label.querySelector('.n'), bar: label.querySelector('i') };
  }

  // Wheels roll with the distance the car moved along its nose (not while flying).
  const fwd = new THREE.Vector3();
  function spinWheels(m, pos, grounded) {
    if (m.last && grounded) {
      fwd.set(1, 0, 0).applyQuaternion(m.group.quaternion);
      const d = pos.clone().sub(m.last);
      if (d.length() < 400) {
        const along = d.dot(fwd);
        for (const w of m.wheels) w.rotation.z -= along / w.userData.r;
      }
    }
    m.last = pos.clone();
  }

  // ----- camera -----
  const camPos = new THREE.Vector3(0, 3000, -9000);
  const camLook = new THREE.Vector3();
  let lastRender = performance.now();
  let width = 1;
  let height = 1;

  function resize(w, h) {
    width = Math.max(1, w);
    height = Math.max(1, h);
    renderer.setSize(width, height, false);
    renderer.domElement.style.width = `${width}px`;
    renderer.domElement.style.height = `${height}px`;
    camera.aspect = width / height;
    // the game's field of view is across the screen; three.js wants it up and down
    camera.fov = (2 * Math.atan(Math.tan((CAM.fov * Math.PI) / 360) / camera.aspect) * 180) / Math.PI;
    camera.updateProjectionMatrix();
  }

  // frame: { ball: {x,y,z} | null, cars: [{ s: {x,y,z,q,boost} | null, team, name, isMe }] }
  // cam: { mode: 'ball' | 'car' | 'free', follow: player index | null, orbit: [yaw°, pitch°, distance] }
  function render(frame, cam, { snap = false } = {}) {
    while (cars.length < frame.cars.length) cars.push(makeCar(frame.cars[cars.length].team));
    if (frame.ball) {
      ball.visible = ballShadow.visible = true;
      const bp = toV(frame.ball.x, frame.ball.y, frame.ball.z);
      // roll: turn about the axis across the direction of travel, by distance ÷ radius
      if (ballLast) {
        const d = bp.clone().sub(ballLast);
        const dist = d.length();
        if (dist > 0.5 && dist < 600) {
          const axis = new THREE.Vector3(0, 1, 0).cross(d).normalize();
          if (axis.lengthSq() > 0.5) ball.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(axis, dist / BALL_R));
        }
      }
      ballLast = bp;
      ball.position.copy(bp);
      ballShadow.position.copy(toV(frame.ball.x, frame.ball.y, 2));
    } else ball.visible = ballShadow.visible = false;

    frame.cars.forEach((c, i) => {
      const m = cars[i];
      const on = Boolean(c.s);
      m.group.visible = m.shadow.visible = on;
      if (!on) { m.label.style.display = 'none'; return; }
      m.group.position.copy(toV(c.s.x, c.s.y, c.s.z - 17));
      m.group.quaternion.copy(toQ(c.s.q));
      spinWheels(m, m.group.position, c.s.z < 60 || Math.abs(c.s.x) > 3900 || Math.abs(c.s.y) > 4900 || c.s.z > 1950);
      m.flame.visible = c.s.boost >= 256;
      if (m.flame.visible) m.outer.scale.set(1, 0.85 + Math.random() * 0.3, 1);
      m.shadow.position.copy(toV(c.s.x, c.s.y, 1));
      m.shadow.rotation.y = -yawOf(c.s.q); // field heading (cos, sin) is world (cos, 0, sin)
      m.name.textContent = c.name;
      m.bar.style.width = `${Math.round((c.s.boost % 256) / 2.55)}%`;
      m.label.classList.toggle('me', Boolean(c.isMe));
      m.label.dataset.team = String(c.team);
    });

    // where the camera wants to be
    const want = new THREE.Vector3();
    const look = new THREE.Vector3();
    const target = cam.follow != null ? frame.cars[cam.follow] : null;
    if (cam.mode !== 'free' && target && target.s) {
      const car = toV(target.s.x, target.s.y, target.s.z);
      let dir;
      if (cam.mode === 'ball' && frame.ball) {
        dir = toV(frame.ball.x - target.s.x, frame.ball.y - target.s.y, 0);
      } else {
        const yaw = yawOf(target.s.q);
        dir = toV(Math.cos(yaw), Math.sin(yaw), 0);
      }
      if (dir.lengthSq() < 1) dir.set(0, 0, 1);
      dir.normalize();
      want.copy(car).addScaledVector(dir, -CAM.dist).add(new THREE.Vector3(0, CAM.height, 0));
      if (want.y < 40) want.y = 40;
      if (cam.mode === 'ball' && frame.ball) look.copy(toV(frame.ball.x, frame.ball.y, frame.ball.z)).lerp(car, 0.15);
      else look.copy(car).addScaledVector(dir, 600).add(new THREE.Vector3(0, 60, 0));
    } else {
      const [yaw, pitch, dist] = cam.orbit || [-90, 35, 9000];
      const yr = (yaw * Math.PI) / 180;
      const pr = (pitch * Math.PI) / 180;
      // Zoomed out it circles the middle of the field; zoomed in, the ball.
      const near = Math.min(1, Math.max(0, (6000 - dist) / 4500));
      look.set(0, 300, 0);
      if (frame.ball && near > 0) look.lerp(toV(frame.ball.x, frame.ball.y, frame.ball.z), near);
      want.set(look.x + Math.cos(pr) * Math.cos(yr) * dist, look.y + Math.sin(pr) * dist, look.z + Math.cos(pr) * Math.sin(yr) * dist);
    }
    // Ease towards the target at the same speed whatever the frame rate, so the
    // camera glides instead of stepping.
    const nowMs = performance.now();
    const dt = Math.min(0.1, Math.max(0, (nowMs - lastRender) / 1000));
    lastRender = nowMs;
    if (snap || cam.mode === 'free') {
      camPos.copy(want);
      camLook.copy(look);
    } else {
      camPos.lerp(want, 1 - Math.exp(-dt * 10));
      camLook.lerp(look, 1 - Math.exp(-dt * 14));
    }
    camera.position.copy(camPos);
    camera.lookAt(camLook);
    renderer.render(scene, camera);

    // name tags follow the cars on screen
    const v = new THREE.Vector3();
    frame.cars.forEach((c, i) => {
      const m = cars[i];
      if (!c.s) return;
      v.copy(m.group.position).add(new THREE.Vector3(0, 110, 0)).project(camera);
      const behind = v.z > 1;
      const sx = (v.x * 0.5 + 0.5) * width;
      const sy = (-v.y * 0.5 + 0.5) * height;
      const show = !behind && sx > -40 && sx < width + 40 && sy > -20 && sy < height + 20 && !(cam.mode !== 'free' && i === cam.follow);
      m.label.style.display = show ? '' : 'none';
      if (show) m.label.style.transform = `translate(${sx}px, ${sy}px) translate(-50%, -100%)`;
    });
  }

  function dispose() {
    renderer.dispose();
    renderer.domElement.remove();
    labels.remove();
  }

  return { resize, render, dispose };
}
