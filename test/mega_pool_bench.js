/* Matched deals with the shipped AI. Usage from repo root:
 * node test/mega_pool_bench.js [seeds per group] [first seed] [normal|hard] [report.json]
 * Both pools play the same six combinations of player count and shop option.
 * The same seed does not force identical decisions: the AI samples hidden cards
 * using a hash of public information, which includes the current Mega offer.
 */
'use strict';
const assert = require('node:assert/strict');
const { Worker, isMainThread, workerData, parentPort } = require('node:worker_threads');
const E = require('../js/engine.js');
const AI = require('../js/ai.js');
const cards = require('../data/cards.json');
const shop = require('../data/pokemart.json');
const all = require('../data/megas.json');
const classic = all.filter(m => !m.megaPlus);
assert.equal(classic.length, 10);
assert.equal(all.length, 15);
const bases = Object.fromEntries(all.map(m => [m.id, cards.find(c => c.name === m.megaFrom).id]));

function simulate({ seed, numPlayers, pokemart, difficulty }, plus) {
  const opts = { seed, numPlayers, pokemart, pokemartDB: shop, megas: true,
    megaPlus: plus, megaDB: plus ? all : classic, ai: Array(numPlayers).fill(true) };
  const g = E.createGame(cards, opts);
  assert.equal(g.megaPlus, plus);
  assert.equal(g.megaOffer.length, plus ? 15 : 10);
  const inGame = new Set([...Object.values(g.decks).flat(), ...Object.values(g.field).flat()]);
  const offer = [...g.megaOffer];
  const present = offer.filter(id => inGame.has(bases[id]));
  assert.deepEqual(present, offer, 'A listed route has no base in this game');
  const shown = new Set(), captured = new Set(), first = [], acquired = [];
  const target = new Set(), affordable = new Set(), missingMaster = new Set();
  let turns = 0;
  while (g.phase !== 'gameover' && turns < 500) {
    const seat = g.turn, round = g.round;
    for (const tier of E.FIELD_TIERS) for (const id of g.field[tier]) if (id) shown.add(id);
    const player = g.players[seat];
    if (!player.board.some(id => g.byId[id].tier === 'mega')) {
      for (const id of g.megaOffer) {
        if (!player.board.includes(bases[id])) continue;
        target.add(id);
        const m = g.byId[id];
        if (E.canAfford(g, player, m)) affordable.add(id);
        else if (m.cost.purple && E.canAfford(g, player, { ...m, cost: { ...m.cost, purple: 0 } })) {
          missingMaster.add(id);
        }
      }
    }
    const { plan, endTurn } = AI.playTurn(g, { difficulty });
    assert.equal(endTurn.ok, true, JSON.stringify({ seed, turns, plan, endTurn }));
    turns++;
    for (const id of g.players[seat].board) captured.add(id);
    if (plan.megaEvolution) {
      const id = plan.megaEvolution.megaId;
      assert(g.players[seat].board.includes(id));
      captured.add(plan.megaEvolution.fromId);
      acquired.push({ id, seat, round });
      if (!first.some(f => f.seat === seat)) first.push({ id, seat, round });
    }
  }
  const win = g.players[g.winner];
  const qualified = !!win && E.scoreOf(g, win) >= E.MEGA_WIN_SCORE &&
    E.COLORS.every(c => E.bonuses(g, win)[c] > 0) && win.board.some(id => g.byId[id].tier === 'mega');
  return { numPlayers, turns, rounds: turns / numPlayers, stalled: !!g.stalemate,
    capped: g.phase !== 'gameover', qualified, winner: g.winner,
    target: [...target], affordable: [...affordable], masterOnly: [...missingMaster].filter(id => !affordable.has(id)),
    present, shown: offer.filter(id => shown.has(bases[id])),
    captured: offer.filter(id => captured.has(bases[id])), acquired, first };
}

