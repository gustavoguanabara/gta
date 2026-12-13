import * as THREE from '../vendor/three.module.js';
import { GLTFLoader } from '../vendor/loaders/GLTFLoader.js';
import { clone as cloneSkeleton } from '../vendor/utils/SkeletonUtils.js';
import { createWorldMaterials } from './world-materials.js?v=6';

const clamp = (n, low, high) => Math.max(low, Math.min(high, n));
const smoothstep = (low, high, value) => {
  const t = clamp((value - low) / (high - low), 0, 1);
  return t * t * (3 - 2 * t);
};
const near = (a, b, distance) => Math.abs(a - b) < distance;
const VEHICLE_LOOK_LIMIT = Math.PI / 4;
const VEHICLE_MOUSE_SENSITIVITY = 0.0008;
const DAY_CYCLE_SECONDS = 600;
const STATIC_RENDER_RADIUS = 2200;
const DETAIL_RENDER_RADIUS = 900;
const CAR_VIEWS = [
  { left: 0, right: 367, width: 37 },
  { left: 367, right: 826, width: 55 },
  { left: 826, right: 1345, width: 62 },
  { left: 1345, right: 1823, width: 55 },
  { left: 1823, right: 2172, width: 37 },
];
const CAR_BASELINES = {
  sedan: [19.5, 19.9, 18.8, 20.1, 19.5],
  coupe: [16.8, 17.2, 16.1, 16.9, 16.6],
  compact: [23, 23.5, 23.1, 23.8, 23],
};
const VAN_VIEWS = [
  { width: 48, height: 60, centerY: 23.5 },
  { width: 70, height: 68, centerY: 25 },
  { width: 77, height: 90, centerY: 24.5 },
  { width: 73, height: 72, centerY: 24 },
  { width: 48, height: 60, centerY: 25.5 },
];

function glowTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const context = canvas.getContext('2d');
  const gradient = context.createRadialGradient(64, 64, 4, 64, 64, 64);
  gradient.addColorStop(0, 'rgba(255,255,255,1)');
  gradient.addColorStop(0.17, 'rgba(255,250,226,1)');
  gradient.addColorStop(0.32, 'rgba(255,227,162,0.62)');
  gradient.addColorStop(1, 'rgba(255,215,130,0)');
  context.fillStyle = gradient;
  context.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(canvas);
}

