// 黏土玩具列车（学习地图用）：机车 + 季节货运敞车 + 客车厢
// 全部零件用圆角几何（倒角盒 / 车削轮廓 / 拱顶），贴合沙盘的黏土微缩风格。
// 模型坐标系：+Z 为前进方向，y=0 为轨面（车轮底部），车轮中心落在 x = ±1.6 的两股铁轨上。
// 由 map.js 注入材质与基础几何（kit），本模块只在被调用时触碰 THREE。
let boxCache = new Map();

const RAIL_X = 1.6; // 轨距一半：车轮中心
const DRIVER_R = 1.35;
const COASTER_R = 1.15;
const CHARCOAL = 0x3a3f46;
const BRASS = 0xd9a441;
const CREAM = 0xf6e8cc;
const WHITE = 0xfffaf0;
const RED = 0xc9664a;
const STEEL = 0xb9b2a6;
const WOOD = [0xb98a5e, 0xc99a6a, 0xb0804f];
const WOOD_DARK = 0x8a6242;

function roundedRect(w, h, r) {
  const s = new THREE.Shape();
  const x = -w / 2;
  const y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

// 圆角盒：倒角半径 r，最终尺寸 w×h×d，几何中心在原点（同尺寸复用缓存）
function rboxGeo(w, h, d, r) {
  const rr = Math.min(r, w / 2 - 0.01, h / 2 - 0.01, d / 2 - 0.01);
  const key = [w, h, d, rr].join('|');
  if (boxCache.has(key)) return boxCache.get(key);
  const depth = Math.max(0.01, d - 2 * rr);
  const geo = new THREE.ExtrudeGeometry(roundedRect(w - 2 * rr, h - 2 * rr, Math.max(0.01, rr * 0.55)), {
    depth, bevelEnabled: true, bevelSize: rr, bevelThickness: rr, bevelSegments: 3, curveSegments: 6
  });
  geo.translate(0, 0, -depth / 2);
  boxCache.set(key, geo);
  return geo;
}

// 车削轮廓（y 向为轴）：points 为 [半径, 高度] 数组
function latheGeo(points, segments = 28) {
  const key = 'lathe|' + points.map((p) => p.join(',')).join(';');
  if (boxCache.has(key)) return boxCache.get(key);
  const geo = new THREE.LatheGeometry(points.map(([r, y]) => new THREE.Vector2(r, y)), segments);
  boxCache.set(key, geo);
  return geo;
}

// 半圆柱拱顶：轴向沿 z，开口朝下
function barrelGeo(radius, length, key) {
  const k = 'barrel|' + key;
  if (boxCache.has(k)) return boxCache.get(k);
  const geo = new THREE.CylinderGeometry(radius, radius, length, 28, 1, false, 0, Math.PI);
  geo.rotateZ(Math.PI / 2); // 轴向 y → x
  geo.rotateY(Math.PI / 2); // 轴向 x → z；半圆开口朝下
  boxCache.set(k, geo);
  return geo;
}

// 排障器：侧视三角（底边在后、斜面朝前）沿宽度方向拉伸，倒角成黏土楔形
function pilotGeo(width, height, depth) {
  const k = 'pilot|' + [width, height, depth].join('|');
  if (boxCache.has(k)) return boxCache.get(k);
  const s = new THREE.Shape();
  s.moveTo(-depth / 2, 0);
  s.lineTo(depth / 2, 0);
  s.lineTo(-depth / 2, height); // 竖直边在后（贴缓冲梁），斜面从前下升到后上
  s.closePath();
  const geo = new THREE.ExtrudeGeometry(s, { depth: width - 0.5, bevelEnabled: true, bevelSize: 0.25, bevelThickness: 0.25, bevelSegments: 2 });
  // 拉伸方向 z → 车体宽度方向 x；形状的 x → z（+z 为车头前方）
  geo.rotateY(-Math.PI / 2);
  geo.computeBoundingBox();
  geo.translate(-(geo.boundingBox.min.x + geo.boundingBox.max.x) / 2, 0, 0);
  boxCache.set(k, geo);
  return geo;
}

export function buildClayTrain(season, K) {
  const group = new THREE.Group();
  const clay = K.clay;
  const mat = {
    body: clay(season.train, { rough: 0.55 }),
    bodyDark: clay(season.train, { rough: 0.7 }),
    cream: clay(CREAM, { rough: 0.75 }),
    white: clay(WHITE, { rough: 0.7 }),
    charcoal: clay(CHARCOAL, { rough: 0.7 }),
    soot: clay(0x2b2f35, { rough: 0.85 }),
    brass: clay(BRASS, { rough: 0.4 }),
    steel: clay(STEEL, { rough: 0.5 }),
    red: clay(RED, { rough: 0.7 }),
    wood: WOOD.map((c) => clay(c, { rough: 0.95 })),
    woodDark: clay(WOOD_DARK, { rough: 0.95 }),
    lamp: clay(0xffe49a, { rough: 0.35, emissive: 0xffb840, emissiveIntensity: season.frozen ? 1.3 : 0.7 }),
    glass: clay(0x35506a, { rough: 0.25, emissive: 0xffc46a, emissiveIntensity: season.frozen ? 0.75 : 0.4 }),
    pumpkin: clay(0xe98a3b, { rough: 0.9 }),
    pumpkinDark: clay(0xdd7a2c, { rough: 0.9 }),
    stem: clay(0x6f8f4f, { rough: 1 }),
    stemGreen: clay(0x79b356, { rough: 1 }),
    hay: clay(0xe3c268, { rough: 1 })
  };

  const add = (geo, material, x, y, z, opt = {}) => {
    const mesh = new THREE.Mesh(geo, material);
    mesh.position.set(x, y, z);
    if (opt.rx) mesh.rotation.x = opt.rx;
    if (opt.ry) mesh.rotation.y = opt.ry;
    if (opt.rz) mesh.rotation.z = opt.rz;
    if (opt.sx || opt.sy || opt.sz) mesh.scale.set(opt.sx || 1, opt.sy || 1, opt.sz || 1);
    mesh.castShadow = opt.cast !== false;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };
  const box = (material, w, h, d, x, y, z, r = 0.2, opt = {}) => add(rboxGeo(w, h, d, r), material, x, y, z, opt);
  // 轴向沿 z 的圆柱
  const cylZ = (material, r, len, x, y, z, seg = 24) => {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, seg), material);
    mesh.rotation.x = Math.PI / 2;
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };
  // 轴向沿 z 的圆环（箍 / 窗框）
  const ringZ = (material, r, tube, x, y, z) => {
    const mesh = new THREE.Mesh(new THREE.TorusGeometry(r, tube, 10, 32), material);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    group.add(mesh);
    return mesh;
  };
  const sphere = (material, r, x, y, z, sx = 1, sy = 1, sz = 1) => add(K.U_SPHERE, material, x, y, z, { sx: r * sx, sy: r * sy, sz: r * sz });

  // 辐条车轮：轮胎 + 奶油轮辋 + 辐条 + 黄铜轮毂 + 曲柄销
  const wheelGeo = {
    spoke: new THREE.CylinderGeometry(1, 1, 1, 6),
    hub: new THREE.CylinderGeometry(1, 1, 1, 16),
    pin: new THREE.CylinderGeometry(1, 1, 1, 10)
  };
  const wheelParts = new Map();
  function makeWheel(r, width, spokes) {
    const ck = r + '|' + spokes;
    if (!wheelParts.has(ck)) {
      wheelParts.set(ck, {
        tire: new THREE.TorusGeometry(r * 0.82, r * 0.18, 10, 28), // 环形轮辋，外缘 = r
        rim: new THREE.TorusGeometry(r * 0.82, r * 0.06, 6, 28)
      });
    }
    const parts = wheelParts.get(ck);
    const g = new THREE.Group();
    const tire = new THREE.Mesh(parts.tire, mat.charcoal);
    tire.rotation.y = Math.PI / 2; // 轮轴沿 x
    for (const side of [-1, 1]) {
      const rim = new THREE.Mesh(parts.rim, mat.cream); // 车面两侧的奶油细环
      rim.rotation.y = Math.PI / 2;
      rim.position.x = side * r * 0.15;
      g.add(rim);
    }
    const hub = new THREE.Mesh(wheelGeo.hub, mat.brass);
    hub.scale.set(r * 0.27, width * 1.12, r * 0.27);
    hub.rotation.z = Math.PI / 2;
    g.add(tire, hub);
    for (let i = 0; i < spokes; i += 1) {
      const sp = new THREE.Mesh(wheelGeo.spoke, mat.cream);
      sp.scale.set(r * 0.075, r * 1.42, r * 0.075); // 从轮毂伸到轮辋内缘
      sp.rotation.x = (i / spokes) * Math.PI * 2;
      g.add(sp);
    }
    const pin = new THREE.Mesh(wheelGeo.pin, mat.brass);
    pin.scale.set(r * 0.11, width * 1.3, r * 0.11);
    pin.rotation.z = Math.PI / 2;
    pin.position.y = r * 0.38;
    g.add(pin);
    g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    return g;
  }

  // 车钩：中心杆 + 挂环
  function coupler(z, dir) {
    cylZ(mat.charcoal, 0.17, 1.3, 0, 2.2, z + dir * 0.5, 10);
    const hook = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.09, 8, 18), mat.steel);
    hook.position.set(0, 2.2, z + dir * 1.15);
    group.add(hook);
  }

  /* ================= 机车（车头朝 +Z） ================= */
  const axles = [3.8, 0.8, -2.4];

  // 底架 + 前后缓冲梁与缓冲器
  box(mat.charcoal, 4.6, 0.9, 13.0, 0, 2.3, -0.2, 0.2);
  box(mat.red, 5.8, 1.35, 0.8, 0, 2.2, 6.6, 0.22);
  for (const sx of [-1, 1]) {
    cylZ(mat.charcoal, 0.42, 0.8, sx * 1.9, 2.2, 7.3, 16);
    sphere(mat.steel, 0.42, sx * 1.9, 2.2, 7.72, 1, 1, 0.45);
  }
  box(mat.red, 5.8, 1.1, 0.7, 0, 2.2, -6.9, 0.2);
  coupler(-7.0, -1);

  // 锅炉：漆色锅身 + 烟箱 + 烟箱门（带手柄）+ 黄铜箍
  cylZ(mat.body, 1.95, 6.1, 0, 4.8, 1.55, 32);
  cylZ(mat.soot, 2.0, 1.9, 0, 4.8, 5.55, 32);
  cylZ(mat.charcoal, 1.7, 0.3, 0, 4.8, 6.62, 32);
  sphere(mat.brass, 0.3, 0, 4.8, 6.82);
  ringZ(mat.brass, 2.0, 0.1, 0, 4.8, 0.3);
  ringZ(mat.brass, 2.0, 0.1, 0, 4.8, 3.3);
  for (const sx of [-1, 1]) box(mat.steel, 0.2, 0.9, 0.25, sx * 1.25, 4.8, 6.76, 0.06);

  // 走板 + 扶手（细管 + 支柱）
  for (const sx of [-1, 1]) {
    box(mat.cream, 0.9, 0.16, 9.4, sx * 2.3, 2.84, 1.2, 0.06);
    cylZ(mat.steel, 0.07, 6.8, sx * 1.9, 6.2, 1.6, 8);
    for (const z of [-1.0, 1.6, 4.2]) {
      const st = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.42, 6), mat.steel);
      st.position.set(sx * 1.82, 6.0, z);
      group.add(st);
    }
    // 蒸汽缸（黄铜端盖）
    cylZ(mat.charcoal, 0.62, 1.5, sx * 2.35, 2.0, 5.1, 18);
    cylZ(mat.brass, 0.45, 0.22, sx * 2.35, 2.0, 5.95, 16);
  }

  // 蒸汽包（黄铜车削）+ 砂包（漆色）+ 铜铃
  add(latheGeo([[0.9, 0], [1.02, 0.2], [0.98, 0.55], [0.75, 0.95], [0.4, 1.2], [0, 1.32]]), mat.brass, 0, 6.55, 1.0);
  add(latheGeo([[0.7, 0], [0.78, 0.15], [0.7, 0.5], [0.4, 0.75], [0, 0.85]]), mat.body, 0, 6.6, -0.8);
  box(mat.charcoal, 0.5, 0.4, 0.22, 0, 6.8, 3.3, 0.06);
  add(latheGeo([[0.3, 0], [0.32, 0.08], [0.22, 0.3], [0, 0.4]]), mat.brass, 0, 6.95, 3.3, { sx: 1, sy: 1, sz: 1 });

  // 烟囱：喇叭口车削轮廓 + 黄铜座圈
  add(latheGeo([[0.7, 0], [0.56, 0.25], [0.52, 1.4], [0.92, 1.65], [0.98, 1.9], [0.82, 2.05], [0.6, 2.0], [0.52, 1.85]]), mat.charcoal, 0, 6.55, 4.6);
  const collar = new THREE.Mesh(new THREE.TorusGeometry(0.58, 0.08, 8, 24), mat.brass);
  collar.rotation.x = Math.PI / 2;
  collar.position.set(0, 6.8, 4.6);
  group.add(collar);

  // 车头灯：黄铜灯壳 + 暖光镜片 + 支架
  box(mat.brass, 1.3, 1.3, 1.1, 0, 7.35, 6.3, 0.3);
  cylZ(mat.lamp, 0.48, 0.1, 0, 7.35, 6.9, 20);
  box(mat.charcoal, 0.4, 0.5, 0.4, 0, 6.75, 6.3, 0.08);

  // 驾驶室：漆色圆角车厢 + 拱顶 + 侧窗 / 车门 / 前瞭望窗 / 后窗 + 脚踏
  box(mat.body, 5.6, 4.6, 4.8, 0, 5.05, -4.0, 0.35);
  const cabRoof = add(barrelGeo(3.0, 5.6, 'cab'), mat.cream, 0, 7.35, -4.0, { sy: 0.4 });
  cabRoof.castShadow = true;
  box(mat.cream, 5.9, 0.22, 5.7, 0, 7.36, -4.0, 0.08);
  for (const sx of [-1, 1]) {
    box(mat.white, 0.16, 2.1, 2.7, sx * 2.84, 5.95, -3.7, 0.08);
    box(mat.glass, 0.22, 1.7, 2.3, sx * 2.86, 5.95, -3.7, 0.08);
    box(mat.bodyDark, 0.14, 3.4, 1.2, sx * 2.83, 4.6, -5.6, 0.06);
    sphere(mat.brass, 0.12, sx * 2.95, 4.5, -5.2);
    box(mat.charcoal, 1.0, 0.2, 1.0, sx * 2.9, 1.3, -5.6, 0.06);
    // 前瞭望圆窗
    ringZ(mat.white, 0.62, 0.1, sx * 1.45, 6.05, -1.6);
    cylZ(mat.glass, 0.56, 0.1, sx * 1.45, 6.05, -1.6, 20);
  }
  box(mat.white, 1.9, 1.4, 0.16, 0, 6.0, -6.42, 0.08);
  box(mat.glass, 1.5, 1.0, 0.22, 0, 6.0, -6.44, 0.08);

  // 排障器：黏土楔形 + 顶边黄铜条
  const pilot = add(pilotGeo(5.0, 1.5, 1.5), mat.charcoal, 0, 0.2, 7.85);
  pilot.castShadow = true;
  // 斜面上的四道黄铜栅条
  for (const sx of [-1.5, -0.5, 0.5, 1.5]) {
    // 栅条贴在斜面上，沿斜面法线 (0, 0.707, 0.707) 抬出半个厚度
    const slat = add(rboxGeo(0.2, 0.22, 1.9, 0.08), mat.brass, sx, 0.95 + 0.1, 7.85 + 0.1, { rx: Math.PI / 4 });
    slat.castShadow = false;
  }
  box(mat.brass, 4.9, 0.2, 0.3, 0, 1.78, 7.2, 0.08);

  // 动轮 ×3 对 + 两侧连杆（连杆随曲柄销平移，由 map.js 的动画驱动）
  const drivers = [];
  for (const z of axles) {
    for (const sx of [-1, 1]) {
      const w = makeWheel(DRIVER_R, 0.72, 8);
      w.position.set(sx * RAIL_X, DRIVER_R, z);
      group.add(w);
      drivers.push(w);
    }
  }
  const rods = [];
  for (const sx of [-1, 1]) {
    const rod = new THREE.Group();
    const bar = new THREE.Mesh(rboxGeo(0.22, 0.5, 6.6, 0.1), mat.steel);
    rod.add(bar);
    for (const z of axles) {
      const boss = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.32, 12), mat.brass);
      boss.rotation.z = Math.PI / 2;
      boss.position.z = z - 0.7;
      rod.add(boss);
    }
    rod.position.set(sx * 2.42, DRIVER_R, 0.7); // 连杆挂在轮子外侧，不与底架干涉
    rod.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    group.add(rod);
    rods.push(rod);
  }

  /* ================= 货运敞车（木板拼接，装季节货物） ================= */
  const coasters = [];
  const WZ = -12.3;
  box(mat.charcoal, 5.2, 0.6, 9.0, 0, 1.95, WZ, 0.18);
  box(mat.wood[0], 5.0, 0.3, 8.6, 0, 2.4, WZ, 0.08);
  coupler(WZ - 4.5, -1);
  for (const sx of [-1, 1]) {
    for (let k = 0; k < 3; k += 1) box(mat.wood[k % 3], 0.36, 0.72, 8.6, sx * 2.45, 2.95 + k * 0.78, WZ, 0.1);
    for (const sz of [-1, 1]) box(mat.woodDark, 0.5, 2.9, 0.5, sx * 2.55, 3.85, WZ + sz * 4.25, 0.12);
  }
  for (const sz of [-1, 1]) {
    for (let k = 0; k < 3; k += 1) box(mat.wood[(k + 1) % 3], 5.0, 0.72, 0.36, 0, 2.95 + k * 0.78, WZ + sz * 4.3, 0.1);
  }
  // 季节货物
  const miniPumpkin = (x, y, z, s) => {
    sphere(mat.pumpkin, s, x, y + s * 0.72, z, 1, 0.78, 1);
    for (let k = 0; k < 6; k += 1) {
      const th = (k / 6) * Math.PI * 2;
      sphere(mat.pumpkinDark, s * 0.5, x + Math.cos(th) * s * 0.58, y + s * 0.72, z + Math.sin(th) * s * 0.58, 1, 1.5, 0.7, {});
      group.children[group.children.length - 1].rotation.y = -th;
    }
    add(new THREE.CylinderGeometry(s * 0.12, s * 0.12, s * 0.6, 8), mat.stem, x + s * 0.08, y + s * 1.6, z, { rz: 0.3 });
  };
  if (season.key === '春') {
    box(mat.stemGreen, 3.6, 0.9, 5.6, 0, 2.9, WZ, 0.4);
    [[0.9, WZ + 1.6, 0xf5a2c0], [-1.0, WZ + 0.2, 0xffffff], [0.5, WZ - 1.4, 0xef8fb0], [-0.6, WZ - 2.6, 0xfff3a0], [0.2, WZ + 2.9, 0xf9c2d4]].forEach(([x, z, c]) => {
      sphere(clay(c, { rough: 0.8 }), 0.62, x, 3.7, z);
    });
  } else if (season.key === '夏') {
    for (const [x, z, ry] of [[0.8, WZ + 2.0, 0.1], [-0.7, WZ - 0.2, -0.2], [0.6, WZ - 2.4, 0.25]]) {
      add(rboxGeo(2.4, 1.5, 1.6, 0.3), mat.hay, x, 3.2, z, { ry });
      box(mat.woodDark, 2.5, 0.16, 0.2, x, 3.35, z + 0.35, 0.04, { ry });
      box(mat.woodDark, 2.5, 0.16, 0.2, x, 3.35, z - 0.35, 0.04, { ry });
    }
    sphere(clay(0xef8f3f, { rough: 0.5 }), 0.95, -0.9, 3.9, WZ + 2.4);
    sphere(mat.white, 0.96, -0.9, 3.9, WZ + 2.4, 1, 0.35, 1);
  } else if (season.key === '秋') {
    miniPumpkin(0.9, 2.5, WZ + 2.2, 1.15);
    miniPumpkin(-1.0, 2.5, WZ + 0.1, 1.4);
    miniPumpkin(0.4, 2.5, WZ - 2.2, 1.0);
  } else {
    for (const [x, z, s, c] of [[0.6, WZ + 1.2, 2.0, 0xd95f4f], [-1.1, WZ - 1.4, 1.5, 0x4f8fbf], [1.2, WZ - 1.9, 1.2, 0x3f9a5f]]) {
      box(clay(c, { rough: 0.8 }), s, s, s, x, 2.55 + s / 2, z, 0.18);
      box(mat.brass, s + 0.1, s * 0.2, 0.42, x, 2.55 + s / 2, z, 0.05);
      box(mat.brass, 0.42, s * 0.2, s + 0.1, x, 2.55 + s / 2, z, 0.05);
      sphere(mat.white, s * 0.55, x, 2.55 + s + 0.1, z, 1, 0.45, 1);
    }
  }
  for (const z of [WZ - 3.2, WZ + 3.2]) {
    for (const sx of [-1, 1]) {
      const w = makeWheel(COASTER_R, 0.66, 6);
      w.position.set(sx * RAIL_X, COASTER_R, z);
      group.add(w);
      coasters.push(w);
    }
  }

  /* ================= 客车厢（拱顶 / 带框车窗 / 车门 / 转向架） ================= */
  const CZ = -22.9;
  box(mat.charcoal, 5.2, 0.5, 9.9, 0, 1.8, CZ, 0.16);
  coupler(CZ + 4.95, 1);
  coupler(CZ - 4.95, -1);
  box(mat.cream, 5.4, 3.9, 9.8, 0, 4.0, CZ, 0.35);
  box(mat.body, 5.5, 0.26, 9.85, 0, 2.55, CZ, 0.08);
  box(mat.cream, 5.7, 0.2, 10.0, 0, 5.95, CZ, 0.08);
  add(barrelGeo(2.9, 10.1, 'coach'), mat.body, 0, 5.95, CZ, { sy: 0.42 });
  for (const z of [CZ - 2.6, CZ + 2.6]) sphere(mat.cream, 0.5, 0, 7.0, z, 1, 0.55, 1);
  for (const sx of [-1, 1]) {
    for (const dz of [-3.45, -1.15, 1.15, 3.45]) {
      box(mat.white, 0.14, 1.75, 1.5, sx * 2.74, 4.55, CZ + dz, 0.07);
      box(mat.glass, 0.2, 1.4, 1.15, sx * 2.76, 4.55, CZ + dz, 0.07);
    }
    for (const sz of [-1, 1]) {
      box(mat.bodyDark, 0.12, 3.0, 0.95, sx * 2.73, 3.65, CZ + sz * 4.25, 0.05);
      box(mat.glass, 0.16, 0.9, 0.55, sx * 2.75, 4.6, CZ + sz * 4.25, 0.05);
      // 端部扶手
      const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.4, 6), mat.brass);
      rail.position.set(sx * 2.1, 4.2, CZ + sz * 5.0);
      group.add(rail);
    }
  }
  for (const zb of [CZ - 2.6, CZ + 2.6]) {
    box(mat.charcoal, 4.4, 0.5, 3.6, 0, 1.5, zb, 0.12);
    for (const dz of [-1.1, 1.1]) {
      for (const sx of [-1, 1]) {
        const w = makeWheel(COASTER_R, 0.66, 6);
        w.position.set(sx * RAIL_X, COASTER_R, zb + dz);
        group.add(w);
        coasters.push(w);
      }
    }
  }

  return {
    group,
    drivers,
    coasters,
    rods,
    driverR: DRIVER_R,
    coasterR: COASTER_R,
    rodRadius: DRIVER_R * 0.38, // 曲柄销到轮心的距离
    rodBase: new THREE.Vector3(0, DRIVER_R, 0.7), // 连杆中点的基准位置（x 由各根连杆自己带）
    smoke: new THREE.Vector3(0, 8.7, 4.6), // 烟囱口
    mascot: new THREE.Vector3(0, 8.6, -4.0) // 驾驶室拱顶（列车长看山站的位置）
  };
}
