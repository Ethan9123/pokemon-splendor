// Run with node test/mega_catalog.test.js
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const E = require('../js/engine.js');
const cards = require('../data/cards.json');
const megas = require('../data/megas.json');
const client = { window: {} };
vm.runInNewContext(fs.readFileSync(require.resolve('../js/megas.js'), 'utf8'), client);
assert.deepEqual(JSON.parse(JSON.stringify(client.window.MEGA_DB)), megas,
  'Browser and room catalogues differ. Run node test/sync_megas.js');

// Source ID, dex, form, stone, VP, discount color/count, printed payment.
// 01–10 transcribed from the original cards. 11–15 are the house rules.
const catalog = {
  mg_01: ['s3_01', 94, '耿鬼', 'Gengarite', 4, 'yellow', 2, { red: 3 }],
  mg_02: ['s3_03', 3, '妙蛙花', 'Venusaurite', 5, 'yellow', 2, { blue: 4 }],
  mg_03: ['s3_14', 15, '大针蜂', 'Beedrillite', 4, 'black', 2, { pink: 3 }],
  mg_04: ['s3_11', 6, '喷火龙X', 'Charizardite X', 5, 'black', 2, { red: 4 }],
  mg_05: ['s3_07', 18, '大比鸟', 'Pidgeotite', 3, 'blue', 2, { black: 2 }],
  mg_06: ['s3_11', 6, '喷火龙Y', 'Charizardite Y', 5, 'blue', 2, { black: 4 }],
  mg_07: ['s3_02', 9, '水箭龟', 'Blastoisinite', 5, 'red', 2, { pink: 4 }],
  mg_08: ['lg_07', 150, '超梦X', 'Mewtwonite X', 2, 'red', 3, { yellow: 4, purple: 1 }],
  mg_09: ['s3_08', 65, '胡地', 'Alakazite', 5, 'pink', 2, { blue: 4 }],
  mg_10: ['lg_07', 150, '超梦Y', 'Mewtwonite Y', 2, 'pink', 3, { yellow: 4, purple: 1 }],
  mg_11: ['s3_13', 149, '快龙', 'Dragoninite', 5, 'black', 2, { yellow: 4 }],
  mg_12: ['rr_10', 142, '化石翼龙', 'Aerodactylite', 0, 'yellow', 3, { black: 3 }],
  mg_13: ['s3_12', 71, '大食花', 'Victreebelite', 3, 'red', 2, { pink: 2 }],
  mg_14: ['lg_04', 719, '蒂安希', 'Diancite', 2, 'pink', 3, { blue: 3 }],
  mg_15: ['lg_01', 807, '捷拉奥拉', 'Zeraorite', 2, 'blue', 3, { red: 3 }],
};
const alternate = { mg_04: 'mg_06', mg_06: 'mg_04', mg_08: 'mg_10', mg_10: 'mg_08' };
const empty = { red: 0, blue: 0, black: 0, pink: 0, yellow: 0 };
const ids = Object.keys(catalog);
assert.deepEqual(megas.map(m => m.id).sort(), ids);

function inventory(g) {
  return [...Object.values(g.decks).flat(), ...Object.values(g.field).flat(), ...g.megaOffer,
    ...g.players.flatMap(p => [...p.board, ...p.buried, ...p.reserve])].filter(Boolean).sort();
}

function fund(g, cost) {
  for (const [color, count] of Object.entries(cost)) {
    assert.ok(g.supply[color] >= count);
    g.supply[color] -= count;
    g.players[0].tokens[color] += count;
  }
}

function reject(g, id, fromId, reason) {
  const before = JSON.stringify(g);
  assert.equal(E.actionMegaEvolve(g, id, fromId).ok, false, id + ' ' + reason);
  assert.ok(JSON.stringify(g) === before, id + ' mutated state on ' + reason);
}

