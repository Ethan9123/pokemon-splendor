/* Run from the repository root with node test/mega_routes.test.js. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const E = require('../js/engine.js');
const AI = require('../js/ai.js');
const { Room, serializeG, reattachG } = require('../js/room.js');
const cards = require('../data/cards.json');
const megas = require('../data/megas.json');
const shop = require('../data/pokemart.json');

const routes = {
  mg_11: '快龙', mg_12: '化石翼龙', mg_13: '大食花', mg_14: '蒂安希', mg_15: '捷拉奥拉',
};
const classic = Array.from({ length: 10 }, (_, i) => 'mg_' + String(i + 1).padStart(2, '0'));
const expanded = classic.concat(Object.keys(routes));
const game = (opts = {}) => E.createGame(cards, {
  numPlayers: 2, seed: 1103, megas: true, megaDB: megas, pokemartDB: shop, ...opts,
});
const pool = (g, tier) => g.field[tier].concat(g.decks[tier]).filter(Boolean);

// The browser, AI worker and room authority must agree on costs and source species.
const browser = { window: {} };
vm.runInNewContext(fs.readFileSync(require.resolve('../js/megas.js'), 'utf8'), browser);
assert.deepEqual(JSON.parse(JSON.stringify(browser.window.MEGA_DB)), megas);
assert.deepEqual(megas.map(m => m.id).sort(), expanded);

for (const pokemart of [false, true]) {
  const normal = game({ megas: false, megaPlus: true, pokemart });
  assert.deepEqual(normal.megaOffer, []);
  assert.equal(normal.megaPlus, false);
  assert.equal(normal.supply.megaToken, undefined);
  const standard = game({ pokemart });
  assert.deepEqual(standard.megaOffer, classic);
  assert.deepEqual(standard.field, normal.field);
  assert.deepEqual(standard.decks, normal.decks);
  const plus = game({ megaPlus: true, pokemart });
  assert.equal(standard.field.legend.length, 1);
  assert.equal(plus.field.legend.length, 2);
  assert.equal(plus.decks.legend.length, 3);
  assert.equal(plus.field.rare.length, 1);
  assert.equal(E.clone(plus).megaPlus, true);
  assert.deepEqual([...plus.megaOffer].sort(), expanded);
  for (const tier of ['rare', 'legend']) {
    assert.deepEqual(pool(standard, tier).sort(), [...E.CANON_SPECIAL[tier]].sort());
    const colors = pool(plus, tier).map(id => plus.byId[id].bonus);
    assert.deepEqual(colors.sort(), [...E.COLORS].sort(), tier + ' needs one of each color');
  }
  const available = E.fieldTiers(plus).flatMap(tier => pool(plus, tier)).map(id => plus.byId[id].name);
  for (const m of megas) assert.ok(available.includes(m.megaFrom), m.id + ' has no playable source');
}
console.log('PASS browser and server DB, base and classic games, all 15 routes with/without shop');

// Move the actual card from the shuffled pool. Keep the bank and deck counts valid.
function prepare(g, id) {
  const m = g.byId[id], p = g.players[0];
  const base = cards.find(c => c.name === m.megaFrom);
  const tier = base.tier, deck = g.decks[tier], field = g.field[tier];
  if (field.includes(base.id)) field[field.indexOf(base.id)] = deck.pop() || null;
  else {
    assert.ok(deck.includes(base.id), 'missing ' + base.name);
    deck.splice(deck.indexOf(base.id), 1);
  }
  p.board.push(base.id);
  for (const color of E.ALL_TOKENS) {
    const discount = color === base.bonus ? base.bonusCount : 0;
    const n = Math.max(0, m.cost[color] - discount);
    assert.ok(Number.isInteger(n) && n <= g.supply[color], id + ' invalid cost');
    p.tokens[color] = n;
    g.supply[color] -= n;
  }
  return { m, p, base };
}

for (const [id, species] of Object.entries(routes)) {
  const g = game({ megaPlus: true });
  const bank = { ...g.supply };
  const { m, p, base } = prepare(g, id);
  assert.equal(m.megaFrom, species);
  assert.equal(E.actionMegaEvolve(g, id, base.id).ok, false, 'requires token');
  const plan = AI.chooseTurn(AI.beliefState(g, 0, 7), { difficulty: 'normal' });
  assert.equal(plan.action.type, 'takeMega');
  assert.deepEqual(plan.megaEvolution, { fromId: base.id, megaId: id });
  assert.ok(E.applyAction(g, plan.action, 0).ok);
  assert.equal(g.supply.megaToken, E.MEGA_TOKENS - 1);
  assert.equal(E.turnState(g).megaEvolutions[0].megaId, id);
  const move = { type: 'megaEvolve', ...plan.megaEvolution };
  assert.equal(E.applyAction(g, move, 1).ok, false, 'wrong player');
  assert.equal(E.applyAction(g, { ...move, fromId: 's1_01' }, 0).ok, false, 'wrong source');
  for (const color of E.ALL_TOKENS.filter(c => p.tokens[c])) {
    const short = E.clone(g);
    short.players[0].tokens[color]--;
    short.supply[color]++;
    const before = serializeG(short);
    assert.equal(E.applyAction(short, move, 0).ok, false, 'underpaid ' + color);
    assert.deepEqual(serializeG(short), before, 'failed payment must not mutate state');
  }
  const used = E.clone(g);
  used.evolvedThisTurn = true;
  assert.equal(E.applyAction(used, move, 0).ok, false, 'one evolution per turn');
  assert.ok(E.applyAction(g, move, 0).ok);
  assert.deepEqual(p.board, [id]);
  assert.deepEqual(p.buried, [base.id]);
  assert.equal(E.scoreOf(g, p), m.vp);
  for (const color of E.COLORS) assert.equal(E.bonusOf(g, p, color), color === m.bonus ? m.bonusCount : 0);
  assert.equal(p.megaToken, 0);
  assert.equal(E.tokenTotal(p), 0);
  assert.deepEqual(g.supply, bank, 'all resources returned to bank');
  assert.deepEqual([...g.megaOffer].sort(), expanded.filter(mid => mid !== id));
  assert.equal(g.evolvedThisTurn, true);
  assert.ok(E.endTurn(g).ok);
  assert.equal(g.lastRound, false, 'one Mega alone does not trigger the final round');
  assert.equal(g.evolvedThisTurn, false);
  console.log('PASS', id, species, 'payment, replacement, AI, supply and turn limits');
}

// Old snapshots contain no variant flag. Never grow their remaining offer on load.
const old = game({ megaDB: megas.filter(m => classic.includes(m.id)) });
const { base } = prepare(old, 'mg_01');
assert.ok(E.actionTakeMega(old).ok && E.actionMegaEvolve(old, 'mg_01', base.id).ok);
const saved = serializeG(old);
delete saved.megaPlus;
const restored = reattachG(saved, cards, megas, shop);
assert.deepEqual(restored.megaOffer, classic.slice(1));
assert.deepEqual(restored.megaDB.map(m => m.id), classic);
assert.deepEqual(restored.field, old.field);
assert.deepEqual(restored.decks, old.decks);
assert.deepEqual(restored.players, old.players);
assert.equal(E.scoreOf(restored, restored.players[0]), old.byId.mg_01.vp);

const roomOpts = { cardDB: cards, megaDB: megas, pokemartDB: shop };
const room = new Room(roomOpts);
for (const cid of ['A', 'B']) room.onMessage(cid, { t: 'join', token: 'seat-' + cid });
room.onMessage('A', { t: 'start', opts: { megas: true, megaPlus: true } });
assert.deepEqual([...room.G.megaOffer].sort(), expanded);
const src = prepare(room.G, 'mg_14').base;
room.onMessage('A', { t: 'action', action: { type: 'takeMega' } });
room.onMessage('A', { t: 'action', action: { type: 'megaEvolve', megaId: 'mg_14', fromId: src.id } });
const resumed = new Room(roomOpts);
resumed.restore(JSON.parse(JSON.stringify(room.snapshot())));
const publicView = E.redactFor(resumed.G, 1);
assert.equal(publicView.megaPlus, true);
assert.deepEqual(publicView.players[0].board, ['mg_14']);
assert.deepEqual([...publicView.megaOffer].sort(), expanded.filter(id => id !== 'mg_14'));
assert.ok(publicView.decks.legend.every(id => id === null));
assert.equal(publicView.byId, undefined);
assert.equal(publicView.megaDB, undefined);
console.log('PASS legacy partially spent offer, online room, snapshot and public projection');