const mean = xs => xs.length ? +(xs.reduce((a,b) => a + b, 0) / xs.length).toFixed(3) : null;
const count = (xs, fn) => xs.filter(fn).length;
const percent = (a,b) => b ? +(100*a/b).toFixed(1) : null;
function summarize(rows) {
  const n = rows.length, first = rows.flatMap(r => r.first);
  const byCard = {};
  for (const { id, name } of all) {
    const inPool = count(rows, r => r.present.includes(id));
    const baseShown = count(rows, r => r.shown.includes(id));
    const baseOwned = count(rows, r => r.captured.includes(id));
    const takes = count(rows, r => r.acquired.some(a => a.id === id));
    const wins = count(rows, r => r.acquired.some(a => a.id === id && a.seat === r.winner));
    // Before the owner's first Mega, did any turn begin with the base in play?
    // masterOnly is a static payment check, not a simulated change of strategy.
    const target = count(rows, r => r.target.includes(id));
    const affordable = count(rows, r => r.affordable.includes(id));
    const masterOnly = count(rows, r => r.masterOnly.includes(id));
    byCard[id] = { name, inPool, baseShown, baseOwned, target, affordable, masterOnly, takes, first: count(first, f => f.id === id),
      wins, pctWhenAvailable: percent(takes, inPool), pctWhenOwned: percent(takes, baseOwned) };
  }
  return { games: n, turns: mean(rows.map(r => r.turns)), rounds: mean(rows.map(r => r.rounds)),
    stalled: count(rows,r => r.stalled), capped: count(rows,r => r.capped),
    unqualifiedWinner: count(rows,r => !r.qualified), seat0Wins: count(rows,r => r.winner === 0),
    anyMega: count(rows, r => r.first.length), firstMegaRound: mean(rows.flatMap(r => r.first.slice(0,1).map(f => f.round))),
    newMegaGames: count(rows,r => r.acquired.some(a => !classic.some(c => c.id === a.id))),
    winsBySeat: Array.from({length: Math.max(...rows.map(r => r.numPlayers))}, (_, i) =>
      count(rows, r => r.winner === i)), playersWithMega: first.length, byCard };
}
function compare(pairs) {
  const a = pairs.map(p => p.classic), b = pairs.map(p => p.plus);
  return { classic: summarize(a), plus: summarize(b),
    deltaRounds: mean(pairs.map(p => p.plus.rounds - p.classic.rounds)),
    changedWinner: count(pairs, p => p.plus.winner !== p.classic.winner) };
}
function runWorker(tasks) {
  return new Promise((resolve, reject) => {
    const w = new Worker(__filename, { workerData: tasks });
    w.once('error', reject);
    w.once('message', resolve);
    w.once('exit', code => { if (code) reject(new Error('Worker stopped with code ' + code)); });
  });
}
async function main() {
  const perGroup = Number(process.argv[2] || 24), firstSeed = Number(process.argv[3] || 820000);
  const difficulty = process.argv[4] || 'normal', output = process.argv[5];
  assert(Object.hasOwn(AI.DIFF, difficulty));
  assert(Number.isSafeInteger(perGroup) && perGroup > 0 && Number.isSafeInteger(firstSeed));
  const tasks = [], groups = new Set();
  for (let i=0; i<perGroup; i++) for (const numPlayers of [2,3,4]) for (const pokemart of [false,true]) {
    const group = numPlayers + 'P' + (pokemart ? '+shop' : '');
    groups.add(group);
    tasks.push({ group, numPlayers, pokemart, difficulty, seed: firstSeed + tasks.length });
  }
  const start = Date.now();
  const pairs = (await Promise.all([0,1].map(k => runWorker(tasks.filter((_,i) => (Math.floor(i/6) + i) % 2 === k)))))
    .flat().sort((a,b) => a.seed - b.seed);
  const overall = compare(pairs);
  const breakdown = Object.fromEntries([...groups].map(g => [g, compare(pairs.filter(p => p.group === g))]));
  console.table(Object.entries(breakdown).map(([group, r]) => ({group,
    pairs: r.classic.games, classicRounds: r.classic.rounds, plusRounds: r.plus.rounds, delta: r.deltaRounds,
    classicStalls: r.classic.stalled, plusStalls: r.plus.stalled, newMegaGames: r.plus.newMegaGames})));
  for (const key of ['classic','plus']) {
    const { byCard, ...row } = overall[key]; console.log(key, row);
    if (key === 'plus') console.table(byCard);
  }
  console.log('Paired delta (rounds)', overall.deltaRounds, 'elapsed s', (Date.now()-start)/1000);
  console.log('AI self-play only. Card ownership and conditional wins are selection-biased. Assess human play separately.');
  if (output) require('node:fs').writeFileSync(output, JSON.stringify({
    perGroup, firstSeed, difficulty, overall, breakdown, pairs
  }, null, 2) + '\n');
}
if (isMainThread) main().catch(e => { console.error(e); process.exitCode = 1; });
else parentPort.postMessage(workerData.map(t => ({ ...t, classic: simulate(t,false), plus: simulate(t,true) })));