// All geometry uses the positions and dimensions supplied by CityMap and Engine.
// No duplicate physics or collision model is introduced here.
export class FirstPersonView {
  constructor(canvas, cityMap) {
    this.canvas = canvas;
    this.cityMap = cityMap;
    this.scene = new THREE.Scene();
    this.worldMaterials = createWorldMaterials();
    this.scene.background = new THREE.Color('#07162b');
    this.scene.fog = new THREE.Fog('#9ec6e3', 1050, 2450);
    this.camera = new THREE.PerspectiveCamera(66, 1, 1, 2600);
    this.scene.add(this.camera);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.id = 'first-person-canvas';
    this.renderer.domElement.hidden = true;
    canvas.parentElement.insertBefore(this.renderer.domElement, canvas.nextSibling);
    this.sunRaysCanvas = document.createElement('canvas');
    this.sunRaysCanvas.id = 'first-person-sun-rays';
    this.sunRaysCanvas.setAttribute('aria-hidden', 'true');
    this.sunRaysCanvas.hidden = true;
    this.renderer.domElement.after(this.sunRaysCanvas);
    this.sunRaysContext = this.sunRaysCanvas.getContext('2d');
    this.sunRaycaster = new THREE.Raycaster();
    this.sunOccluders = [];
    this.sunOcclusionTimer = 0;
    this.sunUnblocked = 1;
    this.sunVisibility = 0;
    this.cockpitOverlay = document.createElement('img');
    this.cockpitOverlay.id = 'first-person-cockpit';
    this.cockpitOverlay.alt = '';
    this.cockpitOverlay.setAttribute('aria-hidden', 'true');
    this.cockpitOverlay.hidden = true;
    this.renderer.domElement.after(this.cockpitOverlay);
    this.speedCanvas = document.createElement('canvas');
    this.speedCanvas.id = 'first-person-speed';
    this.speedCanvas.setAttribute('aria-hidden', 'true');
    this.speedCanvas.hidden = true;
    this.renderer.domElement.after(this.speedCanvas);
    this.speedContext = this.speedCanvas.getContext('2d');
    this.gaugeCanvas = document.createElement('canvas');
    this.gaugeCanvas.id = 'first-person-gauges';
    this.gaugeCanvas.setAttribute('aria-hidden', 'true');
    this.gaugeCanvas.hidden = true;
    this.cockpitOverlay.after(this.gaugeCanvas);
    this.gaugeContext = this.gaugeCanvas.getContext('2d');
    this.crackCanvas = document.createElement('canvas');
    this.crackCanvas.id = 'first-person-cracks';
    this.crackCanvas.setAttribute('aria-hidden', 'true');
    this.crackCanvas.hidden = true;
    this.gaugeCanvas.after(this.crackCanvas);
    this.crackContext = this.crackCanvas.getContext('2d');
    this.lastCrackKey = '';
    this.cockpitImages = {
      moto: {
        left: new URL('./assets/cockpit-moto-left.png', import.meta.url).href,
        center: new URL('./assets/cockpit-moto-driver.png', import.meta.url).href,
        right: new URL('./assets/cockpit-moto-right.png', import.meta.url).href,
      },
      car: {
        left: new URL('./assets/cockpit-car-right.png', import.meta.url).href,
        center: new URL('./assets/cockpit-car-driver.png', import.meta.url).href,
        right: new URL('./assets/cockpit-car-left.png', import.meta.url).href,
      },
    };
    for (const source of [...Object.values(this.cockpitImages.car), ...Object.values(this.cockpitImages.moto)]) {
      const preload = new Image(); preload.src = source;
    }
    this.ambientLight = new THREE.HemisphereLight('#ffffff', '#647584', 2.4);
    this.sunLight = new THREE.DirectionalLight('#fff4d9', 1.8);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(1024, 1024);
    Object.assign(this.sunLight.shadow.camera, { left: -430, right: 430, top: 430, bottom: -430, near: 10, far: 2100 });
    this.sunLight.shadow.camera.updateProjectionMatrix();
    this.sunLight.shadow.bias = -0.00018;
    this.sunLight.shadow.normalBias = 0.025;
    this.moonLight = new THREE.DirectionalLight('#9bb8dd', 0);
    this.scene.add(this.ambientLight, this.sunLight, this.sunLight.target, this.moonLight, this.moonLight.target);
    const glow = glowTexture();
    this.sunSprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color: '#fff3c5', transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending }));
    this.sunSprite.scale.set(160, 160, 1);
    this.moonSprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color: '#b8d7ff', transparent: true, depthWrite: false, fog: false }));
    this.moonSprite.scale.set(90, 90, 1);
    this.scene.add(this.sunSprite, this.moonSprite);
    this.lastSkyStep = -1;
    this.lastRenderTime = null;
    this.fallAmount = 0;
    this.fallAge = 0;
    this.wasFalling = false;
    this.fallSign = 1;
    this.displaySpeed = 0;
    this.displayRev = 0;
    this.lastVehicleSpeed = 0;
    this.speedFeel = 0;
    this.sunReflectionMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uCamera: { value: new THREE.Vector2() },
        uSun: { value: new THREE.Vector2(1, 0) },
        uBrightness: { value: 0 },
        uTime: { value: 0 },
        uColor: { value: new THREE.Color('#ffe1a2') },
      },
      vertexShader: `varying vec2 vWorld;
        void main() {
          vec4 world = modelMatrix * vec4(position, 1.0);
          vWorld = world.xz;
          gl_Position = projectionMatrix * viewMatrix * world;
        }`,
      fragmentShader: `uniform vec2 uCamera;
        uniform vec2 uSun;
        uniform float uBrightness;
        uniform float uTime;
        uniform vec3 uColor;
        varying vec2 vWorld;
        void main() {
          vec2 delta = vWorld - uCamera;
          float distanceToEye = length(delta);
          float alignment = max(dot(normalize(delta), uSun), 0.0);
          float path = pow(alignment, 7.0);
          float ripple = sin(vWorld.y * 0.19 + sin(vWorld.x * 0.018) * 1.5 - uTime * 1.2);
          float sparkle = pow(max(ripple, 0.0), 5.0);
          float fade = smoothstep(40.0, 180.0, distanceToEye) * (1.0 - smoothstep(1000.0, 1900.0, distanceToEye));
          float alpha = uBrightness * path * fade * (0.25 + 0.15 * sparkle);
          gl_FragColor = vec4(uColor, alpha);
        }`,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.staticGroup = new THREE.Group();
    this.dynamicGroup = new THREE.Group();
    this.landscapeGroup = new THREE.Group();
    this.scene.add(this.landscapeGroup, this.staticGroup, this.dynamicGroup);
    const skyDome = new THREE.Mesh(new THREE.SphereGeometry(2450, 48, 24),
      new THREE.MeshBasicMaterial({ map: this.worldMaterials.sky, side: THREE.BackSide, depthWrite: false, fog: false }));
    skyDome.renderOrder = -1000;
    this.landscapeGroup.add(skyDome);
    this.addDistantLandscape();
    this.addNightStars();
    this.materials = new Map();
    this.litWindowMaterial = new THREE.MeshLambertMaterial({ color: '#587d90', emissive: '#ffcf85', emissiveIntensity: 0 });
    this.darkWindowMaterial = new THREE.MeshLambertMaterial({ color: '#42586b' });
    this.lampBulbMaterial = new THREE.MeshBasicMaterial({ color: '#ffe7ae', transparent: true, opacity: 0.12, depthWrite: false });
    this.lampPoolMaterial = new THREE.MeshBasicMaterial({ color: '#ffd88c', transparent: true, opacity: 0, depthWrite: false });
    this.headlightMaterial = new THREE.MeshBasicMaterial({ color: '#fff4ce', transparent: true, opacity: 0.25, depthWrite: false });
    this.tailLightMaterial = new THREE.MeshBasicMaterial({ color: '#ff443b', transparent: true, opacity: 0.35, depthWrite: false });
    this.streetLampPositions = [];
    this.streetLightPool = Array.from({ length: 6 }, () => {
      const light = new THREE.PointLight('#ffe2a9', 0, 180, 2);
      this.scene.add(light);
      return light;
    });
    this.vehicleLightPool = Array.from({ length: 3 }, () => {
      const light = new THREE.PointLight('#fff0c5', 0, 160, 2);
      this.scene.add(light);
      return light;
    });
    this.shadowMaterial = new THREE.MeshBasicMaterial({ color: '#111923', transparent: true, opacity: 0.22, depthWrite: false });
    this.vehicleMeshes = new Map();
    this.vehicleModels = null;
    this.npcMeshes = new Map();
    this.peopleModels = null;
    this.peopleClips = null;
    this.peopleSkins = null;
    this.hostnetLogoTexture = new THREE.TextureLoader().load(
      new URL('../../story/vibe-coding/assets/hostnet.svg', import.meta.url).href);
    this.hostnetLogoTexture.colorSpace = THREE.SRGBColorSpace;
    const vehicleTextureLoader = new THREE.TextureLoader();
    const vehicleTexture = name => {
      const result = vehicleTextureLoader.load(new URL(`./assets/${name}.png`, import.meta.url).href);
      result.colorSpace = THREE.SRGBColorSpace;
      return result;
    };
    this.carAtlases = {
      sedan: vehicleTexture('car-perspectives'),
      coupe: vehicleTexture('coupe-perspectives'),
      compact: vehicleTexture('compact-perspectives'),
    };
    this.vanViews = ['van-front', 'van-front-quarter', 'van-side', 'van-rear-quarter', 'van-rear'].map(vehicleTexture);
    const modelLoader = new GLTFLoader();
    Promise.all(['sedan', 'coupe', 'compact', 'van'].map(name =>
      modelLoader.loadAsync(`./src/vendor/models/mint/${name}.glb`)
    )).then(models => {
      this.vehicleModels = Object.fromEntries(['sedan', 'coupe', 'compact', 'van'].map((name, index) => [name, {
        scene: models[index].scene,
        bounds: new THREE.Box3().setFromObject(models[index].scene),
      }]));
    }).catch(error => console.warn('[FirstPerson] Modelos 3D de veículos não carregados', error));
    const skinLoader = new THREE.TextureLoader();
    Promise.all([
      ...['medium', 'large', 'small', 'feminine'].map(shape =>
        modelLoader.loadAsync(`./src/vendor/models/kenney/character-${shape}.glb`)),
      modelLoader.loadAsync('./src/vendor/models/kenney/idle.glb'),
      modelLoader.loadAsync('./src/vendor/models/kenney/walk.glb'),
      modelLoader.loadAsync('./src/vendor/models/kenney/crouch.glb'),
      ...['adventurer', 'criminal-masculine', 'skater-feminine', 'skater-masculine'].map(skin =>
        skinLoader.loadAsync(`./src/vendor/models/kenney/${skin}.png`)),
    ]).then(items => {
      this.peopleModels = items.slice(0, 4);
      this.peopleClips = {
        idle: items[4].animations.find(clip => clip.name === 'Idle'),
        walk: items[5].animations.find(clip => clip.name === 'Walk'),
        crouch: items[6].animations.find(clip => clip.name === 'Crouch'),
      };
      this.peopleSkins = items.slice(7);
      for (const skin of this.peopleSkins) { skin.colorSpace = THREE.SRGBColorSpace; skin.flipY = false; }
    }).catch(error => console.warn('[FirstPerson] Modelos de pedestres não carregados', error));
    this.chunkKey = null;
    this.yawOffset = 0;
    this.pitch = 0;
    this.viewVehicleId = null;
    this.onMouseMove = (event) => {
      if (document.pointerLockElement !== this.renderer.domElement) return;
      if (this.viewVehicleId) {
        this.lookVehicle(event.movementX);
        return;
      }
      this.yawOffset += event.movementX * 0.0025;
      this.pitch = clamp(this.pitch - event.movementY * 0.002, -0.75, 0.75);
    };
    this.onCenterView = (event) => {
      if (event.code === 'KeyC' && this.viewVehicleId && !this.renderer.domElement.hidden) this.yawOffset = 0;
    };
    this.renderer.domElement.addEventListener('click', () => this.renderer.domElement.requestPointerLock?.());
    document.addEventListener('mousemove', this.onMouseMove);
    document.addEventListener('keydown', this.onCenterView);
  }

  lookVehicle(deltaX) {
    this.yawOffset = clamp(this.yawOffset + deltaX * VEHICLE_MOUSE_SENSITIVITY, -VEHICLE_LOOK_LIMIT, VEHICLE_LOOK_LIMIT);
  }

  material(color, emissive = false) {
    if (color instanceof THREE.Material) return color;
    const key = String(color || '#999999') + (emissive ? ':glow' : '');
    if (!this.materials.has(key)) {
      this.materials.set(key, new THREE.MeshLambertMaterial({
        color: color || '#999999',
        emissive: emissive ? color : '#000000',
        emissiveIntensity: emissive ? 0.6 : 0,
      }));
    }
    return this.materials.get(key);
  }

  part(group, width, height, depth, color, x, y, z, emissive = false) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), this.material(color, emissive));
    mesh.position.set(x, y, z);
    group.add(mesh);
    return mesh;
  }

  rod(group, from, to, radius, color) {
    const start = new THREE.Vector3(...from);
    const end = new THREE.Vector3(...to);
    const direction = end.clone().sub(start);
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, direction.length(), 8), this.material(color));
    mesh.position.copy(start).add(end).multiplyScalar(0.5);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
    group.add(mesh);
    return mesh;
  }

  rect(group, bounds, height, color, base = 0, emissive = false) {
    if (!bounds || bounds.w <= 0 || bounds.h <= 0) return;
    return this.part(group, bounds.w, height, bounds.h, color,
      bounds.x + bounds.w / 2, base + height / 2, bounds.y + bounds.h / 2, emissive);
  }

  clear(group) {
    group.traverse((object) => object.geometry?.dispose());
    group.clear();
  }

  addDistantLandscape() {
    const layers = [
      { distance: 1450, color: '#789995', height: 155, variation: 100 },
      { distance: 1690, color: '#91b1b3', height: 195, variation: 125 },
    ];
    const makeRidge = (layer, seed) => {
      const segments = 144;
      const vertices = [];
      const indices = [];
      for (let i = 0; i <= segments; i++) {
        const angle = i / segments * Math.PI * 2;
        const x = Math.cos(angle) * layer.distance;
        const z = Math.sin(angle) * layer.distance;
        const wave = Math.sin(angle * 5 + seed) * 0.45
          + Math.sin(angle * 11 + seed * 2.3) * 0.35
          + Math.sin(angle * 23 + seed * 0.4) * 0.2;
        const peak = layer.height + layer.variation * wave;
        vertices.push(x, -18, z, x, peak, z);
        if (i < segments) {
          const n = i * 2;
          indices.push(n, n + 1, n + 2, n + 1, n + 3, n + 2);
        }
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
      geometry.setIndex(indices);
      geometry.computeVertexNormals();
      const ridge = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: layer.color, side: THREE.DoubleSide }));
      ridge.userData.dayColor = new THREE.Color(layer.color);
      this.landscapeGroup.add(ridge);
    };
    layers.forEach((layer, index) => makeRidge(layer, 2 + index));
  }

  addNightStars() {
    let seed = 38491;
    const next = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const positions = [];
    for (let index = 0; index < 240; index++) {
      const azimuth = next() * Math.PI * 2;
      const elevation = 0.22 + next() * 1.23;
      const radius = 2200;
      positions.push(Math.cos(azimuth) * Math.cos(elevation) * radius,
        Math.sin(elevation) * radius,
        Math.sin(azimuth) * Math.cos(elevation) * radius);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    this.starMaterial = new THREE.PointsMaterial({
      color: '#e5efff', size: 2.7, sizeAttenuation: false,
      transparent: true, opacity: 0, depthWrite: false, fog: false,
    });
    this.landscapeGroup.add(new THREE.Points(geometry, this.starMaterial));
  }

  addStreetLamp(group, x, z) {
    this.part(group, 2.7, 52, 2.7, '#3d4752', x, 26, z).castShadow = true;
    this.part(group, 11, 2.5, 4, '#3d4752', x + 4, 52, z);
    this.part(group, 8, 2.2, 4, this.lampBulbMaterial, x + 6, 50, z);
    const pool = new THREE.Mesh(new THREE.CircleGeometry(1, 20), this.lampPoolMaterial);
    pool.rotation.x = -Math.PI / 2;
    pool.scale.set(46, 46, 1);
    pool.position.set(x + 6, 0.35, z);
    group.add(pool);
    this.streetLampPositions.push({ x: x + 6, z });
  }

  addVehicleLights(group, length, width, height) {
    for (const side of [-1, 1]) {
      this.part(group, 3, 4.5, 5.5, this.headlightMaterial,
        length * 0.53, height, side * width * 0.32);
      this.part(group, 3, 3.6, 5, this.tailLightMaterial,
        -length * 0.53, height, side * width * 0.32);
    }
  }

  updateNightLights(engine, cameraX, cameraZ) {
    const level = this.nightLightLevel || 0;
    const nearLamps = this.streetLampPositions
      .map(lamp => ({ lamp, distance: Math.hypot(lamp.x - cameraX, lamp.z - cameraZ) }))
      .filter(entry => entry.distance < 520)
      .sort((a, b) => a.distance - b.distance);
    for (let index = 0; index < this.streetLightPool.length; index++) {
      const light = this.streetLightPool[index];
      const lamp = nearLamps[index]?.lamp;
      light.intensity = lamp ? level * 280 : 0;
      if (lamp) light.position.set(lamp.x, 48, lamp.z);
    }
    const nearVehicles = engine.vehicles
      .map(vehicle => ({ vehicle, distance: Math.hypot(vehicle.x - cameraX, vehicle.y - cameraZ) }))
      .filter(entry => entry.distance < 420)
      .sort((a, b) => a.distance - b.distance);
    for (let index = 0; index < this.vehicleLightPool.length; index++) {
      const light = this.vehicleLightPool[index];
      const vehicle = nearVehicles[index]?.vehicle;
      light.intensity = vehicle ? level * 170 : 0;
      if (vehicle) {
        const front = (vehicle.length || 45) * 0.5;
        light.position.set(vehicle.x + Math.cos(vehicle.angle) * front,
          vehicle.kind === 'moto' ? 24 : 19,
          vehicle.y + Math.sin(vehicle.angle) * front);
      }
    }
  }

  updateDayNight(elapsedTime, cameraX, cameraZ, eyeHeight) {
    const time = Number.isFinite(elapsedTime) ? elapsedTime : 0;
    const phase = (0.18 + time / DAY_CYCLE_SECONDS) % 1;
    const altitude = Math.sin(phase * Math.PI * 2);
    const daylight = clamp((altitude + 0.12) / 0.34, 0, 1);
    const twilight = clamp(1 - Math.abs(altitude) / 0.45, 0, 1);
    const night = 1 - daylight;
    const nightLights = 1 - smoothstep(-0.16, 0.26, altitude);
    this.nightLightLevel = nightLights;
    const azimuth = phase * Math.PI * 2;
    const sunX = Math.cos(azimuth), sunZ = Math.sin(azimuth);
    this.ambientLight.intensity = 0.45 + daylight * 1.95;
    this.ambientLight.color.set('#9cb5d5').lerp(new THREE.Color('#ffffff'), daylight)
      .lerp(new THREE.Color('#f3a6a0'), twilight * 0.24);
    this.sunLight.intensity = daylight * 1.8;
    this.sunLight.color.set('#fff4d9').lerp(new THREE.Color('#ffbd82'), twilight * 0.8);
    this.sunLight.position.set(cameraX + sunX * 600, Math.max(25, altitude * 800), cameraZ + sunZ * 600);
    this.sunLight.target.position.set(cameraX, 0, cameraZ);
    this.moonLight.intensity = night * 0.7;
    this.moonLight.position.set(cameraX - sunX * 600, Math.max(25, -altitude * 800), cameraZ - sunZ * 600);
    this.moonLight.target.position.set(cameraX, 0, cameraZ);
    this.sunSprite.visible = altitude > -0.08;
    this.sunSprite.position.set(cameraX + sunX * 1200, eyeHeight + altitude * 820, cameraZ + sunZ * 1200);
    this.sunSprite.material.opacity = 0.45 + daylight * 0.55;
    this.sunSprite.material.color.set('#fff3c5').lerp(new THREE.Color('#ffae78'), twilight * 0.75);
    this.moonSprite.visible = altitude < 0.08;
    this.moonSprite.position.set(cameraX - sunX * 1200, eyeHeight - altitude * 820, cameraZ - sunZ * 1200);
    this.moonSprite.material.opacity = night * 0.85;
    this.scene.fog.color.set('#20344e').lerp(new THREE.Color('#9ec6e3'), daylight)
      .lerp(new THREE.Color('#d1838c'), twilight * 0.58);
    this.scene.fog.near = 650 + daylight * 400;
    this.scene.fog.far = 1800 + daylight * 650;
    for (const ridge of this.landscapeGroup.children) {
      if (!ridge.userData.dayColor) continue;
      ridge.material.color.copy(new THREE.Color('#2d4055')).lerp(ridge.userData.dayColor, daylight)
        .lerp(new THREE.Color('#a46f83'), twilight * 0.35);
    }
    this.starMaterial.opacity = (1 - smoothstep(-0.34, -0.08, altitude)) * 0.92;
    this.lampBulbMaterial.opacity = 0.12 + nightLights * 0.88;
    this.lampPoolMaterial.opacity = nightLights * 0.27;
    this.headlightMaterial.opacity = 0.25 + nightLights * 0.75;
    this.tailLightMaterial.opacity = 0.35 + nightLights * 0.65;
    this.litWindowMaterial.color.set('#587d90').lerp(new THREE.Color('#e8bc79'), nightLights);
    this.litWindowMaterial.emissiveIntensity = nightLights * 1.55;
    const skyStep = Math.floor(time * 2);
    if (skyStep !== this.lastSkyStep) {
      this.worldMaterials.updateSky(daylight, twilight);
      this.lastSkyStep = skyStep;
    }
    const reflection = this.sunReflectionMaterial.uniforms;
    reflection.uCamera.value.set(cameraX, cameraZ);
    reflection.uSun.value.set(sunX, sunZ);
    reflection.uBrightness.value = daylight * (0.36 + twilight * 0.64);
    reflection.uTime.value = time;
    reflection.uColor.value.set('#fff1c6').lerp(new THREE.Color('#ffbe86'), twilight);
  }

  drawGauges(vehicle, kind, imageLeftPercent, width, height, dt) {
    this.gaugeCanvas.hidden = !vehicle;
    if (!vehicle) return;
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
    const targetWidth = Math.round(width * pixelRatio);
    const targetHeight = Math.round(height * pixelRatio);
    if (this.gaugeCanvas.width !== targetWidth || this.gaugeCanvas.height !== targetHeight) {
      this.gaugeCanvas.width = targetWidth;
      this.gaugeCanvas.height = targetHeight;
    }
    const context = this.gaugeContext;
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    context.clearRect(0, 0, width, height);
    const maxKmh = kind === 'moto' ? 120 : vehicle.kind === 'van' ? 85 : 105;
    const speed = Math.abs(vehicle.speed || 0);
    const speedRatio = clamp(speed * 0.25 / maxKmh, 0, 1);
    const acceleration = clamp((speed - this.lastVehicleSpeed) / Math.max(dt * 300, 1), 0, 1);
    this.lastVehicleSpeed = speed;
    const easing = 1 - Math.exp(-Math.max(dt, 0.016) * 9);
    this.displaySpeed += (speedRatio - this.displaySpeed) * easing;
    this.displayRev += (clamp(speedRatio * 0.72 + acceleration * 0.28, 0, 1) - this.displayRev) * easing;
    const sourceWidth = kind === 'moto' ? 1671 : 2172;
    const sourceHeight = kind === 'moto' ? 941 : 724;
    const imageWidth = width * (kind === 'moto' ? 1 : 1.75);
    const imageHeight = height * (kind === 'moto' ? 1 : 0.9);
    const imageLeft = width * imageLeftPercent / 100;
    const imageTop = kind === 'moto' ? 0 : height * 0.1;
    const scaleX = imageWidth / sourceWidth;
    const scaleY = imageHeight / sourceHeight;
    const gauges = kind === 'moto'
      ? [[729, 625, 63, this.displaySpeed], [936, 625, 63, this.displayRev]]
      : [[1000, 549, 37, this.displaySpeed], [1157, 549, 37, this.displayRev]];
    gauges.forEach(([sourceX, sourceY, radius, fraction], gaugeIndex) => {
      const cx = imageLeft + sourceX * scaleX;
      const cy = imageTop + sourceY * scaleY;
      context.save();
      context.translate(cx, cy);
      context.scale(scaleX, scaleY);
      const face = context.createRadialGradient(0, -radius * 0.2, 2, 0, 0, radius);
      face.addColorStop(0, '#383b40');
      face.addColorStop(1, '#1b1e23');
      context.beginPath(); context.arc(0, 0, radius, 0, Math.PI * 2);
      context.fillStyle = face; context.fill();
      for (let i = 0; i <= 12; i++) {
        const tickAngle = (150 + i * 20) * Math.PI / 180;
        const inner = radius * (i % 3 === 0 ? 0.71 : 0.79);
        const outer = radius * 0.9;
        context.beginPath();
        context.moveTo(Math.cos(tickAngle) * inner, Math.sin(tickAngle) * inner);
        context.lineTo(Math.cos(tickAngle) * outer, Math.sin(tickAngle) * outer);
        context.strokeStyle = gaugeIndex === 1 && i >= 10 ? '#ef5542' : '#d7d9da';
        context.lineWidth = i % 3 === 0 ? 2.6 : 1.5;
        context.stroke();
      }
      const needleAngle = (150 + 240 * fraction) * Math.PI / 180;
      context.lineCap = 'round';
      context.beginPath(); context.moveTo(0, 0);
      context.lineTo(Math.cos(needleAngle) * radius * 0.78, Math.sin(needleAngle) * radius * 0.78);
      context.strokeStyle = kind === 'moto' ? '#f44e38' : '#ff9a35';
      context.lineWidth = 3.5;
      context.shadowColor = context.strokeStyle; context.shadowBlur = 8;
      context.stroke(); context.shadowBlur = 0;
      context.beginPath(); context.arc(0, 0, 5, 0, Math.PI * 2);
      context.fillStyle = '#7c8188'; context.fill();
      context.restore();
    });
  }

  drawSpeedStreaks(width, height, time, intensity, vehicle) {
    this.speedCanvas.hidden = !vehicle || intensity < 0.22;
    if (this.speedCanvas.hidden) return;
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
    const targetWidth = Math.round(width * pixelRatio);
    const targetHeight = Math.round(height * pixelRatio);
    if (this.speedCanvas.width !== targetWidth || this.speedCanvas.height !== targetHeight) {
      this.speedCanvas.width = targetWidth;
      this.speedCanvas.height = targetHeight;
    }
    const context = this.speedContext;
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    context.clearRect(0, 0, width, height);
    context.lineCap = 'round';
    for (const side of [-1, 1]) for (let i = 0; i < 9; i++) {
      const progress = (time * (0.8 + intensity * 2.1) + i * 0.137) % 1;
      const depth = progress * progress;
      const y = height * (0.42 + depth * 0.55);
      const x = width * (0.5 + side * (0.19 + depth * 0.25));
      const length = (12 + depth * 92) * intensity;
      context.strokeStyle = `rgba(205,225,245,${(0.035 + depth * 0.09) * intensity})`;
      context.lineWidth = 1 + depth * 1.4;
      context.beginPath();
      context.moveTo(x, y);
      context.lineTo(x + side * length, y + depth * 7);
      context.stroke();
    }
  }

  drawGlassCracks(vehicle, kind, width, height) {
    const level = clamp(vehicle?.glassDamage || 0, 0, 1);
    this.crackCanvas.hidden = !vehicle || level < 0.04;
    if (this.crackCanvas.hidden) return;
    const pixelRatio = this.renderer.getPixelRatio();
    const key = `${kind}:${width}:${height}:${Math.round(level * 40)}`;
    if (key === this.lastCrackKey) return;
    this.lastCrackKey = key;
    this.crackCanvas.width = Math.round(width * pixelRatio);
    this.crackCanvas.height = Math.round(height * pixelRatio);
    const ctx = this.crackContext;
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const centers = kind === 'moto'
      ? [[0.53, 0.32], [0.3, 0.56], [0.74, 0.5]]
      : [[0.62, 0.34], [0.28, 0.49], [0.82, 0.57]];
    const fractures = level > 0.68 ? 3 : level > 0.28 ? 2 : 1;
    for (let star = 0; star < fractures; star++) {
      const [cx, cy] = centers[star];
      const ox = cx * width, oy = cy * height;
      const rays = 7 + star * 2;
      for (let ray = 0; ray < rays; ray++) {
        const angle = ray * Math.PI * 2 / rays + star * 0.47;
        const length = (34 + level * 190) * (0.65 + ((ray * 7 + star * 3) % 5) * 0.11);
        const points = [[ox, oy]];
        for (let step = 1; step <= 5; step++) {
          const distance = length * step / 5;
          const jitter = Math.sin(ray * 12.4 + step * 8.3 + star * 5.2) * distance * 0.075;
          points.push([ox + Math.cos(angle) * distance - Math.sin(angle) * jitter,
            oy + Math.sin(angle) * distance + Math.cos(angle) * jitter]);
        }
        for (const [color, lineWidth] of [['rgba(11,24,38,0.42)', 2.8], ['rgba(233,246,255,0.84)', 1.1]]) {
          ctx.strokeStyle = color;
          ctx.lineWidth = lineWidth;
          ctx.globalAlpha = 0.42 + level * 0.56;
          ctx.beginPath();
          for (let point = 0; point < points.length; point++) {
            if (point === 0) ctx.moveTo(...points[point]);
            else ctx.lineTo(...points[point]);
          }
          ctx.stroke();
        }
        if (ray % 2 === 0) {
          const branch = points[3];
          ctx.strokeStyle = 'rgba(235,247,255,0.52)';
          ctx.lineWidth = 0.9;
          ctx.beginPath();
          ctx.moveTo(...branch);
          ctx.lineTo(branch[0] + Math.cos(angle + 0.75) * length * 0.24,
            branch[1] + Math.sin(angle + 0.75) * length * 0.24);
          ctx.stroke();
        }
      }
    }
    ctx.globalAlpha = 1;
  }

  facade(group, building, dark, distant = false) {
    const b = building.bounds;
    const height = building.type === 'commerce' ? 112 : building.type === 'hospital' ? 94 : 77;
    const wall = dark ? this.worldMaterials.brick : building.type === 'hospital' ? '#edf0ef' : building.type === 'commerce' ? this.worldMaterials.brick : this.worldMaterials.plaster;
    const trim = dark ? '#6744a6' : building.roofColor || '#8d5b4c';
    const body = this.rect(group, b, height, wall);
    body.castShadow = body.receiveShadow = true;
    const roof = this.part(group, b.w + 14, 9, b.h + 14, trim, b.x + b.w / 2, height + 5, b.y + b.h / 2);
    roof.castShadow = roof.receiveShadow = true;
    this.part(group, b.w + 20, 3, b.h + 20, dark ? '#a058eb' : '#6c5a4d', b.x + b.w / 2, height + 11, b.y + b.h / 2, dark);
    if (distant && !dark) return;
    if (building.type === 'commerce') {
      this.part(group, b.w * 0.68, 6, 6, trim, b.x + b.w / 2, 73, b.y + b.h / 2);
    }
    const glass = dark ? '#b56aff' : '#587d90';
    const frame = dark ? '#3c274f' : '#5e5145';
    const countX = Math.max(1, Math.floor(b.w / 52));
    const countZ = Math.max(1, Math.floor(b.h / 52));
    for (let i = 1; i <= countX; i++) {
      const x = b.x + b.w * i / (countX + 1);
      for (const z of [b.y - 0.8, b.y + b.h + 0.8]) {
        this.part(group, 23, 29, 3, frame, x, 47, z);
        const windowMaterial = dark ? glass
          : (i + Math.round(z)) % 3 === 0 ? this.darkWindowMaterial : this.litWindowMaterial;
        this.part(group, 18, 24, 4, windowMaterial, x, 47, z, dark);
        this.part(group, 2, 25, 5, frame, x, 47, z);
      }
    }
    for (let i = 1; i <= countZ; i++) {
      const z = b.y + b.h * i / (countZ + 1);
      for (const x of [b.x - 0.8, b.x + b.w + 0.8]) {
        this.part(group, 3, 29, 23, frame, x, 47, z);
        const windowMaterial = dark ? glass
          : (i + Math.round(x)) % 3 === 0 ? this.darkWindowMaterial : this.litWindowMaterial;
        this.part(group, 4, 24, 18, windowMaterial, x, 47, z, dark);
      }
    }
    const door = building.entrance;
    if (door) {
      const cx = door.x + door.w / 2;
      const cz = door.y + door.h / 2;
      this.part(group, Math.max(door.w, 6), 38, Math.max(door.h, 6), dark ? '#241331' : '#795b45', cx, 19, cz);
      this.part(group, 6, 5, 6, dark ? '#f4ca7a' : '#d9b75d', cx + 10, 21, cz, true);
      if (!dark) this.part(group, 7, 4, 7, this.lampBulbMaterial, cx, 44, cz);
    }
    if (building.code === 'CASA-063' && building.doorSide === 'south') {
      this.addHostnetFacade(group, building);
    }
    if (!dark) return;
    // The landmark remains legible from the street, while its walkable footprint
    // and entrance still come from the original 2D map.
    for (const corner of [[b.x + 14, b.y + 14], [b.x + b.w - 14, b.y + 14], [b.x + 14, b.y + b.h - 14], [b.x + b.w - 14, b.y + b.h - 14]]) {
      this.part(group, 15, 43, 15, '#30243e', corner[0], height + 30, corner[1]).castShadow = true;
      const crystal = new THREE.Mesh(new THREE.ConeGeometry(12, 30, 4), this.material('#ae69f2', true));
      crystal.position.set(corner[0], height + 67, corner[1]);
      group.add(crystal);
    }
    const spire = new THREE.Mesh(new THREE.ConeGeometry(29, 96, 5), this.material('#45255e'));
    spire.position.set(b.x + b.w / 2, height + 65, b.y + b.h / 2);
    spire.castShadow = true;
    group.add(spire);
    const glow = new THREE.PointLight('#ad55ff', 170, 300);
    glow.position.set(b.x + b.w / 2, 115, b.y + b.h / 2);
    group.add(glow);
    const signCanvas = document.createElement('canvas');
    signCanvas.width = 512; signCanvas.height = 96;
    const ctx = signCanvas.getContext('2d');
    ctx.fillStyle = '#26142f'; ctx.fillRect(0, 0, 512, 96);
    ctx.strokeStyle = '#bd83f2'; ctx.lineWidth = 6; ctx.strokeRect(3, 3, 506, 90);
    ctx.fillStyle = '#efddff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = 'bold 47px sans-serif'; ctx.fillText('O MAGO DEV', 256, 49);
    const texture = new THREE.CanvasTexture(signCanvas);
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(115, 22), new THREE.MeshBasicMaterial({ map: texture, side: THREE.DoubleSide }));
    const side = building.doorSide;
    sign.position.set(
      side === 'east' ? b.x + b.w + 5 : side === 'west' ? b.x - 5 : b.x + b.w / 2,
      height - 13,
      side === 'south' ? b.y + b.h + 5 : side === 'north' ? b.y - 5 : b.y + b.h / 2,
    );
    sign.rotation.y = side === 'east' || side === 'west' ? Math.PI / 2 : 0;
    group.add(sign);
  }

  addHostnetFacade(group, building) {
    const b = building.bounds;
    const front = b.y + b.h;
    const centerX = b.x + b.w / 2;
    const entranceX = building.entrance.x + building.entrance.w / 2;
    const navy = '#1a164e';
    const violet = '#413dc8';
    const cyan = '#35c8e8';

    // A storefront facing the street; all parts are decorative and leave the
    // original entrance and collision geometry in place.
    this.part(group, b.w - 8, 31, 3, navy, centerX, 60, front + 2).castShadow = true;
    this.part(group, b.w - 8, 5, 4, violet, centerX, 75, front + 3);
    this.part(group, b.w - 8, 3, 4, cyan, centerX, 44, front + 3, true);
    for (const x of [b.x + 15, b.x + b.w - 15]) {
      this.part(group, 5, 63, 5, violet, x, 32, front + 4);
      this.part(group, 3, 58, 6, cyan, x, 32, front + 7, true);
    }

    this.part(group, 123, 49, 5, navy, centerX, 82, front + 16).castShadow = true;
    this.part(group, 127, 4, 7, cyan, centerX, 108, front + 17, true);
    const logo = new THREE.Mesh(new THREE.PlaneGeometry(84, 53),
      new THREE.MeshBasicMaterial({ map: this.hostnetLogoTexture, transparent: true, side: THREE.DoubleSide }));
    logo.position.set(centerX, 82, front + 19.5);
    group.add(logo);

    // The projecting awning and bright frame point to the actual walkable door.
    this.part(group, 106, 5, 28, violet, entranceX, 46, front + 14).castShadow = true;
    this.part(group, 106, 2, 30, cyan, entranceX, 43, front + 15, true);
    for (const x of [entranceX - 29, entranceX + 29]) {
      this.part(group, 5, 42, 5, cyan, x, 21, front + 8, true);
    }
    this.part(group, 49, 37, 3, '#244563', entranceX, 19, front + 8);
    this.part(group, 3, 35, 4, '#9be8f6', entranceX, 19, front + 10);
  }

  neighborhood(player) {
    const chunk = this.cityMap.getChunkAt(player.x, player.y);
    const key = `${chunk.key}:${player.insideLocationCode || ''}`;
    if (key === this.chunkKey) return;
    this.chunkKey = key;
    this.clear(this.staticGroup);
    this.streetLampPositions = [];
    const originX = chunk.bounds.x + chunk.bounds.w / 2;
    const originY = chunk.bounds.y + chunk.bounds.h / 2;
    this.part(this.staticGroup, 6000, 2, 6000, this.worldMaterials.water, originX, -7, originY);
    const reflection = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000), this.sunReflectionMaterial);
    reflection.rotation.x = -Math.PI / 2;
    reflection.position.set(originX, -5.8, originY);
    this.staticGroup.add(reflection);
    const landX0 = Math.max(0, originX - STATIC_RENDER_RADIUS - 200), landY0 = Math.max(0, originY - STATIC_RENDER_RADIUS - 200);
    const landX1 = Math.min(this.cityMap.worldWidth, originX + STATIC_RENDER_RADIUS + 200);
    const landY1 = Math.min(this.cityMap.worldHeight, originY + STATIC_RENDER_RADIUS + 200);
    const land = this.rect(this.staticGroup, { x: landX0, y: landY0, w: landX1 - landX0, h: landY1 - landY0 }, 2, this.worldMaterials.grass, -4);
    if (land) land.receiveShadow = true;
    for (const road of [...this.cityMap.horizontalRoads, ...this.cityMap.verticalRoads]) {
      const b = road.bounds;
      if (!near(b.x + b.w / 2, originX, b.w / 2 + STATIC_RENDER_RADIUS) || !near(b.y + b.h / 2, originY, b.h / 2 + STATIC_RENDER_RADIUS)) continue;
      const x0 = Math.max(b.x, originX - STATIC_RENDER_RADIUS), x1 = Math.min(b.x + b.w, originX + STATIC_RENDER_RADIUS);
      const y0 = Math.max(b.y, originY - STATIC_RENDER_RADIUS), y1 = Math.min(b.y + b.h, originY + STATIC_RENDER_RADIUS);
      const clip = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
      const asphalt = this.rect(this.staticGroup, clip, 1, this.worldMaterials.asphalt, -1);
      if (asphalt) asphalt.receiveShadow = true;
      const spacing = 68;
      if (road.axis === 'h') for (let x = x0 + 26; x < x1 - 20; x += spacing)
        this.rect(this.staticGroup, { x, y: b.y + b.h / 2 - 1, w: 30, h: 2 }, 0.6, '#d6b947', 0);
      if (road.axis === 'v') for (let z = y0 + 26; z < y1 - 20; z += spacing)
        this.rect(this.staticGroup, { x: b.x + b.w / 2 - 1, y: z, w: 2, h: 30 }, 0.6, '#d6b947', 0);
    }
    for (const crossing of this.cityMap.crosswalks) {
      if (!near(crossing.x + crossing.w / 2, originX, STATIC_RENDER_RADIUS) ||
          !near(crossing.y + crossing.h / 2, originY, STATIC_RENDER_RADIUS)) continue;
      if (crossing.w > crossing.h) {
        for (let x = crossing.x; x < crossing.x + crossing.w - 3; x += 14)
          this.rect(this.staticGroup, { x, y: crossing.y, w: 7, h: crossing.h }, 0.6, '#f5f2e9', 0);
      } else {
        for (let z = crossing.y; z < crossing.y + crossing.h - 3; z += 14)
          this.rect(this.staticGroup, { x: crossing.x, y: z, w: crossing.w, h: 7 }, 0.6, '#f5f2e9', 0);
      }
    }
    for (const row of this.cityMap.blocks) for (const block of row) {
      const b = block.bounds;
      if (!near(b.x + b.w / 2, originX, STATIC_RENDER_RADIUS) || !near(b.y + b.h / 2, originY, STATIC_RENDER_RADIUS)) continue;
      const ground = this.rect(this.staticGroup, b, 3, block.isPlaza ? this.worldMaterials.grass : this.worldMaterials.pavement, -1);
      if (ground) ground.receiveShadow = true;
      for (const building of block.buildings) {
        if (building.code === player.insideLocationCode) {
          this.rect(this.staticGroup, building.bounds, 1, this.worldMaterials.pavement, 0);
          for (const wall of building.interior?.walls || []) this.rect(this.staticGroup, wall, 60, building.code === 'CASA-030' ? this.worldMaterials.brick : this.worldMaterials.plaster);
          for (const prop of building.interior?.props || []) this.rect(this.staticGroup, prop, 13, '#8b6552');
        } else this.facade(this.staticGroup, building, building.code === 'CASA-030',
          Math.hypot(b.x + b.w / 2 - player.x, b.y + b.h / 2 - player.y) > DETAIL_RENDER_RADIUS);
      }
      if (block.plaza) for (const prop of block.plaza.props || []) {
        const object = this.rect(this.staticGroup, prop, prop.kind === 'fountain' ? 17 : 11, prop.kind === 'fountain' ? '#88b8c5' : '#877766');
        if (object) object.castShadow = object.receiveShadow = true;
      }
      if (Math.hypot(b.x + b.w * 0.5 - originX, b.y + b.h * 0.5 - originY) < DETAIL_RENDER_RADIUS + 220) {
        this.addStreetLamp(this.staticGroup, b.x + 13, b.y + 13);
        this.addStreetLamp(this.staticGroup, b.x + b.w - 13, b.y + b.h - 13);
      }
    }
    this.sunOccluders = this.staticGroup.children.filter(object => object.castShadow);
    this.staticGroup.updateMatrixWorld(true);
    this.sunOcclusionTimer = 0;
  }

  makeVehicle(vehicle) {
    const group = new THREE.Group();
    this.dynamicGroup.add(group);
    const length = vehicle.length || 45, width = vehicle.width || 25;
    const kind = vehicle.kind || 'car', color = vehicle.color || '#e63946';
    if (kind === 'moto') group.scale.setScalar(0.72);
    const shadow = new THREE.Mesh(new THREE.CircleGeometry(1, 24), this.shadowMaterial);
    shadow.rotation.x = -Math.PI / 2;
    shadow.scale.set(length * (kind === 'moto' ? 0.7 : 0.75), kind === 'moto' ? 12 : width * 0.7, 1);
    shadow.position.y = 0.2;
    group.add(shadow);
    if (kind === 'car' || kind === 'van') {
      const van = kind === 'van';
      const carModel = vehicle.model === 'Cupê Esportivo' ? 'coupe'
        : vehicle.model === 'Compacto Retrô' ? 'compact' : 'sedan';
      const modelName = van ? 'van' : carModel;
      const asset = this.vehicleModels?.[modelName];
      if (asset) {
        const model = asset.scene.clone(true);
        const size = asset.bounds.getSize(new THREE.Vector3());
        const center = asset.bounds.getCenter(new THREE.Vector3());
        const scale = length * 2 / size.z;
        model.scale.setScalar(scale);
        model.rotation.y = Math.PI / 2;
        model.position.set(-center.x * scale, -asset.bounds.min.y * scale + 0.4, -center.z * scale);
        model.traverse(object => {
          if (!object.isMesh) return;
          object.castShadow = true;
          object.receiveShadow = true;
          object.userData.sharedVehicleAsset = true;
        });
        group.userData.vehicleModel = modelName;
        group.add(model);
        this.addVehicleLights(group, length, width, van ? 24 : 17);
        return group;
      }
      const atlas = this.carAtlases[carModel];
      const tint = new THREE.Color(color).lerp(new THREE.Color('#ffffff'), van ? 0.22 : 0.12);
      const sprite = new THREE.Mesh(
        new THREE.PlaneGeometry(1, 1),
        new THREE.MeshBasicMaterial({ map: van ? this.vanViews[0] : atlas, color: tint, transparent: true, depthWrite: false, side: THREE.DoubleSide, alphaTest: 0.04 }),
      );
      sprite.position.y = van ? VAN_VIEWS[0].centerY : CAR_BASELINES[carModel][0];
      sprite.scale.set(van ? VAN_VIEWS[0].width : CAR_VIEWS[0].width, van ? VAN_VIEWS[0].height : 100, 1);
      sprite.userData.van = van;
      sprite.userData.carModel = carModel;
      sprite.userData.viewIndex = -1;
      group.userData.vehicleSprite = sprite;
      group.add(sprite);
    } else if (kind === 'moto') {
      const rearX = -length * 0.48, frontX = length * 0.48;
      for (const x of [rearX, frontX]) {
        const tire = new THREE.Mesh(new THREE.TorusGeometry(9, 2.4, 10, 24), this.material('#1d1f23'));
        tire.position.set(x, 12, 0);
        group.add(tire);
        for (const z of [-2.2, 2.2]) {
          const rim = new THREE.Mesh(new THREE.TorusGeometry(6.5, 0.9, 8, 24), this.material('#a3aab0'));
          rim.position.set(x, 12, z); group.add(rim);
          for (let i = 0; i < 6; i++) {
            const angle = i * Math.PI / 3;
            this.rod(group, [x, 12, z], [x + Math.cos(angle) * 6, 12 + Math.sin(angle) * 6, z], 0.45, '#a3aab0');
          }
        }
        const hub = new THREE.Mesh(new THREE.CylinderGeometry(2.7, 2.7, 6, 14), this.material('#c0c6c8'));
        hub.rotation.x = Math.PI / 2; hub.position.set(x, 12, 0); group.add(hub);
        const fender = new THREE.Mesh(new THREE.TorusGeometry(12, 1.6, 6, 16, Math.PI), this.material(color));
        fender.position.set(x, 12, 0); group.add(fender);
      }
      for (const z of [-4.3, 4.3]) {
        this.rod(group, [frontX, 12, z], [frontX - 2, 32, z], 1.6, '#a8adb2');
        this.rod(group, [rearX, 12, z], [-6, 22, z], 1.4, '#9ba1a5');
        this.rod(group, [-6, 22, z], [6, 24, z], 1.8, '#444950');
        this.rod(group, [6, 24, z], [0, 15, z], 1.8, '#444950');
        this.rod(group, [0, 15, z], [-6, 22, z], 1.8, '#444950');
      }
      this.part(group, 11, 11, 10, '#454b51', -1, 17, 0);
      const engineCover = new THREE.Mesh(new THREE.CylinderGeometry(5, 5, 11, 14), this.material('#a5aaad'));
      engineCover.rotation.x = Math.PI / 2; engineCover.position.set(-1, 17, 0); group.add(engineCover);
      const tank = new THREE.Mesh(new THREE.SphereGeometry(7, 16, 12), this.material(color));
      tank.scale.set(1.35, 0.75, 0.9); tank.position.set(4, 27, 0); group.add(tank);
      this.part(group, 15, 3, 9, '#24262a', -9, 28, 0);
      this.part(group, 3, 2, 22, '#c2c5c7', frontX - 2, 33, 0);
      for (const z of [-10, 10]) this.part(group, 6, 3.2, 3.5, '#1e2023', frontX - 2, 33, z);
      this.rod(group, [-9, 16, 5.5], [7, 14, 5.5], 1.8, '#b5b9bb');
      this.part(group, 4, 5, 5, '#f9e4b0', frontX + 2, 29, 0, true);
      this.part(group, 3, 4, 5, '#af2927', rearX - 4, 28, 0, true);
    } else {
      const bodyHeight = kind === 'van' ? 29 : 16;
      this.part(group, length, bodyHeight, width, color, 0, 18, 0);
      this.part(group, length * 0.48, kind === 'van' ? 25 : 14, width * 0.82, kind === 'van' ? color : '#35495e', -length * 0.04, bodyHeight + 16, 0);
      this.part(group, 2, 12, width * 0.65, '#9ac4d1', length * 0.21, bodyHeight + 15, 0);
      this.part(group, 2, 12, width * 0.65, '#9ac4d1', -length * 0.28, bodyHeight + 15, 0);
      for (const z of [-width * 0.43, width * 0.43])
        this.part(group, length * 0.4, 10, 2, '#7294a5', -length * 0.04, bodyHeight + 17, z);
      this.part(group, 4, 6, width * 0.85, '#d7d9d8', length * 0.51, 12, 0);
      this.part(group, 4, 6, width * 0.85, '#d7d9d8', -length * 0.51, 12, 0);
      for (const x of [-length * 0.3, length * 0.3]) for (const z of [-width * 0.52, width * 0.52]) {
        const tire = new THREE.Mesh(new THREE.CylinderGeometry(7, 7, 6, 12), this.material('#191b20'));
        tire.rotation.x = Math.PI / 2; tire.position.set(x, 10, z); group.add(tire);
        const hub = new THREE.Mesh(new THREE.CylinderGeometry(3.5, 3.5, 6.5, 12), this.material('#aab1b8'));
        hub.rotation.x = Math.PI / 2; hub.position.set(x, 10, z); group.add(hub);
      }
      for (const z of [-width * 0.32, width * 0.32]) {
        this.part(group, 3, 5, 6, '#f9e4b0', length * 0.5 + 1, 18, z, true);
        this.part(group, 3, 5, 6, '#af2927', -length * 0.5 - 1, 18, z, true);
      }
    }
    if (kind === 'car' || kind === 'van' || kind === 'moto') {
      this.addVehicleLights(group, length, width, kind === 'moto' ? 27 : kind === 'van' ? 24 : 17);
    }
    return group;
  }

  addMotorcycleRider(group) {
    if (group.userData.rider || !this.peopleModels || !this.peopleClips?.crouch) return;
    const person = cloneSkeleton(this.peopleModels[0].scene);
    person.traverse(object => {
      if (!object.isMesh) return;
      object.material = new THREE.MeshLambertMaterial({ map: this.peopleSkins[3], side: THREE.DoubleSide });
      object.frustumCulled = false;
    });
    const mixer = new THREE.AnimationMixer(person);
    mixer.clipAction(this.peopleClips.crouch).play();
    mixer.update(this.peopleClips.crouch.duration * 0.5);
    person.updateMatrixWorld(true);
    person.traverse(object => {
      if (!object.isSkinnedMesh) return;
      object.skeleton.update();
      object.computeBoundingBox();
    });
    const bounds = new THREE.Box3().setFromObject(person);
    const scale = 35 / Math.max(bounds.max.y - bounds.min.y, 0.001);
    person.scale.multiplyScalar(scale);
    person.position.set(-8, 14 - bounds.min.y * scale, 0);
    person.rotation.y = Math.PI / 2;
    group.add(person);
    group.userData.rider = person;
  }

  updateVehicleSprite(group, vehicle) {
    const sprite = group.userData.vehicleSprite;
    if (!sprite) return;
    const relative = Math.atan2(this.camera.position.z - vehicle.y, this.camera.position.x - vehicle.x) - vehicle.angle;
    const wrapped = Math.atan2(Math.sin(relative), Math.cos(relative));
    const absolute = Math.abs(wrapped);
    const index = absolute < Math.PI / 8 ? 0 : absolute < 3 * Math.PI / 8 ? 1
      : absolute < 5 * Math.PI / 8 ? 2 : absolute < 7 * Math.PI / 8 ? 3 : 4;
    if (sprite.userData.viewIndex !== index) {
      if (sprite.userData.van) {
        const view = VAN_VIEWS[index];
        sprite.material.map = this.vanViews[index];
        sprite.material.needsUpdate = true;
        sprite.scale.set(view.width, view.height, 1);
        sprite.position.y = view.centerY;
      } else {
        const view = CAR_VIEWS[index];
        const uv = sprite.geometry.attributes.uv;
        uv.setX(0, view.left / 2172); uv.setX(1, view.right / 2172);
        uv.setX(2, view.left / 2172); uv.setX(3, view.right / 2172);
        uv.needsUpdate = true;
        sprite.scale.set(view.width, 100, 1);
        sprite.position.y = CAR_BASELINES[sprite.userData.carModel][index];
      }
      sprite.userData.viewIndex = index;
    }
    sprite.scale.x = (sprite.userData.van ? VAN_VIEWS[index] : CAR_VIEWS[index]).width * (wrapped > 0 ? -1 : 1);
    // Keep the fallback billboard vertical even while the player's head rolls in a fall.
    const look = this.camera.getWorldDirection(new THREE.Vector3());
    sprite.rotation.set(0, Math.atan2(-look.x, -look.z), 0);
  }

  discardVehicle(group) {
    group.traverse(object => {
      if (object.isSkinnedMesh) object.material.dispose();
      if (object.isMesh && !object.userData.sharedVehicleAsset) object.geometry?.dispose();
    });
    group.userData.vehicleSprite?.material.dispose();
    this.dynamicGroup.remove(group);
  }

  makeNpc(npc) {
    if (!this.peopleModels || !this.peopleClips?.idle || !this.peopleClips?.walk) return null;
    const group = new THREE.Group();
    this.dynamicGroup.add(group);
    const mago = npc.npc === 'mago-dev';
    const seed = String(npc.id || npc.npc || Math.floor(npc.x * 11 + npc.y * 13));
    let hash = 0;
    for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) | 0;
    const index = Math.abs(hash);
    const source = this.peopleModels[mago ? 0 : index % this.peopleModels.length];
    const person = cloneSkeleton(source.scene);
    person.traverse(object => {
      if (!object.isMesh) return;
      object.material = new THREE.MeshLambertMaterial({
        map: this.peopleSkins[mago ? 0 : index % this.peopleSkins.length],
        side: THREE.DoubleSide,
      });
      object.frustumCulled = false;
    });
    group.add(person);
    const mixer = new THREE.AnimationMixer(person);
    const idle = mixer.clipAction(this.peopleClips.idle); idle.play();
    const walk = mixer.clipAction(this.peopleClips.walk); walk.play(); walk.setEffectiveWeight(0);
    mixer.update(0.016);
    person.updateMatrixWorld(true);
    // Skinned meshes retain their bind-pose bounds until recomputed. Measure
    // the animated pose so every character ends up at the same street scale.
    person.traverse(object => {
      if (!object.isSkinnedMesh) return;
      object.skeleton.update();
      object.computeBoundingBox();
    });
    const bounds = new THREE.Box3().setFromObject(person);
    const scale = (mago ? 44 : 38) / Math.max(bounds.max.y - bounds.min.y, 0.001);
    person.scale.multiplyScalar(scale);
    person.position.y = -bounds.min.y * scale;
    if (mago) {
      const hat = new THREE.Mesh(new THREE.ConeGeometry(14, 26, 10), this.material('#382451'));
      hat.position.y = 57; group.add(hat);
      this.part(group, 31, 2, 31, '#9d60d6', 0, 45, 0, true);
      const light = new THREE.PointLight('#a565ff', 40, 90);
      light.position.y = 50; group.add(light);
    }
    return { group, mixer, idle, walk, x: npc.x, y: npc.y };
  }

  updateEntities(engine) {
    const player = engine.player;
    const visibleVehicles = new Set();
    for (const vehicle of engine.vehicles) {
      if (Math.hypot(vehicle.x - player.x, vehicle.y - player.y) > 1050) continue;
      const id = vehicle.id;
      visibleVehicles.add(id);
      let mesh = this.vehicleMeshes.get(id);
      if (mesh && this.vehicleModels && mesh.userData.vehicleSprite && (vehicle.kind === 'car' || vehicle.kind === 'van')) {
        this.discardVehicle(mesh);
        this.vehicleMeshes.delete(id);
        mesh = null;
      }
      if (!mesh) { mesh = this.makeVehicle(vehicle); this.vehicleMeshes.set(id, mesh); }
      mesh.position.set(vehicle.x, 0, vehicle.y);
      mesh.rotation.y = mesh.userData.vehicleSprite ? 0 : -vehicle.angle;
      if (vehicle.kind === 'moto') this.addMotorcycleRider(mesh);
      mesh.visible = id !== player.inVehicleId;
    }
    for (const [id, mesh] of this.vehicleMeshes) if (!visibleVehicles.has(id)) {
      this.discardVehicle(mesh);
      this.vehicleMeshes.delete(id);
    }
    const visibleNpcs = new Set();
    for (const npc of [...(engine.trafficManager?.pedestrians || []), ...engine.encounterNpcs]) {
      if (npc.location && npc.location !== player.insideLocationCode) continue;
      if (Math.hypot(npc.x - player.x, npc.y - player.y) > 600) continue;
      const id = npc.id || npc;
      visibleNpcs.add(id);
      let entry = this.npcMeshes.get(id);
      if (!entry) {
        entry = this.makeNpc(npc);
        if (!entry) continue;
        this.npcMeshes.set(id, entry);
      }
      entry.group.position.set(npc.x, 0, npc.y);
      if (Number.isFinite(npc.angle)) entry.group.rotation.y = Math.PI / 2 - npc.angle;
      const movement = Math.hypot(npc.x - entry.x, npc.y - entry.y);
      const walking = movement > 0.1;
      entry.idle.setEffectiveWeight(walking ? 0 : 1);
      entry.walk.setEffectiveWeight(walking ? 1 : 0);
      entry.x = npc.x; entry.y = npc.y;
      entry.mixer.update(Math.min(0.05, Math.max(0.001, engine.elapsedTime - (entry.lastTime ?? engine.elapsedTime))));
      entry.lastTime = engine.elapsedTime;
    }
    for (const [id, entry] of this.npcMeshes) if (!visibleNpcs.has(id)) {
      entry.mixer.stopAllAction();
      entry.group.traverse(object => { if (object.isSkinnedMesh) object.material.dispose(); });
      this.dynamicGroup.remove(entry.group);
      this.npcMeshes.delete(id);
    }
  }

  drawSunRays(width, height, dt, fade = 1) {
    const pixelRatio = this.renderer.getPixelRatio();
    const canvas = this.sunRaysCanvas;
    const context = this.sunRaysContext;
    const targetWidth = Math.round(width * pixelRatio);
    const targetHeight = Math.round(height * pixelRatio);
    if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
      canvas.width = targetWidth;
      canvas.height = targetHeight;
    }
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    context.clearRect(0, 0, width, height);
    if (!this.sunSprite.visible || fade <= 0) return;

    this.camera.updateMatrixWorld(true);
    const toSun = this.sunSprite.position.clone().sub(this.camera.position);
    const distance = toSun.length();
    const direction = toSun.clone().normalize();
    const facing = this.camera.getWorldDirection(new THREE.Vector3()).dot(direction);
    if (facing < 0.55) return;
    const projected = this.sunSprite.position.clone().project(this.camera);
    if (Math.abs(projected.x) > 1.25 || Math.abs(projected.y) > 1.25) return;
    const sunX = (projected.x * 0.5 + 0.5) * width;
    const sunY = (0.5 - projected.y * 0.5) * height;
    this.sunOcclusionTimer -= dt;
    if (this.sunOcclusionTimer <= 0) {
      this.sunRaycaster.set(this.camera.position, direction);
      this.sunRaycaster.near = 2;
      this.sunRaycaster.far = distance - 80;
      this.sunUnblocked = this.sunRaycaster.intersectObjects(this.sunOccluders, false).length === 0 ? 1 : 0;
      this.sunOcclusionTimer = 0.1;
    }
    this.sunVisibility += (this.sunUnblocked - this.sunVisibility) * (1 - Math.exp(-dt * 10));
    const edge = 1 - smoothstep(0.72, 1.22, Math.max(Math.abs(projected.x), Math.abs(projected.y)));
    const strength = smoothstep(0.55, 0.95, facing) * edge * this.sunVisibility
      * this.sunSprite.material.opacity * fade;
    if (strength < 0.01) return;

    const radius = Math.min(width, height) * 0.75;
    const glow = context.createRadialGradient(sunX, sunY, 2, sunX, sunY, radius);
    glow.addColorStop(0, `rgba(255,245,217,${0.4 * strength})`);
    glow.addColorStop(0.15, `rgba(255,224,160,${0.16 * strength})`);
    glow.addColorStop(0.5, `rgba(255,210,136,${0.055 * strength})`);
    glow.addColorStop(1, 'rgba(255,210,136,0)');
    context.fillStyle = glow;
    context.fillRect(sunX - radius, sunY - radius, radius * 2, radius * 2);
    for (let index = 0; index < 22; index++) {
      const angle = index * Math.PI * 2 / 22 + Math.sin(index * 7.1) * 0.09;
      const length = radius * (0.6 + (index * 13 % 9) / 13);
      const halfWidth = 5 + (index * 7 % 5) * 3;
      context.save();
      context.translate(sunX, sunY);
      context.rotate(angle);
      const ray = context.createLinearGradient(0, 0, length, 0);
      ray.addColorStop(0, `rgba(255,249,219,${0.08 * strength})`);
      ray.addColorStop(0.35, `rgba(255,231,180,${0.04 * strength})`);
      ray.addColorStop(1, 'rgba(255,220,165,0)');
      context.fillStyle = ray;
      context.beginPath();
      context.moveTo(0, 0);
      context.lineTo(length * 0.4, -halfWidth);
      context.lineTo(length, 0);
      context.lineTo(length * 0.4, halfWidth);
      context.closePath();
      context.fill();
      context.restore();
    }
    const streak = context.createLinearGradient(sunX - radius, sunY, sunX + radius, sunY);
    streak.addColorStop(0, 'rgba(255,234,180,0)');
    streak.addColorStop(0.5, `rgba(255,246,211,${0.15 * strength})`);
    streak.addColorStop(1, 'rgba(255,234,180,0)');
    context.fillStyle = streak;
    context.fillRect(sunX - radius, sunY - 2, radius * 2, 4);
  }

  show() {
    this.renderer.domElement.hidden = false;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.opacity = '1';
    this.renderer.domElement.style.filter = '';
    this.sunRaysCanvas.hidden = false;
    this.sunRaysCanvas.style.opacity = '1';
    this.canvas.style.display = 'none';
  }

  hide() {
    this.renderer.domElement.hidden = true;
    this.renderer.domElement.style.display = 'none';
    this.renderer.domElement.style.opacity = '1';
    this.renderer.domElement.style.filter = '';
    this.sunRaysCanvas.hidden = true;
    this.sunRaysCanvas.style.opacity = '1';
    this.cockpitOverlay.hidden = true;
    this.cockpitOverlay.style.opacity = '1';
    this.gaugeCanvas.hidden = true;
    this.speedCanvas.hidden = true;
    this.crackCanvas.hidden = true;
    this.viewVehicleId = null;
    this.yawOffset = 0;
    this.pitch = 0;
    this.canvas.style.display = '';
    this.canvas.style.visibility = '';
    if (document.pointerLockElement === this.renderer.domElement) document.exitPointerLock?.();
  }

  render(engine) {
    const player = engine.player;
    const deathProgress = engine.deathSequence
      ? clamp(engine.deathSequence.timer / engine.deathSequence.duration, 0, 1)
      : player.isDead ? 1 : 0;
    const deathRise = smoothstep(0.08, 0.88, deathProgress);
    const now = Number.isFinite(engine.elapsedTime) ? engine.elapsedTime : 0;
    const dt = this.lastRenderTime == null ? 0.016 : clamp(now - this.lastRenderTime, 0.001, 0.08);
    this.lastRenderTime = now;
    this.neighborhood(player);
    this.worldMaterials.waterTexture.offset.x += 0.00016;
    this.worldMaterials.waterTexture.offset.y += 0.00008;
    this.updateEntities(engine);
    const currentVehicle = engine.vehicles.find(vehicle => vehicle.id === player.inVehicleId);
    if (this.viewVehicleId !== (currentVehicle?.id ?? null)) {
      this.viewVehicleId = currentVehicle?.id ?? null;
      this.yawOffset = 0;
      this.pitch = 0;
      this.displaySpeed = 0;
      this.displayRev = 0;
      this.lastVehicleSpeed = 0;
    }
    const cockpitKind = currentVehicle?.kind === 'moto' ? 'moto' : 'car';
    const steeringFrame = engine.steeringInput < -0.1 ? 'left' : engine.steeringInput > 0.1 ? 'right' : 'center';
    if (currentVehicle && (this.cockpitOverlay.dataset.kind !== cockpitKind || this.cockpitOverlay.dataset.frame !== steeringFrame)) {
      this.cockpitOverlay.src = this.cockpitImages[cockpitKind][steeringFrame];
      this.cockpitOverlay.dataset.kind = cockpitKind;
      this.cockpitOverlay.dataset.frame = steeringFrame;
    }
    this.cockpitOverlay.hidden = !currentVehicle || deathProgress > 0.28;
    this.cockpitOverlay.style.opacity = String(1 - smoothstep(0.02, 0.28, deathProgress));
    const cockpitLeftPercent = currentVehicle
      ? cockpitKind === 'moto' ? -45 * this.yawOffset / VEHICLE_LOOK_LIMIT : -37.5 * (1 + this.yawOffset / VEHICLE_LOOK_LIMIT)
      : 0;
    this.cockpitOverlay.style.left = `${cockpitLeftPercent}%`;
    const width = this.renderer.domElement.clientWidth || innerWidth;
    const height = this.renderer.domElement.clientHeight || innerHeight;
    this.drawGauges(currentVehicle, cockpitKind, cockpitLeftPercent, width, height, dt);
    this.drawGlassCracks(currentVehicle && deathProgress < 0.28 ? currentVehicle : null,
      cockpitKind, width, height);
    if (deathProgress > 0.08) this.gaugeCanvas.hidden = true;
    if (this.renderer.domElement.width !== Math.round(width * this.renderer.getPixelRatio()) ||
        this.renderer.domElement.height !== Math.round(height * this.renderer.getPixelRatio())) {
      this.renderer.setSize(width, height, false);
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
    }
    const maxSpeed = currentVehicle?.kind === 'moto' ? 480 : currentVehicle?.kind === 'van' ? 340 : 420;
    const speedTarget = currentVehicle ? clamp(Math.abs(currentVehicle.speed || 0) / maxSpeed, 0, 1) : 0;
    this.speedFeel += (speedTarget - this.speedFeel) * (1 - Math.exp(-dt * 4));
    this.drawSpeedStreaks(width, height, now, this.speedFeel, currentVehicle);
    if (deathProgress > 0.08) this.speedCanvas.hidden = true;
    const baseFieldOfView = currentVehicle?.kind === 'car' ? 60 : currentVehicle?.kind === 'van' ? 62
      : currentVehicle?.kind === 'moto' ? 64 : 66;
    const fieldOfView = baseFieldOfView + this.speedFeel * (currentVehicle?.kind === 'moto' ? 8 : 6)
      + deathRise * 4;
    if (this.camera.fov !== fieldOfView) {
      this.camera.fov = fieldOfView;
      this.camera.updateProjectionMatrix();
    }
    // The mouse looks through the windows without steering the vehicle.
    // Keep the camera heading relative to the car while steering remains on input.moveX.
    const angle = (currentVehicle?.angle ?? player.angle) + this.yawOffset;
    const falling = !currentVehicle && Boolean(player.ejected?.active || player.knockdownTimer > 0 || player.sinking?.active);
    if (falling && !this.wasFalling) {
      const ejected = player.ejected;
      const side = (ejected?.vx || 0) * -Math.sin(player.angle) + (ejected?.vy || 0) * Math.cos(player.angle);
      this.fallSign = side < 0 ? -1 : 1;
      this.fallAge = 0;
    }
    this.wasFalling = falling;
    if (falling) this.fallAge += dt;
    this.fallAmount += ((falling ? 1 : 0) - this.fallAmount) * (1 - Math.exp(-dt * (falling ? 7 : 2.8)));
    const baseEyeHeight = currentVehicle?.kind === 'moto' ? 30 : currentVehicle?.kind === 'van' ? 40
      : currentVehicle?.kind === 'car' ? 24 : 34;
    const vibration = currentVehicle ? Math.sin(now * (8 + Math.abs(currentVehicle.speed || 0) * 0.04)) * this.speedFeel * 0.7 : 0;
    const eyeHeight = baseEyeHeight - this.fallAmount * 29 * (1 - deathRise)
      + vibration * (1 - deathRise) + deathRise * 580;
    const viewPitch = currentVehicle ? -0.03 - this.speedFeel * 0.012 : this.pitch - this.fallAmount * 0.32;
    const seatOffset = currentVehicle && currentVehicle.kind !== 'moto'
      ? Math.min(9, (currentVehicle.width || 25) * 0.28) : 0;
    const heading = currentVehicle?.angle ?? player.angle;
    const cameraX = player.x + Math.sin(heading) * seatOffset * (1 - deathRise);
    const cameraZ = player.y - Math.cos(heading) * seatOffset * (1 - deathRise);
    this.camera.position.set(cameraX, eyeHeight, cameraZ);
    const lookDown = smoothstep(0.15, 0.92, deathProgress);
    const lookDirection = new THREE.Vector3(Math.cos(angle), Math.tan(viewPitch), Math.sin(angle))
      .normalize().lerp(new THREE.Vector3(0, -1, 0), lookDown).normalize();
    this.camera.up.set(Math.cos(angle) * lookDown, 1 - lookDown, Math.sin(angle) * lookDown).normalize();
    this.camera.lookAt(cameraX + lookDirection.x * 100, eyeHeight + lookDirection.y * 100,
      cameraZ + lookDirection.z * 100);
    if (this.fallAmount > 0.001 && deathRise < 1) {
      const impactWobble = Math.sin(this.fallAge * 10) * Math.exp(-this.fallAge * 2.1) * 0.22;
      this.camera.rotateZ(this.fallSign * this.fallAmount * (0.74 + impactWobble) * (1 - deathRise));
    }
    this.landscapeGroup.position.set(cameraX, 0, cameraZ);
    this.updateDayNight(engine.elapsedTime, cameraX, cameraZ, eyeHeight);
    this.updateNightLights(engine, cameraX, cameraZ);
    for (const vehicle of engine.vehicles) {
      const group = this.vehicleMeshes.get(vehicle.id);
      if (group?.visible && group.userData.vehicleSprite) this.updateVehicleSprite(group, vehicle);
    }
    this.renderer.domElement.style.filter = deathProgress > 0
      ? `grayscale(${deathProgress.toFixed(3)}) brightness(${(1 - deathProgress * 0.14).toFixed(3)})` : '';
    this.drawSunRays(width, height, dt, 1 - deathRise);
    this.renderer.render(this.scene, this.camera);
  }
}
