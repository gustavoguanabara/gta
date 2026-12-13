import * as THREE from '../vendor/three.module.js';

function texture(draw, size = 256, repeat = 4) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d');
  draw(context, size);
  const result = new THREE.CanvasTexture(canvas);
  result.wrapS = result.wrapT = THREE.RepeatWrapping;
  result.repeat.set(repeat, repeat);
  result.colorSpace = THREE.SRGBColorSpace;
  result.anisotropy = 4;
  return result;
}

function random(seed) {
  let value = seed;
  return () => {
    value = (value * 1664525 + 1013904223) >>> 0;
    return value / 4294967296;
  };
}

export function createWorldMaterials() {
  const asphalt = texture((ctx, size) => {
    const rand = random(143);
    ctx.fillStyle = '#4b4e54'; ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 5000; i++) {
      const shade = 50 + Math.floor(rand() * 56);
      ctx.fillStyle = `rgba(${shade},${shade},${shade + 2},0.36)`;
      const x = rand() * size, y = rand() * size, r = 0.5 + rand() * 2;
      ctx.fillRect(x, y, r, r);
    }
    ctx.strokeStyle = '#393e45'; ctx.lineWidth = 1.4;
    for (let i = 0; i < 7; i++) {
      let x = rand() * size, y = rand() * size;
      ctx.beginPath(); ctx.moveTo(x, y);
      for (let j = 0; j < 4; j++) { x += (rand() - 0.5) * 20; y += rand() * 14; ctx.lineTo(x, y); }
      ctx.stroke();
    }
  }, 256, 5);
  const pavement = texture((ctx, size) => {
    const rand = random(23);
    ctx.fillStyle = '#a6a6a2'; ctx.fillRect(0, 0, size, size);
    ctx.strokeStyle = '#7d8180'; ctx.lineWidth = 2;
    for (let x = 0; x <= size; x += 64) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, size); ctx.stroke(); }
    for (let y = 0; y <= size; y += 64) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(size, y); ctx.stroke(); }
    for (let i = 0; i < 1200; i++) {
      ctx.fillStyle = rand() > 0.5 ? '#b6b8b4' : '#90948f';
      ctx.fillRect(rand() * size, rand() * size, 1 + rand() * 2, 1 + rand() * 2);
    }
  }, 256, 3);
  const plaster = texture((ctx, size) => {
    const rand = random(77);
    ctx.fillStyle = '#ddd0b8'; ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 6000; i++) {
      const n = Math.floor(145 + rand() * 80);
      ctx.fillStyle = `rgba(${n},${n - 10},${n - 20},0.18)`;
      ctx.fillRect(rand() * size, rand() * size, 1 + rand() * 3, 1 + rand() * 3);
    }
    ctx.strokeStyle = '#b7ac99'; ctx.lineWidth = 1;
    for (let y = 0; y < size; y += 62) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(size, y); ctx.stroke(); }
  }, 256, 2);
  const brick = texture((ctx, size) => {
    const rand = random(992);
    ctx.fillStyle = '#74504a'; ctx.fillRect(0, 0, size, size);
    const h = 32, w = 64;
    for (let row = 0; row < size / h + 1; row++) for (let col = -1; col < size / w + 1; col++) {
      const x = col * w + (row % 2) * w / 2, y = row * h;
      const n = Math.floor(rand() * 25);
      ctx.fillStyle = `rgb(${139 + n},${83 + n},${67 + n})`;
      ctx.fillRect(x + 2, y + 2, w - 4, h - 4);
    }
  }, 256, 2);
  const grass = texture((ctx, size) => {
    const rand = random(202);
    ctx.fillStyle = '#697f5a'; ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 5000; i++) {
      ctx.fillStyle = rand() > 0.5 ? '#82956b' : '#526a4c';
      ctx.fillRect(rand() * size, rand() * size, 1 + rand() * 3, 1 + rand() * 6);
    }
  }, 256, 6);
  const water = texture((ctx, size) => {
    const rand = random(219);
    ctx.fillStyle = '#207da7'; ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 120; i++) {
      const x = rand() * size, y = rand() * size;
      ctx.strokeStyle = rand() > 0.7 ? '#8fd4df' : '#318eb4';
      ctx.globalAlpha = 0.3 + rand() * 0.4;
      ctx.lineWidth = 1 + rand() * 2;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.quadraticCurveTo(x + 12, y - 4, x + 30 + rand() * 24, y); ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }, 256, 8);
  const sky = texture(() => {}, 512, 1);
  sky.mapping = THREE.UVMapping;
  const skyContext = sky.image.getContext('2d');
  const skySize = sky.image.width;
  const skyRandom = random(50);
  const clouds = Array.from({ length: 40 }, () => ({
    x: skyRandom() * skySize, y: skyRandom() * skySize * 0.6,
    width: 15 + skyRandom() * 30, height: 3 + skyRandom() * 7,
  }));
  const stars = Array.from({ length: 100 }, () => ({
    x: skyRandom() * skySize, y: skyRandom() * skySize * 0.62,
    radius: 0.13 + skyRandom() * 0.32,
  }));
  const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  const mix = (a, b, t) => a.map((channel, i) => channel + (b[i] - channel) * t);
  const css = channels => `rgb(${channels.map(channel => Math.round(channel)).join(',')})`;
  const updateSky = (daylight, twilight) => {
    const top = mix(mix(rgb('#07162b'), rgb('#3e82bd'), daylight), rgb('#674d80'), twilight * 0.78);
    const middle = mix(mix(rgb('#152d4b'), rgb('#8dc2e3'), daylight), rgb('#bc6174'), twilight);
    const horizon = mix(mix(rgb('#29394f'), rgb('#d7e5e3'), daylight), rgb('#e97768'), twilight);
    const gradient = skyContext.createLinearGradient(0, 0, 0, skySize);
    gradient.addColorStop(0, css(top));
    gradient.addColorStop(0.55, css(middle));
    gradient.addColorStop(1, css(horizon));
    skyContext.fillStyle = gradient;
    skyContext.fillRect(0, 0, skySize, skySize);
    skyContext.fillStyle = `rgba(255,255,255,${0.025 + daylight * 0.095})`;
    for (const cloud of clouds) {
      skyContext.beginPath();
      skyContext.ellipse(cloud.x, cloud.y, cloud.width, cloud.height, 0, 0, Math.PI * 2);
      skyContext.fill();
    }
    if (daylight < 0.2 && twilight < 0.35) {
      skyContext.fillStyle = `rgba(235,244,255,${(0.2 - daylight) * (1 - twilight) * 3})`;
      for (const star of stars) {
        skyContext.beginPath();
        skyContext.arc(star.x, star.y, star.radius, 0, Math.PI * 2);
        skyContext.fill();
      }
    }
    sky.needsUpdate = true;
  };
  updateSky(1, 0);
  return {
    asphalt: new THREE.MeshLambertMaterial({ map: asphalt }),
    pavement: new THREE.MeshLambertMaterial({ map: pavement }),
    plaster: new THREE.MeshLambertMaterial({ map: plaster }),
    brick: new THREE.MeshLambertMaterial({ map: brick }),
    grass: new THREE.MeshLambertMaterial({ map: grass }),
    water: new THREE.MeshLambertMaterial({ map: water }),
    sky,
    updateSky,
    waterTexture: water,
  };
}