for (const [id, [baseId, dex, form, stoneEn, vp, bonus, bonusCount, cost]] of Object.entries(catalog)) {
  const g = E.createGame(cards, { numPlayers: 2, seed: 1103, megas: true, megaPlus: true, megaDB: megas });
  const p = g.players[0], m = g.byId[id], base = g.byId[baseId];
  const species = form.replace(/[XY]$/, ''), stone = species + '进化石' + form.slice(species.length);
  assert.deepEqual([base.name, m.baseId, m.megaFrom, m.dex, m.name, m.stoneName, m.stoneEn],
    [species, baseId, species, dex, '超级' + form, stone, stoneEn], id);
  assert.equal(E.isMegaBase(m, { ...base, id: 'other' }), false, id + ' must match the printed ID');
  assert.equal(E.isMegaBase({ megaFrom: species }, base), true, id + ' legacy source by name');
  assert.deepEqual([m.vp, m.bonus, m.bonusCount, m.cost], [vp, bonus, bonusCount, { ...empty, purple: 0, ...cost }], id);
  assert.equal(m.artPending, false, id + ' missing artwork');
  assert.equal(m.img, 'assets/cards/' + id + '.webp');
  const file = path.join(__dirname, '..', m.img);
  const webp = fs.readFileSync(file), jpg = fs.readFileSync(file.replace(/\.webp$/, '.jpg'));
  assert.equal(webp.toString('ascii', 0, 4), 'RIFF', id);
  assert.equal(webp.toString('ascii', 8, 12), 'WEBP', id);
  assert.equal(webp.readUInt32LE(4) + 8, webp.length, id + ' incomplete WebP');
  assert.equal(jpg.readUInt16BE(0), 0xffd8, id);
  assert.equal(jpg.readUInt16BE(jpg.length - 2), 0xffd9, id + ' incomplete JPEG');

  const allCards = inventory(g), bank = { ...g.supply };
  assert.equal(allCards.filter(c => c === baseId).length, 1, id);
  const deck = g.decks[base.tier], field = g.field[base.tier];
  if (deck.includes(baseId)) deck.splice(deck.indexOf(baseId), 1);
  else {
    assert.ok(field.includes(baseId), id);
    field[field.indexOf(baseId)] = null;
    E.refill(g, base.tier);
  }
  p.board.push(baseId);
  fund(g, cost);
  reject(g, id, baseId, 'missing Mega token');
  assert.ok(E.actionTakeMega(g).ok);
  assert.equal(p.megaToken, 1);
  assert.equal(g.supply.megaToken, bank.megaToken - 1);
  reject(g, id, 's1_01', 'wrong source');
  for (const color of Object.keys(cost)) {
    p.tokens[color]--;
    g.supply[color]++;
    reject(g, id, baseId, 'short ' + color);
    fund(g, { [color]: 1 });
  }
  assert.ok(E.actionMegaEvolve(g, id, baseId).ok, id);
  assert.deepEqual(p.board, [id]);
  assert.deepEqual(p.buried, [baseId]);
  assert.equal(E.scoreOf(g, p), vp);
  assert.deepEqual(E.bonuses(g, p), { ...empty, [bonus]: bonusCount });
  assert.equal(p.megaToken, 0);
  assert.deepEqual(p.tokens, { ...empty, purple: 0 });
  assert.deepEqual(g.supply, bank);
  assert.deepEqual([...g.megaOffer].sort(), ids.filter(other => other !== id));
  assert.deepEqual(inventory(g), allCards);

  // Offer and payment are still valid next turn. Only the consumed source is missing.
  const other = alternate[id];
  if (other) {
    for (let i = 0; i < 2; i++) {
      assert.ok(E.endTurn(g).ok);
      assert.ok(E.actionTakeMega(g).ok);
    }
    fund(g, catalog[other].at(-1));
    assert.ok(E.canAfford(g, p, g.byId[other]));
    assert.equal(g.evolvedThisTurn, false);
    assert.deepEqual(E.megaEvolveOptions(g, p), []);
    reject(g, other, baseId, 'used X/Y source');
  }
}
console.log('PASS 15 Mega forms, stones, payments, discounts, conservation and both X/Y pairs');
