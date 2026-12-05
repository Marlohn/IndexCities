import test from 'node:test';
import assert from 'node:assert/strict';
import { World, defaultConfig } from '../src/sim/world.ts';
import { EV } from '../src/core/hist.ts';

function checkInvariants(w: World): void {
  // --- population == alive Sim slots -------------------------------------
  let alive = 0;
  for (let i = 0; i < w.simHigh; i++) if (w.alive[i] === 1) alive++;
  assert.equal(alive, w.population, 'population counter drifted');

  // --- households and homes ----------------------------------------------
  let households = 0;
  let occupied = 0;
  for (let h = 0; h < w.hHigh; h++) {
    if (w.hAlive[h] === 0) continue;
    households++;
    let members = 0;
    let cur = w.hHead[h];
    const seen = new Set<number>();
    while (cur >= 0) {
      assert.equal(w.alive[cur], 1, `dead Sim ${cur} linked to household ${h}`);
      assert.equal(w.sHousehold[cur], h, `Sim ${cur} linked to the wrong household`);
      assert.equal(seen.has(cur), false, `Sim ${cur} appears twice in household ${h}`);
      seen.add(cur);
      members++;
      cur = w.sMemNext[cur];
    }
    assert.equal(members, w.hMembers[h], `household ${h} member counter drifted`);
    if (w.hHome[h] >= 0) {
      const o = w.hHome[h];
      assert.equal(w.oAlive[o], 1, `household ${h} lives in a dead home`);
      for (const m of seen) assert.equal(w.sHome[m], o, `Sim ${m} has the wrong home`);
      occupied += members;
    }
  }
  assert.equal(households, w.householdCount, 'household counter drifted');

  let occ = 0;
  for (let o = 0; o < w.oHigh; o++) {
    if (w.oAlive[o] === 0) continue;
    assert.ok(w.oOcc[o] >= 0, `negative occupancy in home ${o}`);
    occ += w.oOcc[o];
  }
  assert.equal(occ, occupied, 'home occupancy does not match household membership');

  // --- Sim state ----------------------------------------------------------
  for (let i = 0; i < w.simHigh; i++) {
    if (w.alive[i] === 0) continue;
    assert.ok(w.sHousehold[i] >= 0, `alive Sim ${i} has no household`);
    assert.ok(w.sHealth[i] >= 0 && w.sHealth[i] <= 100, 'health out of range');
    assert.ok(w.sHappiness[i] >= 0 && w.sHappiness[i] <= 100, 'happiness out of range');
    for (const need of [w.sFood[i], w.sEnergy[i], w.sHygiene[i], w.sSocial[i], w.sFun[i]]) {
      assert.ok(need >= 0 && need <= 100, 'need out of range');
    }
    if (w.sJob[i] >= 0) {
      assert.equal(w.fAlive[w.sJob[i]], 1, `Sim ${i} works at a dead firm`);
    }
  }

  // --- money is finite ----------------------------------------------------
  assert.ok(Number.isFinite(w.treasury), 'treasury is not finite');
  for (let h = 0; h < w.hHigh; h++) {
    if (w.hAlive[h] === 1) assert.ok(Number.isFinite(w.hCash[h]), `household ${h} cash is not finite`);
  }
  for (let f = 0; f < w.fHigh; f++) {
    if (w.fAlive[f] === 1) assert.ok(Number.isFinite(w.fCash[f]), `firm ${f} cash is not finite`);
  }

  // --- food supply --------------------------------------------------------
  assert.ok(Number.isFinite(w.foodStock) && w.foodStock >= 0, 'food stock is invalid');
  assert.ok(w.foodPrice >= 0.9 && w.foodPrice <= 2.0, `food price out of range: ${w.foodPrice}`);

  // --- chronicle ----------------------------------------------------------
  const validCodes = new Set<number>(Object.values(EV));
  let prev = -1;
  for (let k = 0; k < w.hist.n; k++) {
    assert.ok(validCodes.has(w.hist.code[k]), `unknown event code ${w.hist.code[k]}`);
    assert.ok(w.hist.minute[k] >= prev, 'history is not in chronological order');
    prev = w.hist.minute[k];
  }
}

test('structural invariants hold after several simulated years', () => {
  const w = new World(defaultConfig({ seed: 11, pop: 800, years: 4, grid: 8, verbose: false }));
  for (let y = 0; y < 4; y++) {
    for (let d = 0; d < 365; d++) w.stepDay();
    checkInvariants(w);
  }
});

test('a 10k city remains structurally valid for one year', () => {
  const w = new World(defaultConfig({ seed: 3, pop: 10_000, years: 1, grid: 10, verbose: false }));
  for (let d = 0; d < 365; d++) w.stepDay();
  checkInvariants(w);
  assert.ok(w.population >= 10_000, `population collapsed to ${w.population}`);
  assert.ok(
    w.minPopulationSeen >= 10_000,
    `daily population fell to ${w.minPopulationSeen}`,
  );
});
