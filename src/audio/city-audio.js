const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

export function getAmbientLevels(x, y, worldWidth, worldHeight, elapsedTime) {
  const edgeDistance = Math.min(x, y, worldWidth - x, worldHeight - y);
  const sea = clamp((520 - edgeDistance) / 430, 0, 1);
  const phase = (0.18 + elapsedTime / 600) % 1;
  const altitude = Math.sin(phase * Math.PI * 2);
  const crickets = clamp((0.26 - altitude) / 0.42, 0, 1) * (1 - sea * 0.42);
  return { city: 1 - sea * 0.3, sea, crickets };
}

export class CityAudio {
  constructor() {
    this.context = null;
    this.nextCricket = 0;
    this.nextNpcHorn = 0;
    this.lastPlayerHorn = -Infinity;
    this.onGesture = () => this.start();
    window.addEventListener('pointerdown', this.onGesture, { passive: true });
    window.addEventListener('keydown', this.onGesture);
  }

  start() {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) return;
    if (this.context) {
      if (this.context.state === 'suspended') this.context.resume().catch(() => {});
      return;
    }
    try {
      const ctx = new Context();
      this.context = ctx;
      this.master = ctx.createGain();
      this.master.gain.value = 0.8;
      this.master.connect(ctx.destination);
      const noiseBuffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const data = noiseBuffer.getChannelData(0);
      for (let index = 0; index < data.length; index++) data[index] = Math.random() * 2 - 1;
      const makeNoise = (filterType, frequency) => {
        const source = ctx.createBufferSource();
        source.buffer = noiseBuffer;
        source.loop = true;
        const filter = ctx.createBiquadFilter();
        filter.type = filterType;
        filter.frequency.value = frequency;
        const gain = ctx.createGain();
        gain.gain.value = 0;
        source.connect(filter).connect(gain).connect(this.master);
        source.start();
        return { source, gain };
      };
      this.cityNoise = makeNoise('lowpass', 340);
      this.cityTrafficNoise = makeNoise('bandpass', 900);
      this.seaNoise = makeNoise('bandpass', 560);
      this.voices = Array.from({ length: 4 }, () => {
        const oscillator = ctx.createOscillator();
        oscillator.type = 'sawtooth';
        oscillator.frequency.value = 75;
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 260;
        const gain = ctx.createGain();
        gain.gain.value = 0;
        const panner = ctx.createStereoPanner();
        oscillator.connect(filter).connect(gain).connect(panner).connect(this.master);
        oscillator.start();
        return { oscillator, filter, gain, panner };
      });
      ctx.resume().catch(() => {});
    } catch (error) {
      console.warn('[CityAudio] Áudio indisponível', error);
      this.context = null;
    }
  }

  horn(vehicle, player, volume = 1) {
    const ctx = this.context;
    if (!ctx || ctx.state !== 'running') return;
    const distance = vehicle && player ? Math.hypot(vehicle.x - player.x, vehicle.y - player.y) : 0;
    const loudness = volume * Math.pow(clamp(1 - distance / 430, 0, 1), 2);
    if (loudness < 0.015) return;
    const now = ctx.currentTime;
    const output = ctx.createGain();
    output.gain.setValueAtTime(0.0001, now);
    output.gain.exponentialRampToValueAtTime(0.08 * loudness, now + 0.035);
    output.gain.setValueAtTime(0.08 * loudness, now + 0.21);
    output.gain.exponentialRampToValueAtTime(0.0001, now + 0.38);
    const panner = ctx.createStereoPanner();
    if (vehicle && player) {
      const dx = vehicle.x - player.x, dy = vehicle.y - player.y;
      panner.pan.value = clamp((-Math.sin(player.angle) * dx + Math.cos(player.angle) * dy) / 260, -0.85, 0.85);
    }
    output.connect(panner).connect(this.master);
    for (const frequency of [330, 440]) {
      const oscillator = ctx.createOscillator();
      oscillator.type = 'triangle';
      oscillator.frequency.value = frequency;
      oscillator.connect(output);
      oscillator.start(now);
      oscillator.stop(now + 0.4);
      oscillator.onended = () => oscillator.disconnect();
    }
    setTimeout(() => { output.disconnect(); panner.disconnect(); }, 500);
  }

  playerHorn(vehicle, player) {
    if (!vehicle) return;
    if (!this.context) this.start();
    if (!this.context) return;
    if (this.context.state === 'suspended') {
      this.context.resume().then(() => this.playerHorn(vehicle, player)).catch(() => {});
      return;
    }
    if (this.context.currentTime - this.lastPlayerHorn < 0.4) return;
    this.lastPlayerHorn = this.context.currentTime;
    this.horn(vehicle, player, 1);
  }

  #chirp(level) {
    const ctx = this.context;
    const now = ctx.currentTime;
    const gain = ctx.createGain();
    const peak = 0.012 * level;
    gain.gain.setValueAtTime(0.0001, now);
    for (let index = 0; index < 3; index++) {
      const start = now + index * 0.105;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(peak, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.075);
    }
    const oscillator = ctx.createOscillator();
    oscillator.type = 'sine';
    oscillator.frequency.value = 4100 + Math.random() * 900;
    oscillator.connect(gain).connect(this.master);
    oscillator.start(now);
    oscillator.stop(now + 0.33);
    oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
  }

  #maybeNpcHorn(engine, now) {
    if (now < this.nextNpcHorn) return;
    const player = engine.player;
    for (const vehicle of engine.vehicles) {
      if (vehicle.driver !== 'npc' || Math.abs(vehicle.speed || 0) > 22) continue;
      if (Math.hypot(vehicle.x - player.x, vehicle.y - player.y) > 330) continue;
      const blocked = engine.vehicles.some(other => {
        if (other === vehicle) return false;
        const dx = other.x - vehicle.x, dy = other.y - vehicle.y;
        const ahead = dx * Math.cos(vehicle.angle) + dy * Math.sin(vehicle.angle);
        const beside = Math.abs(-dx * Math.sin(vehicle.angle) + dy * Math.cos(vehicle.angle));
        return ahead > 8 && ahead < 75 && beside < 24;
      });
      if (blocked) {
        this.horn(vehicle, player, 0.65);
        this.nextNpcHorn = now + 6 + Math.random() * 5;
        return;
      }
    }
    this.nextNpcHorn = now + 2;
  }

  update(engine) {
    const ctx = this.context;
    if (!ctx || ctx.state !== 'running' || !engine.cityMap || !engine.player) return;
    const now = ctx.currentTime;
    const player = engine.player;
    const levels = getAmbientLevels(player.x, player.y,
      engine.cityMap.worldWidth, engine.cityMap.worldHeight, engine.elapsedTime);
    const sceneVolume = engine.paused || engine.cutscene?.active ? 0.22 : engine.player.isDead ? 0.35 : 1;
    const trafficSwell = 0.68 + 0.32 * Math.sin(now * 0.42) ** 2;
    this.cityNoise.gain.gain.setTargetAtTime(0.22 * levels.city * sceneVolume, now, 0.7);
    this.cityTrafficNoise.gain.gain.setTargetAtTime(0.17 * levels.city * trafficSwell * sceneVolume, now, 0.8);
    const waves = 0.62 + 0.38 * Math.sin(now * 1.7) ** 2;
    this.seaNoise.gain.gain.setTargetAtTime(0.17 * levels.sea * waves * sceneVolume, now, 0.8);
    const nearby = [...engine.vehicles]
      .map(vehicle => ({ vehicle, distance: Math.hypot(vehicle.x - player.x, vehicle.y - player.y) }))
      .filter(entry => entry.distance < 430)
      .sort((a, b) => (a.vehicle.id === player.inVehicleId ? -1 : b.vehicle.id === player.inVehicleId ? 1 : a.distance - b.distance));
    for (let index = 0; index < this.voices.length; index++) {
      const voice = this.voices[index];
      const entry = nearby[index];
      const vehicle = entry?.vehicle;
      const speed = Math.abs(vehicle?.speed || 0);
      const frequency = vehicle?.kind === 'moto' ? 105 + speed * 0.34 : 65 + speed * 0.18;
      const proximity = vehicle?.id === player.inVehicleId ? 1 : Math.pow(clamp(1 - (entry?.distance || 0) / 430, 0, 1), 2);
      const gain = vehicle ? (vehicle?.id === player.inVehicleId ? 0.057 : 0.038)
        * proximity * (0.45 + clamp(speed / 300, 0, 1) * 0.55) * sceneVolume : 0;
      voice.oscillator.frequency.setTargetAtTime(frequency, now, 0.15);
      voice.filter.frequency.setTargetAtTime(210 + speed * 1.2, now, 0.2);
      voice.gain.gain.setTargetAtTime(gain, now, 0.22);
      if (vehicle) {
        const dx = vehicle.x - player.x, dy = vehicle.y - player.y;
        voice.panner.pan.setTargetAtTime(clamp((-Math.sin(player.angle) * dx + Math.cos(player.angle) * dy) / 300, -0.9, 0.9), now, 0.2);
      }
    }
    if (levels.crickets > 0.15 && now > this.nextCricket && sceneVolume > 0.5) {
      this.#chirp(levels.crickets);
      this.nextCricket = now + 0.55 + Math.random() * 0.9;
    }
    if (sceneVolume > 0.5) this.#maybeNpcHorn(engine, now);
  }

  stop() {
    window.removeEventListener('pointerdown', this.onGesture);
    window.removeEventListener('keydown', this.onGesture);
    this.context?.close().catch(() => {});
    this.context = null;
  }
}
