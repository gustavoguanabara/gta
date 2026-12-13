import test from 'node:test';
import assert from 'node:assert/strict';
import { CityAudio, getAmbientLevels } from '../src/audio/city-audio.js';

test('mar cresce perto da costa e grilos surgem depois do anoitecer', () => {
  const coast = getAmbientLevels(90, 5000, 10000, 10000, 0);
  const inland = getAmbientLevels(5000, 5000, 10000, 10000, 0);
  const night = getAmbientLevels(5000, 5000, 10000, 10000, 220);
  assert.ok(coast.sea > 0.9);
  assert.equal(inland.sea, 0);
  assert.ok(night.crickets > inland.crickets);
});

test('primeira buzina responde mesmo no início do contexto de áudio', () => {
  const audio = Object.create(CityAudio.prototype);
  audio.context = { state: 'running', currentTime: 0 };
  audio.lastPlayerHorn = -Infinity;
  let honks = 0;
  audio.horn = () => { honks += 1; };
  audio.playerHorn({ id: 1 }, { x: 0, y: 0 });
  audio.playerHorn({ id: 1 }, { x: 0, y: 0 });
  assert.equal(honks, 1);
});
