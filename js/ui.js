/* ===================== Pokémon Splendor — UI ===================== */
(function () {
  'use strict';
  const E = window.Engine, AI = window.AI, DB = window.CARD_DB;
  const MEGA_DB = window.MEGA_DB || [];
  const POKEMART_DB = window.POKEMART_DB || [];

  // Older installations cache the prototype art by URL, including on the first
  // visit while the replacement service worker is still installing.
  for (const m of MEGA_DB) if (m.megaPlus) m.img += '?v=2';

  // WebP fallback. All card art is WebP (#31), but Safari on macOS <= 10.15 / iOS <= 13 cannot
  // decode it — every card and deck back showed as a broken "?" there. Probe by decoding a 1x1
  // WebP (a canvas-encode probe would misclassify Firefox); on failure switch each card image to
  // its JPEG twin and set <html class="no-webp"> so CSS paints the .jpg deck backs. The probe is
  // async but resolves in a few ms, long before the first card renders; if a game is already on
  // screen it re-renders. `?nowebp=1` forces the fallback so the path can be checked anywhere.
  // NB: `G`/`render` are declared further down; only the async probe path (which runs after
  // this module has initialised) may touch them — the synchronous `?nowebp=1` path must not.
  function useJpegFallback(rerender) {
    document.documentElement.classList.add('no-webp');
    for (const c of [].concat(DB, MEGA_DB, POKEMART_DB)) if (c && typeof c.img === 'string') c.img = c.img.replace(/\.webp(?=\?|$)/, '.jpg');
    if (rerender) {
      for (const preview of document.querySelectorAll('[data-preview-mega] img')) {
        preview.src = preview.src.replace(/\.webp(?=\?|$)/, '.jpg');
      }
      if (G) render();
    }
  }
  if (/[?&]nowebp=1/.test(location.search)) useJpegFallback(false);
  else {
    const probe = new Image();
    probe.onload = () => { if (!(probe.width > 0 && probe.height > 0)) useJpegFallback(true); };
    probe.onerror = () => useJpegFallback(true);
    probe.src = 'data:image/webp;base64,UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=';
  }
  // 究极 difficulty: single-tree determinized MCTS (vsearch v2), TIME-based budget.
  // The web worker + the AI "thinking" pause hide the latency completely, so we
  // spend real time: ~900ms ≈ 2500-3000 sims on desktop (auto-scales down on
  // slower phones — same latency, fewer sims, still ≥ the old 200-sim budget).
  // Validated: v2 at equal wall-clock beats the old 200/3 config 61.7% (37/60,
  // p<.05); budget scaling adds more (2000-vs-600 sims: 58%). 3-4p still falls
  // back to the heuristic: even with oppK pruning the search measured 29.4% at
  // 3p / 15.6% at 4p (fair 33.3%/25%) — the multiplayer lever is an eval refit,
  // not more search (see test/vsearch_mp.js).
  const ULTRA_CFG = { timeMs: 900 };

  // --- AI web worker: heavy searches run OFF the main thread (no UI freeze). ---
  // ui posts a static-stripped state; the worker (js/ai.worker.js) loads the same
  // engine/AI files, reattaches the card DBs, and returns the plan. Any failure
  // (no Worker support, load error, crash) falls back to the old synchronous path.
  let aiWorker = null, aiJobSeq = 0;
  const aiJobs = {};
  function getAIWorker() {
    if (aiWorker !== null) return aiWorker;               // Worker | false (known-unavailable)
    try {
      aiWorker = new Worker('js/ai.worker.js');
      aiWorker.onmessage = (e) => {
        const m = e.data || {}, j = aiJobs[m.id];
        if (!j) return;
        delete aiJobs[m.id];
        if (m.error || !m.plan) j.fail(); else j.ok(m.plan);
      };
      aiWorker.onerror = () => {                          // worker died → fail all pending, disable
        for (const id in aiJobs) { aiJobs[id].fail(); delete aiJobs[id]; }
        try { aiWorker.terminate(); } catch (e) { }
        aiWorker = false;
      };
    } catch (e) { aiWorker = false; }
    return aiWorker;
  }
  // Promise<plan> for a turn: kind = 'ultra' (VSearch+opts) or a heuristic difficulty.
  // `state` defaults to the live G (also used with determinized states for takeover).
  function aiComputeAsync(kind, opts, state) {
    const s = state || G;
    const sync = () => (kind === 'ultra' && window.VSearch)
      ? VSearch.chooseTurn(s, opts || ULTRA_CFG)
      : AI.chooseTurn(s, { difficulty: kind || 'hard' });
    const w = getAIWorker();
    if (!w) return Promise.resolve(sync());
    const { cardDB, byId: _b, megaDB, pokemartDB, _byName, log, ...dyn } = s;  // strip statics/caches
    const id = ++aiJobSeq;
    return new Promise((resolve) => {
      aiJobs[id] = { ok: resolve, fail: () => resolve(sync()) };
      try { w.postMessage({ id, kind, g: dyn, opts }); }
      catch (e) { delete aiJobs[id]; resolve(sync()); }
    });
  }
  const $ = (s, r) => (r || document).querySelector(s);
  // Player names and logs are untrusted, including old local saves. Encode at
  // every HTML sink; server-side length limits alone do not prevent markup.
  const escapeHTML = value => String(value == null ? '' : value).replace(/[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const BALL_NAMES = { red: '精灵球', blue: '超级球', black: '高级球', pink: '治愈球', yellow: '先机球', purple: '大师球' };
  const TIER_NAMES = { legend: '传说', rare: '稀有', stage3: '三阶', stage2: '二阶', stage1: '一阶', mega: 'Mega', pmL1: '商店Ⅰ', pmL2: '商店Ⅱ', pmL3: '商店Ⅲ' };
  const EFFECT_NAMES = { copy: '技能机·复制折扣', colorless_master: '图鉴·可抵2万能', double: '药水·双折扣', copy_free: '神奇糖果·复制+免费取一级', free: '进化石·免费取二级', discard_buy: '驱虫·弃2张同色购买' };
  const SEAT_COLORS = ['#e3350d', '#2f6fd6', '#46d17a', '#f4c025'];
  // per-seat trainer avatars (head/bust crops of the TTS trainer figurines)
  const SEAT_AVATARS = ['ash', 'misty', 'brock', 'rocket'];
  const seatAvatar = (i) => `assets/avatars/${SEAT_AVATARS[i % 4]}.png`;
  const byId = {}; DB.forEach(c => byId[c.id] = c); MEGA_DB.forEach(c => byId[c.id] = c); POKEMART_DB.forEach(c => byId[c.id] = c);

  let G = null;
  let UI = { pick: [], selCard: null, selDeck: null, phase: 'main', busy: false, humans: 0 };

  // ---------------------------------------------------------------- setup
  // Keep each editor while the setup screen is open, including temporarily removed seats.
  const seatEditors = [];
  function buildSeats(n) {
    const seats = $('#seats');
    while (seats.childElementCount > n) seats.lastElementChild.remove();
    for (let i = seats.childElementCount; i < n; i++) {
      if (seatEditors[i]) { seats.appendChild(seatEditors[i]); continue; }
      const def = i === 1 ? 'ai' : 'human';
      const div = document.createElement('div');
      div.className = 'seat';
      div.innerHTML =
        `<div class="pid" style="background-color:${SEAT_COLORS[i]};background-image:url(${seatAvatar(i)})" aria-hidden="true"></div>
         <input type="text" value="训练家 ${i + 1}" maxlength="10" data-name="${i}" aria-label="${i + 1}号位训练家名称">
         <select data-kind="${i}" aria-label="${i + 1}号位控制方式">
           <option value="human">真人</option>
           <option value="ai">电脑</option>
         </select>
          <select data-diff="${i}" aria-label="${i + 1}号位电脑难度">
            <option value="normal">普通</option>
            <option value="easy">新手</option>
            <option value="hard">高手</option>
            <option value="ultra">究极</option>
            <option value="alphazero" title="AlphaZero（实验）">实验</option>
          </select>`;
      seatEditors[i] = div;
      seats.appendChild(div);
      $(`[data-kind="${i}"]`, div).value = def;
      const syncDiff = () => {
        const ai = $('[data-kind]', div).value === 'ai';
        div.classList.toggle('ai-seat', ai);
        $('[data-diff]', div).hidden = !ai;
      };
      $(`[data-kind="${i}"]`, div).addEventListener('change', syncDiff); syncDiff();
    }
  }

  function readConfig() {
    const n = +$('#player-count .active').dataset.n;
    const names = [], ai = [], diff = [];
    for (let i = 0; i < n; i++) {
      names.push($(`[data-name="${i}"]`).value.trim() || ('训练家 ' + (i + 1)));
      const isAI = $(`[data-kind="${i}"]`).value === 'ai';
      ai.push(isAI);
      diff.push($(`[data-diff="${i}"]`).value);
    }
    return { numPlayers: n, names, ai, diff };
  }

  // shared entry: drop into the game screen for a prebuilt game state `g`.
  function enterGame(g, opts) {
    opts = opts || {};
    G = g; gameEpoch++;                                 // invalidate any timers from a prior game
    UI = { pick: [], selCard: null, selDeck: null, phase: 'main', busy: false, tutorial: inTutorial(), humans: (opts.humans != null ? opts.humans : 1), hasAI: !!opts.hasAI };
    undoStack = [];
    $('#setup').classList.add('hidden');
    $('#setup').inert = false;
    if ($('#rules-modal')) $('#rules-modal').classList.add('hidden');
    $('#game').inert = false; $('#game').classList.remove('hidden');
    $('#win-modal').classList.add('hidden');
    window.scrollTo(0, 0);
    render();
    beginTurn();
  }
  function backToSetup() {
    gameEpoch++; UI.busy = false;
    document.body.classList.remove('has-card-selection', 'tutorial-choice-open');
    $('#game').inert = false; $('#game').classList.add('hidden');
    $('#win-modal').classList.add('hidden');
    const pass = $('#pass-overlay'); if (pass) pass.classList.add('hidden');
    $('#setup').inert = false; $('#setup').classList.remove('hidden');
    syncSetupGoal(); syncTutorialProgress(); offerResume();
    window.scrollTo(0, 0);
  }

  // ============================ online multiplayer ============================
  function makeRoomCode() {
    const ch = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; let s = '';
    for (let i = 0; i < 5; i++) s += ch[Math.floor(Math.random() * ch.length)];
    return s;
  }
  // 联机昵称：单独记在本地，不再复用单机设置页的「训练家 1」——
  // 以前两个人的名字会一模一样，计分板和日志根本分不清谁是谁。
  const NICK_KEY = 'pkmn_net_nick';
  function savedNick() {
    try { return (localStorage.getItem(NICK_KEY) || '').trim(); } catch (e) { return ''; }
  }
  function saveNick(n) { try { localStorage.setItem(NICK_KEY, n); } catch (e) { } }
  function defaultNick() { return savedNick() || ('训练家' + Math.floor(1000 + Math.random() * 9000)); }

  // Reject typos before the server interprets a malformed invite as a new room.
  function roomFromInput(raw) {
    const s = raw.normalize('NFKC').trim();
    if (/^[a-z0-9]{5}$/i.test(s)) return s.toUpperCase();
    const invite = s.match(/[?&]room=([^&#\s]+)/i);
    if (invite) {
      let code;
      try { code = decodeURIComponent(invite[1]); } catch (_) { return ''; }
      return /^[a-z0-9_-]{1,32}$/i.test(code) ? code.toUpperCase() : '';
    }
    const path = s.match(/\/([a-z0-9]{5})\/?(?:[?#].*)?$/i);
    return path ? path[1].toUpperCase() : '';
  }

  function openOnline(code, asHost) {
    // 用 Net.parseRoomCode：朋友常常直接把「邀请链接」整条粘过来，
    // 按字符硬清洗会得到乱码房间码并进入一个空房间。
    code = (window.Net && Net.parseRoomCode) ? Net.parseRoomCode(code)
         : String(code || '').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32);
    if (!code || !window.Net) return;
    if (window.Tutorial && Tutorial.stop) Tutorial.stop();
    const name = defaultNick();
    saveNick(name);
    const nickInput = $('#lobby-nick'); if (nickInput) nickInput.value = name;
    stopIdleTimer(); stopTitleFlash(); G = null; gameEpoch++;
    UI = { pick: [], selCard: null, selDeck: null, phase: 'main', busy: false, humans: 0, hasAI: false,
           net: { code, name, seat: null, host: !!asHost, status: 'connecting', started: false, roster: [] } };
    try { history.replaceState(null, '', location.pathname + '?room=' + code); } catch (e) { }
    $('#setup').classList.add('hidden'); $('#game').classList.add('hidden');
    $('#lobby').classList.remove('hidden');
    $('#lobby-code').textContent = code;
    $('#lobby-link').classList.add('hidden');
    $('#lobby-megas').checked = asHost && $('#opt-megas').checked;
    $('#lobby-mega-plus').checked = asHost && $('#opt-mega-plus').checked;
    $('#lobby-pokemart').checked = asHost && $('#opt-pokemart').checked;
    syncPool('lobby');
    window.scrollTo(0, 0);
    bindNet();
    Net.connect(code, name);
    renderLobby();
  }
  function bindNet() {
    Net.on('status', (s) => {
      if (!UI.net) return;
      UI.net.status = s;
      if (s !== 'connected') UI.net.pendingAction = false;
      if (s === 'offline' || s === 'disconnected') $('#toast').classList.add('hidden');
      if (s === 'connected') UI.net.everConnected = true;
      renderLobby();
      renderNetBar();          // 关键：对局中断线也要有提示，不能只更新大厅
      if (G && G.phase === 'play') render();   // 断线时按钮立刻变成不可点
    });
    Net.on('welcome', (m) => { if (UI.net) { UI.net.seat = m.seat; UI.net.host = m.host; renderLobby(); } });
    Net.on('roster', (m) => {
      if (!UI.net) return;
      if (!m.started && (UI.net.started || !$('#game').classList.contains('hidden'))) resetOnlineLobby();
      UI.net.roster = m.players || []; UI.net.started = m.started;
      UI.net.hostSeat = (typeof m.hostSeat === 'number') ? m.hostSeat : -1;   // 房主按身份认，不一定坐 1 号位
      UI.net.maxSeats = m.maxSeats || 4;
      if (typeof m.shuffleCount === 'number') UI.net.shuffleCount = m.shuffleCount;   // 刷新/晚到的人也看得到房主重随过几次
      UI.net.aiKicks = 0;
      renderLobby();
      if (G && G.phase !== 'gameover' && UI.net.started) renderPlayers();  // 对局中同步在线状态点
    });
    Net.on('state', onNetState);
    Net.on('reject', (m) => { if (UI.net) { UI.net.takeoverBusy = false; UI.net.pendingAction = false; } flashHint((m && m.reason) || '操作被拒绝'); if (G) render(); });
    Net.on('over', () => { });
    Net.on('notice', (m) => { if (UI.net && m && m.msg) flashHint(m.msg, 'info'); });   // 例如：朋友加入满员房间、顶替了一个电脑
    // 房主随机了座位顺序：人人都看得到结果和「第几次」—— 反复重随抢先手会被全桌看见
    Net.on('shuffled', (m) => {
      if (!UI.net) return;
      UI.net.shuffleCount = (m && m.count) || 0;
      const rr = $('#lobby-roster');
      if (rr) {
        rr.classList.remove('shuffled'); void rr.offsetWidth; rr.classList.add('shuffled');
        clearTimeout(rr._shuffleTimer);   // 只给这次随机的新名单播动画，之后的普通更新（改名/移除）不再重播
        rr._shuffleTimer = setTimeout(() => rr.classList.remove('shuffled'), 800);
      }
      flashHint(`🎲 座位已随机${UI.net.shuffleCount > 1 ? `（第 ${UI.net.shuffleCount} 次）` : ''} · ${(m && m.first) || '1 号位'} 先手`, 'info');
      renderLobby();
    });
    // 房主点了「再来一局」：所有人回到大厅，座位和房间码都不变
    Net.on('lobby', () => {
      if (!UI.net) return;
      resetOnlineLobby();
      // 观战者（座位 -1）借这次回大厅的机会重新入座；已入座的人按 token 认回原座，无副作用。
      if (window.Net && Net.rejoin) Net.rejoin();
      renderLobby();
      flashHint('房主已重开一局，等待开始');
    });
  }
  function resetOnlineLobby() {
    stopIdleTimer(); stopTitleFlash();
    UI.net.started = false; UI.net.shuffleCount = 0; UI.net.pendingAction = false;
    G = null; gameEpoch++;
    UI.phase = 'main'; UI.pick = []; UI.selCard = UI.selDeck = null; UI.busy = false;
    document.body.classList.remove('has-card-selection', 'tutorial-choice-open');
    for (const id of ['win-modal', 'choice-modal', 'inspect', 'game']) {
      const el = document.getElementById(id); if (el) el.classList.add('hidden');
    }
    $('#lobby').classList.remove('hidden'); $('#lobby').inert = false;
  }
  const AI_LEVEL_ZH = { easy: '新手', normal: '普通', hard: '高手' };
  function renderLobby() {
    if (!UI.net) return;
    const statusZh = { connecting: '连接中…', syncing: '正在同步房间…', connected: '已连接', disconnected: '已断开，自动重连中…', offline: '网络已断开，恢复网络后自动重连' };
    const host = !!UI.net.host, inLobby = !UI.net.started;
    const seatTxt = UI.net.seat == null ? '' : (UI.net.seat < 0 ? '（观战）' : `（你是 ${UI.net.seat + 1} 号位${host ? ' · 房主' : ''}）`);
    const st = $('#lobby-status'); const r = UI.net.roster || [];
    const maxSeats = UI.net.maxSeats || 4;
    if (st) {
      st.dataset.status = UI.net.status;
      st.textContent = (statusZh[UI.net.status] || UI.net.status) + seatTxt +
        (r.length ? ` · 已入座 ${r.length}/${maxSeats}` : '');
    }
    // 只有房主、只在大厅、且连接正常时才给出可操作的控件（服务器也会二次校验）
    const canEdit = host && inLobby && UI.net.status === 'connected';
    const rr = $('#lobby-roster');
    if (rr) {
      const rows = r.map(p => {
        const you = p.seat === UI.net.seat;
        const mark = p.ai
          ? '<span class="lr-bot" aria-hidden="true">🤖</span>'
          : `<span class="lr-dot ${p.connected ? 'on' : 'off'}" aria-hidden="true"></span>`;
        const sr = p.ai ? `，电脑（${AI_LEVEL_ZH[p.ai] || p.ai}）` : `，${p.connected ? '在线' : '已断线'}`;
        let tail = (p.seat === UI.net.hostSeat ? '<span class="lr-host">👑 房主</span>' : '') +
          (p.seat === 0 ? '<span class="lr-first" title="座位号就是行动顺序">先手</span>' : '');
        if (p.ai) {
          tail += canEdit
            ? `<select class="lr-diff" data-seat="${p.seat}" aria-label="${escapeHTML(p.name)} 的难度">` +
              Object.keys(AI_LEVEL_ZH).map(lv => `<option value="${lv}"${lv === p.ai ? ' selected' : ''}>${AI_LEVEL_ZH[lv]}</option>`).join('') +
              `</select><button class="ghost lr-x" data-remove="${p.seat}" aria-label="移除 ${escapeHTML(p.name)}" title="移除电脑">✕</button>`
            : `<span class="lr-lv">${AI_LEVEL_ZH[p.ai] || ''}</span>`;
        }
        return `<div class="lr-row${you ? ' me' : ''}">${mark}<span class="lr-seat" aria-hidden="true">${p.seat + 1}</span>` +
          `<span class="lr-name">${escapeHTML(p.name)}${you ? '（你）' : ''}<span class="sr-only">${sr}</span></span>${tail}</div>`;
      });
      if (inLobby && r.length) {
        for (let i = r.length; i < maxSeats; i++) {
          rows.push(`<div class="lr-row lr-empty"><span class="lr-dot off" aria-hidden="true"></span><span class="lr-seat" aria-hidden="true">${i + 1}</span>` +
            '<span class="lr-name">空位 · 等朋友加入</span>' +
            (canEdit ? '<button class="ghost lr-add" data-add="1" aria-label="添加一个电脑玩家">＋ 电脑</button>' : '') + '</div>');
        }
      }
      const list = rows.length ? rows : ['<div class="muted">等待玩家加入…</div>'];
      // 逐行比较、只重绘变了的行：朋友改名/掉线只重绘他那一行，
      // 房主正展开的难度下拉框（在另一行）不会被替换，选择也不会丢
      const f = document.activeElement;
      const refocus = (f && rr.contains(f))
        ? (f.matches('select[data-seat]') ? `select[data-seat="${f.dataset.seat}"]` : '[data-add], select[data-seat]')
        : null;
      if (rr.children.length !== list.length) rr.innerHTML = list.join('');
      else for (let k = 0; k < list.length; k++) { if (rr.children[k]._html !== list[k]) rr.children[k].outerHTML = list[k]; }
      Array.prototype.forEach.call(rr.children, (el, k) => { el._html = list[k]; });
      if (refocus && !rr.contains(document.activeElement)) { const n = rr.querySelector(refocus); if (n) n.focus({ preventScroll: true }); }
    }
    const tools = $('#lobby-tools');
    if (tools) {
      let t = '';
      if (inLobby && r.length) {
        if (canEdit && r.length >= 2) t += '<button class="ghost" id="lobby-shuffle">🎲 随机座位顺序</button>';
        if (canEdit && r.length < 2) t += '<span>邀请朋友或添加电脑，满 2 人即可开始</span>';
        else if (UI.net.shuffleCount) t += `<span>已随机 ${UI.net.shuffleCount} 次 · 1 号位先手</span>`;
        else t += '<span>按座位顺序行动，1 号位先手</span>';
      }
      if (tools._html !== t) {
        const hadFocus = document.activeElement && document.activeElement.id === 'lobby-shuffle';
        tools.innerHTML = t; tools._html = t;
        if (hadFocus && $('#lobby-shuffle')) $('#lobby-shuffle').focus({ preventScroll: true });
      }
    }
    const start = $('#lobby-start');
    if (start) { start.style.display = host ? '' : 'none'; start.disabled = !canEdit || r.length < 2; }
    const mb = $('#lobby-megas'), pb = $('#lobby-pokemart');
    // Expansion settings are sent by the host at start, not in lobby roster updates.
    $('.lobby-exp').hidden = !host;
    $('.lobby-hint').textContent = host
      ? '刷新或掉线后，在同一浏览器打开邀请链接即可恢复座位。'
      : '由房主选择扩展并开始游戏，请留在房间等待。';
    if (mb) mb.disabled = !canEdit;
    $('#lobby-mega-plus').disabled = !canEdit;
    if (pb) pb.disabled = !canEdit;
    const retry = $('#lobby-retry'); if (retry) retry.classList.toggle('hidden', UI.net.status === 'connected');
  }
  // 对局中的连接状态条。以前断线只更新大厅，而大厅在对局中是隐藏的，
  // 于是掉线的人什么提示都没有、点什么都没反应（操作被静默丢弃）。
  function renderNetBar() {
    const bar = $('#net-bar'); if (!bar) return;
    if (!isOnline() || !UI.net.started) { bar.innerHTML = ''; return; }
    const s = UI.net.status;
    if (s === 'connected') {
      // 观战者（座位 -1，通常是开局后才进来的人）要知道自己为什么不能操作
      bar.innerHTML = (UI.net.seat != null && UI.net.seat < 0)
        ? '<span class="net-spectate">👀 观战中 —— 本局已开始，你可以旁观；房主开下一局时会自动为你安排座位（房间未满或有电脑座位时）</span>'
        : '';
      return;
    }
    const msg = s === 'offline' ? '网络已断开。恢复网络后会自动找回座位和进度。'
      : s === 'syncing' ? '正在核对服务器上的最新进度，请稍候…'
      : (s === 'connecting' && !UI.net.everConnected)
      ? '正在连接房间…'
      : '⚠ 与房间的连接已断开，正在自动重连…（你的座位和进度都保留，重连后继续）';
    bar.innerHTML = '<span class="net-off"><span>' + msg + '</span><button class="ghost small" data-net-retry>立即重连</button></span>';
  }

  function leaveOnline() {
    stopIdleTimer();
    stopTitleFlash();
    if (window.Net) Net.close();
    UI.net = null; G = null; gameEpoch++; document.body.classList.remove('has-card-selection', 'tutorial-choice-open');
    for (const id of ['win-modal', 'choice-modal', 'inspect']) {
      const el = document.getElementById(id); if (el) el.classList.add('hidden');
    }
    try { history.replaceState(null, '', location.pathname); } catch (e) { }
    $('#lobby').classList.add('hidden'); $('#game').classList.add('hidden');
    $('#setup').classList.remove('hidden'); $('#setup').inert = false;
    offerResume();
    window.scrollTo(0, 0);
  }
  // Apply an authoritative redacted snapshot from the server (server drives turns).
  function onNetState(m) {
    if (!m || !m.state || !UI.net) return;
    const st = m.state;
    st.cardDB = DB; st.byId = byId; st.megaDB = st.megasEnabled ? E.megaPool(MEGA_DB, st.megaPlus) : []; st.pokemartDB = POKEMART_DB;
    if (!Array.isArray(st.log)) st.log = [];
    G = st; gameEpoch++;
    UI.net.started = true; UI.humans = G.numPlayers; UI.hasAI = false;
    // idle-timeout clock (for AI takeover): store the server's turn-start + clock
    UI.net.turnStartedAt = m.turnStartedAt || 0;
    UI.net.serverNow = m.serverNow || 0;
    UI.net.turnTimeoutMs = m.turnTimeoutMs || 180000;
    UI.net.stateAt = Date.now();
    UI.net.takeoverBusy = false;            // new authoritative state → allow a fresh takeover
    if (m.seq !== UI.net.lastSeq) { UI.net.lastSeq = m.seq; UI.net.aiKicks = 0; }   // 电脑回合的催促次数按回合计
    UI.net.pendingAction = false;
    $('#setup').classList.add('hidden'); $('#lobby').classList.add('hidden');
    const entering = $('#game').classList.contains('hidden');
    $('#game').classList.remove('hidden');
    if (entering) window.scrollTo(0, 0);
    recomputeOnlinePhase();
    render();
    startIdleTimer();
    if (G.phase === 'play' && myTurn()) notifyMyTurn(); else if (!myTurn()) notified = false;
    if (G.phase === 'gameover') showWin();
  }

  // ----- 回合提醒 -----
  // 联机时玩家常常切去聊天，回合轮到自己却不知道，一等就是几分钟（甚至被AI代打）。
  // 标签页在后台时：标题闪烁提醒；切回来自动恢复。只在「轮到我」的那一刻触发一次。
  const BASE_TITLE = document.title;
  let titleTimer = null, notified = false;
  function stopTitleFlash() {
    if (titleTimer) { clearInterval(titleTimer); titleTimer = null; }
    document.title = BASE_TITLE;
  }
  function startTitleFlash() {
    if (titleTimer) return;
    let on = false;
    titleTimer = setInterval(() => {
      on = !on;
      document.title = on ? '▶ 轮到你了！' : BASE_TITLE;
    }, 1000);
  }
  function beep() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
      const ac = new AC(); const o = ac.createOscillator(), g = ac.createGain();
      o.connect(g); g.connect(ac.destination);
      o.frequency.value = 880; g.gain.value = 0.05;
      o.start(); o.stop(ac.currentTime + 0.12);
      setTimeout(() => { try { ac.close(); } catch (e) { } }, 400);
    } catch (e) { }
  }
  function notifyMyTurn() {
    if (document.visibilityState !== 'hidden') return;   // 人就在看，不用打扰
    if (notified) return;
    notified = true;
    startTitleFlash(); beep();
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { notified = false; stopTitleFlash(); }
  });

  // ----- idle / disconnect → host's AI takeover -----
  let idleTimer = null;
  function startIdleTimer() { if (!idleTimer) idleTimer = setInterval(idleTick, 1000); }
  function stopIdleTimer() { if (idleTimer) { clearInterval(idleTimer); idleTimer = null; } const ib = $('#idle-bar'); if (ib) ib.innerHTML = ''; }
  function idleMsLeft() {
    if (!UI.net || !UI.net.turnTimeoutMs) return Infinity;
    const idle = (UI.net.serverNow - UI.net.turnStartedAt) + (Date.now() - UI.net.stateAt);
    return UI.net.turnTimeoutMs - idle;
  }
  function activeConnected() {
    const r = (UI.net && UI.net.roster || []).find(p => p.seat === G.turn);
    return r ? r.connected : true;
  }
  function idleTick() {
    if (!isOnline() || !G || G.phase !== 'play') { stopIdleTimer(); return; }
    const ib = $('#idle-bar'); if (!ib) return;
    const msLeft = idleMsLeft();
    const secs = Math.max(0, Math.ceil(msLeft / 1000));
    // 电脑座位由服务器按节奏执行，不走超时代打。万一电脑回合迟迟不动（服务器定时器意外丢失），
    // 每 8 秒发一次 sync 唤醒房间 —— 服务器收到任何消息都会重新排上电脑回合。
    const roster = UI.net.roster || [];
    const active = G.players[G.turn];
    if (active && active.isAI) {
      // 服务器只在有真人在线时推进电脑（没人在就暂停、不花钱）—— 此时催也没用，直接说明
      if (!roster.some(p => !p.ai && p.connected)) {
        ib.innerHTML = '<span class="idle-wait">玩家都已离线，电脑暂停中，有人回来后继续</span>';
        return;
      }
      ib.innerHTML = '';
      // 每个电脑回合最多催 3 次：真丢了定时器，第一次就能补上；再多只是空转唤醒房间
      const waited = UI.net.turnTimeoutMs - msLeft;
      if (waited > 8000 && Date.now() - (UI.net.aiKickAt || 0) > 8000 && (UI.net.aiKicks || 0) < 3) {
        UI.net.aiKickAt = Date.now();
        UI.net.aiKicks = (UI.net.aiKicks || 0) + 1;
        if (window.Net) Net.sync();
      }
      return;
    }
    const offline = !activeConnected();
    // 能代打的只有「在线、且不是当前回合」的真人（电脑和观战者都不会发起代打）。
    // 没有这样的人时不显示倒计时 —— 否则观战者会一直看到「0 秒后由 AI 接管」却什么都不发生。
    const canTakeover = roster.some(p => !p.ai && p.connected && p.seat !== G.turn);
    if (UI.net.takeoverBusy) ib.innerHTML = '<span class="idle-ai">🤖 AI 代打中…</span>';
    else if (!myTurn()) ib.innerHTML = canTakeover
      ? ((offline || msLeft < 90000) ? `<span class="idle-wait">${offline ? '⚠ 对手已断线 · ' : ''}${secs} 秒后由 AI 接管</span>` : '')
      : (offline ? '<span class="idle-wait">⚠ 对手已断线，等待其重连</span>' : '');
    else ib.innerHTML = (canTakeover && msLeft < 60000) ? `<span class="idle-warn">⏱️ 你还有 ${secs} 秒，否则由 AI 代打</span>` : '';
    // Any OTHER seated player drives the takeover of an idle human seat once the
    // timeout truly elapses (the server re-validates the timing).
    // 任何在座玩家都可触发（不只房主）：否则房主自己掉线时全场卡死。
    // 多人同时触发也无妨 —— 服务端处理完第一个就会重置计时，其余会被「尚未超时」拒绝。
    if (msLeft <= 0 && !UI.net.takeoverBusy && onlineSeat() >= 0 && !myTurn()) {
      UI.net.takeoverBusy = true;
      setTimeout(() => { if (UI.net && UI.net.takeoverBusy) UI.net.takeoverBusy = false; }, 6000); // safety: never stick
      setTimeout(() => { computeTakeoverPlan().then((plan) => { try { if (window.Net) Net.send({ t: 'takeover', plan }); } catch (e) { } }); }, 30);
    }
  }
  // Reconstruct a plausible FULL state from our redacted view so the AI can run:
  // sample unseen deck cards and hidden reserve identities together by tier while
  // therefore plays from PUBLIC info only — it never sees a player's hidden hand.
  function determinizeForAI(s) {
    const d = E.clone(s);
    const seen = new Set();
    for (const t in d.field) for (const id of (d.field[t] || [])) if (id) seen.add(id);
    for (const id of (d.megaOffer || [])) seen.add(id);
    const hidden = {};
    d.players.forEach((p, seat) => {
      (p.board || []).forEach(id => seen.add(id));
      (p.buried || []).forEach(id => seen.add(id));
      (p.reserve || []).forEach((rid, slot) => {
        if (typeof rid === 'string') seen.add(rid);
        else if (rid && rid.tier) (hidden[rid.tier] = hidden[rid.tier] || []).push([seat, slot]);
      });
    });
    const pools = {};
    const special = E.specialPool(d.megaPlus);
    const canonicalSpecial = new Set(special.rare.concat(special.legend));
    [].concat(DB, MEGA_DB, POKEMART_DB).forEach(c => {
      if (!c || seen.has(c.id)) return;
      if ((c.tier === 'rare' || c.tier === 'legend') && canonicalSpecial.size && !canonicalSpecial.has(c.id)) return;
      (pools[c.tier] = pools[c.tier] || []).push(c.id);
    });
    let hash = 2166136261;
    const mix = (v) => { const z = String(v); for (let i = 0; i < z.length; i++) { hash ^= z.charCodeAt(i); hash = Math.imul(hash, 16777619); } };
    mix(d.round); mix(d.turn);
    for (const t in d.field) { mix(t); for (const id of (d.field[t] || [])) mix(id || '-'); }
    for (const t in d.decks) {
      const pool = (pools[t] || []).slice().sort();
      let tierHash = 2166136261;
      for (let i = 0; i < t.length; i++) tierHash = Math.imul(tierHash ^ t.charCodeAt(i), 16777619);
      E.shuffle(pool, E.makeRng((hash ^ tierHash) >>> 0));
      for (const slot of (hidden[t] || [])) d.players[slot[0]].reserve[slot[1]] = pool.pop();
      const n = (d.decks[t] || []).length;
      d.decks[t] = pool.slice(Math.max(0, pool.length - n));
    }
    return d;
  }
  // async: the heavy search runs in the AI worker (host UI stays responsive)
  function computeTakeoverPlan() {
    const EMPTY = { action: null, discards: [], evolution: null };
    try {
      const det = determinizeForAI(G);
      const kind = (window.VSearch && det.numPlayers === 2) ? 'ultra' : 'hard';
      return aiComputeAsync(kind, ULTRA_CFG, det)
        .then((p) => (p && p.action) ? p : aiComputeAsync('hard', undefined, det))
        .catch(() => EMPTY);
    } catch (e) { return Promise.resolve(EMPTY); }
  }
  // Derive the local UI phase from a snapshot. The board renders for everyone, but
  // you can only act on your own turn (interactable() also gates on myTurn()).
  function recomputeOnlinePhase() {
    UI.busy = false; UI.pick = []; UI.selCard = UI.selDeck = null;
    if (G.phase !== 'play' || !myTurn()) { UI.phase = 'main'; return; }
    if (E.needsDiscard(G, me())) { UI.phase = 'discard'; return; }
    if (!G.acted) { UI.phase = 'main'; return; }
    const ev = E.evolutionOptions(G, me());
    const mev = G.megasEnabled ? E.megaEvolveOptions(G, me()) : [];
    if (ev.length || mev.length) { UI.phase = 'evolve'; return; }
    UI.phase = 'main';
    sendNetAction({ type: 'endTurn' });   // acted with nothing left to resolve → end the turn
  }
  function sendNetAction(action, label) {
    if (!UI.net || UI.net.pendingAction) return false;
    // 断线时 Net.action 会返回 false（消息根本没发出去）。此时若照常置起
    // pendingAction，就再也等不到 state/reject 来解锁，界面会永久卡住。
    if (!Net.action(action)) { flashHint('连接已断开，正在重连…操作未发出'); renderNetBar(); return false; }
    UI.net.pendingAction = true;
    if (label) flashHint(label, 'info');
    return true;
  }
  function startGame() {
    if (loadSave() && !confirm('新对局会覆盖上次的本地进度。确定重新开始？')) return;
    const cfg = readConfig();
    const megas = !!($('#opt-megas') && $('#opt-megas').checked) && MEGA_DB.length > 0;
    const pokemart = !!($('#opt-pokemart') && $('#opt-pokemart').checked) && POKEMART_DB.length > 0;
    const megaPlus = megas && $('#opt-mega-plus').checked;
    const g = E.createGame(DB, { numPlayers: cfg.numPlayers, names: cfg.names, ai: cfg.ai, megas, megaPlus, megaDB: MEGA_DB, pokemart, pokemartDB: POKEMART_DB });
    g.players.forEach((p, i) => { p.diff = cfg.diff[i]; });
    if (!megaPlus && cfg.diff.indexOf('alphazero') >= 0) loadPolicy();
    enterGame(g, { humans: cfg.ai.filter(x => !x).length, hasAI: cfg.ai.some(x => x) });
  }
  // Base games and classic Megas stay unchanged unless the player explicitly opts in.
  function syncPool(scope) {
    const box = $('#' + scope + '-pool'), plus = $('#' + scope + '-mega-plus');
    box.hidden = !$('#' + scope + '-megas').checked;
    if (box.hidden) plus.checked = false;
    const tray = $('.extra-preview', box);
    tray.hidden = !plus.checked;
    if (plus.checked && !tray.childElementCount) {
      tray.innerHTML = MEGA_DB.filter(m => m.megaPlus).map(m =>
        `<button type="button" data-preview-mega="${m.id}" aria-label="预览${m.name}"><img src="${m.img}" alt="">${m.megaFrom}</button>`
      ).join('') + '<p>点卡查看进化石和费用 · 同时翻开 2 张传说卡</p>';
    }
  }
  function syncSetupGoal() {
    const goal = $('#setup-goal'), mega = $('#opt-megas');
    if (!goal || !mega) return;
    syncPool('opt');
    goal.textContent = mega.checked
      ? '目标 20 分，集齐 5 色永久折扣并拥有 1 只 Mega'
      : '收集精灵球，捕捉并进化宝可梦，目标 18 分';
  }
  function syncTutorialProgress() {
    const ids = { base: '#tutorial-btn', megas: '#tutorial-mega-btn', pokemart: '#tutorial-pokemart-btn' };
    for (const mode in ids) {
      let done = false; try { done = localStorage.getItem('ps-tutorial-complete-' + mode) === '1'; } catch (e) { }
      const btn = $(ids[mode]); if (btn) btn.classList.toggle('completed', done);
    }
  }

  // ---------- local autosave: survive a refresh / re-open (single device) ----------
  // The whole game lives in the JSON-serializable G (players carry name/isAI/diff),
  // so we snapshot G to localStorage at each turn boundary and offer to resume it on
  // the next load. Static card refs are dropped here and re-attached on restore.
  // Saved at beginTurn() only (acted===false) so a resume always lands on a clean
  // turn start, never a half-finished action. Only a finished local game or explicit discard clears this slot.
  const SAVE_KEY = 'pkmn_splendor_save_v1';
  const inTutorial = () => !!(window.Tutorial && Tutorial.active && Tutorial.active());
  function clearSave() {
    try { localStorage.removeItem(SAVE_KEY); } catch (e) { }
    const b = document.getElementById('resume-banner'); if (b) b.remove();
    $('#start-btn span').textContent = '开始游戏';
  }
  function autosave() {
    try {
      if (!G || UI.tutorial || isOnline() || G.phase !== 'play') return;
      const { cardDB, byId: _b, megaDB, pokemartDB, ...dyn } = G; // drop shared static refs
      localStorage.setItem(SAVE_KEY, JSON.stringify({ v: 1, ts: Date.now(), g: dyn }));
    } catch (e) { /* storage full/disabled → game still works, just no resume */ }
  }
  function loadSave() {
    try { const o = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null'); return (o && o.v === 1 && o.g) ? o : null; }
    catch (e) { return null; }
  }
  function resumeSaved() {
    const o = loadSave(); if (!o) return false;
    const g = Object.assign({}, o.g);
    g.cardDB = DB; g.byId = byId; g.megaDB = g.megasEnabled ? E.megaPool(MEGA_DB, g.megaPlus) : []; g.pokemartDB = POKEMART_DB;
    if (!Array.isArray(g.log)) g.log = [];
    enterGame(g, { humans: g.players.filter(p => !p.isAI).length, hasAI: g.players.some(p => p.isAI) });
    return true;
  }
  // On the setup screen, surface a "continue last game" banner when a save exists.
  function offerResume() {
    const previous = $('#resume-banner');
    if (previous) previous.remove();
    const o = loadSave();
    $('#start-btn span').textContent = o ? '新开一局' : '开始游戏';
    if (!o) return;
    const g = o.g, seat = (g.players && g.players[g.turn]) ? g.players[g.turn].name : '';
    const snapshot = { ...g, byId };
    const vp = (g.players || []).map(p => p.name + ' ' + E.scoreOf(snapshot, p) + ' 分').join(' · ');
    const when = o.ts ? new Date(o.ts).toLocaleString('zh-CN', { hour12: false }) : '';
    const div = document.createElement('div');
    div.id = 'resume-banner'; div.className = 'resume-banner';
    div.innerHTML = `<div class="rb-text">上次对局${seat ? `，轮到 <b>${escapeHTML(seat)}</b>` : ''}` +
      `${vp ? `<br><small>${escapeHTML(vp)}</small>` : ''}${when ? `<br><small class="rb-when">${when}</small>` : ''}</div>` +
      `<div class="rb-btns"><button id="resume-btn" class="primary">继续上一局</button>` +
      `<button id="resume-discard" class="ghost">放弃</button></div>`;
    $('.local-setup .section-head').after(div);
    $('#resume-btn').addEventListener('click', resumeSaved);
    $('#resume-discard').addEventListener('click', () => {
      if (confirm('放弃上次对局？本地进度将被清除。')) { clearSave(); $('#start-btn').focus(); }
    });
  }

  // ---------------------------------------------------------------- helpers
  // online play: when in a network game, "me" is the local SEAT (which may not be
  // the active player), and you can only act on your own turn. Local play unchanged.
  function isOnline() { return !!(UI && UI.net); }
  function onlineSeat() { return (UI && UI.net && UI.net.seat != null) ? UI.net.seat : -1; }
  function myTurn() { return !!(G && G.turn === onlineSeat()); }
  const me = () => G.players[(isOnline() && UI.net.seat >= 0) ? UI.net.seat : G.turn];
  const isHuman = (pid) => !G.players[pid].isAI;
  const ball = (color, cls, label) =>
    `<div class="ball ${color} ${cls || ''}" title="${BALL_NAMES[color]}" aria-hidden="true">${label != null ? '' : ''}</div>`;
  const acquireLabel = (card) => E.isPokemart(card) ? '购买道具' : '捕捉';
  function cardAriaLabel(card, aff) {
    const costs = E.ALL_TOKENS.filter(k => card.cost[k] > 0).map(k => `${card.cost[k]}${BALL_NAMES[k]}`).join('、');
    if (card.tier === 'mega') return `查看${card.name}，对应${card.stoneName}，需要${card.megaFrom}和一枚代币，${costs}，${card.vp}分，${card.bonusCount}个${BALL_NAMES[card.bonus]}折扣`;
    const effect = E.isPokemart(card) && card.effect ? `，${EFFECT_NAMES[card.effect] || '特殊效果'}` : '';
    const state = aff ? (aff.master ? `，可购买，需${aff.master}个大师球` : '，当前可获得') : '，当前不可购买';
    return `${card.name}，${TIER_NAMES[card.tier]}，${card.vp}分，${costs ? `成本${costs}` : '特殊代价'}${effect}${state}`;
  }

  // opts.aff: null | { master } from affordInfo(). master>0 => needs Master Balls
  // (purple tier + a 大师×N count badge — colour-blind-safe redundant cue).
  function cardHTML(id, opts) {
    opts = opts || {};
    const c = byId[id];
    if (!c) return `<div class="card"><div class="empty-slot">—</div></div>`;
    const aff = opts.aff;
    let cls = E.isPokemart(c) ? ' pm-card' : '', badge = '';
    if (aff) {
      cls += aff.master > 0 ? ' affordable affordable-wild' : ' affordable';
      if (aff.master > 0) badge = `<div class="wild-badge" title="买这张会花费 ${aff.master} 个大师球（万能球）">大师×${aff.master}</div>`;
    } else if (E.isPokemart(c)) cls += ' pm-locked';
    if (G.megaPlus && G.megaOffer.some(mid => E.isMegaBase(byId[mid], c))) {
      badge += '<span class="mega-mark" title="有对应的 Mega 卡" aria-hidden="true">M</span>';
    }
    const sel = (UI.selCard === id) ? ' selected' : '';
    return `<div class="card${cls}${sel}" data-card="${id}" data-zoom="${c.img}" data-focus-key="card-${id}" role="button" tabindex="0" aria-pressed="${UI.selCard === id}" aria-label="${cardAriaLabel(c, aff)}">
              <img src="${c.img}" alt="" draggable="false">${badge}
            </div>`;
  }

  // ---------------------------------------------------------------- render
  function render() {
    const focusKey = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.focusKey : '';
    const rowScroll = {};
    $$('#field [data-row-key]').forEach(el => { rowScroll[el.dataset.rowKey] = el.scrollLeft; });
    $('#controls').classList.toggle('has-mega', !!G.megasEnabled);
    renderBanner(); renderScoreStrip(); renderField(); renderMyResources(); renderSupply(); renderActionBar(); renderPlayers(); renderLog(); renderNetBar();
    document.body.classList.toggle('has-card-selection', !!UI.selCard && UI.phase === 'main');
    for (const key in rowScroll) { const el = $(`#field [data-row-key="${key}"]`); if (el) el.scrollLeft = rowScroll[key]; }
    if (focusKey) requestAnimationFrame(() => { const el = document.querySelector(`[data-focus-key="${focusKey}"]`); if (el) el.focus({ preventScroll: true }); });
    updateUndoBtn();   // keep 悔棋 button consistent with phase/turn on every state change
    syncDockH();       // keep mobile bottom-dock clearance in sync with its current height
    if (G && G.phase === 'gameover' && !UI.tutorial && !isOnline()) clearSave();   // finished game → nothing to resume
    if (window.Tutorial && Tutorial.onRender) { try { Tutorial.onRender(G, UI); } catch (e) { } } // drive the tutorial coach
  }

  // active player's held tokens + permanent bonus discounts, pinned in the dock so you
  // never have to scroll to your own panel to plan a purchase.
  function renderMyResources() {
    const host = $('#my-resources'); if (!host) return;
    const p = me();
    if (!p || p.isAI || (isOnline() && onlineSeat() < 0) || G.phase === 'gameover') { host.innerHTML = ''; host.style.display = 'none'; return; }
    host.style.display = '';
    const b = E.bonuses(G, p);
    const chips = E.ALL_TOKENS.map(c => {
      const bonus = c === 'purple' ? '—' : b[c];
      return `<div class="mychip" aria-label="${BALL_NAMES[c]}，持有 ${p.tokens[c]}，永久折扣 ${bonus}">
        ${ball(c, 'sm')}<span>${p.tokens[c]}</span><span class="mc-bon">${bonus}</span></div>`;
    });
    if (G.megasEnabled) chips.push(`<div class="mychip" aria-label="Mega 代币，持有 ${p.megaToken}">
      <div class="ball mega-token sm" aria-hidden="true"></div><span>${p.megaToken}</span><span class="mc-bon">—</span></div>`);
    host.innerHTML = `<div class="panel-title">我的资源 <span>持球 ${E.tokenTotal(p)} / ${E.TOKEN_MAX}</span></div>
      <div class="mychips"><div class="mc-label"><span>持有</span><span class="mc-bon">折扣</span></div>${chips.join('')}</div>`;
  }

  function renderBanner() {
    const p = isOnline() ? G.players[G.turn] : me();
    let txt;
    if (G.phase === 'gameover') txt = '游戏结束';
    else if (p.isAI) txt = `${escapeHTML(p.name)} · ${E.scoreOf(G, p)}分 · <span class="thinking">思考中<span class="dot"></span><span class="dot"></span><span class="dot"></span></span>`;
    else txt = `${escapeHTML(p.name)} 的回合${isOnline() && myTurn() ? '（你）' : ''} · ${E.scoreOf(G, p)}分${G.lastRound ? ' · ⚠ 最后一轮' : ''}`;
    $('#turn-banner').innerHTML = txt;
  }

  function renderScoreStrip() {
    const host = $('#score-strip'); if (!host || !G) return;
    const target = G.megasEnabled ? E.MEGA_WIN_SCORE : (G.winScore || E.WIN_SCORE);
    host.innerHTML = G.players.map((p, i) => {
      const score = E.scoreOf(G, p), balls = E.tokenTotal(p), active = i === G.turn && G.phase === 'play';
      return `<button class="score-pill${active ? ' active' : ''}" data-player="${i}" data-focus-key="score-${i}" ${active ? 'aria-current="true"' : ''}
        aria-label="查看${escapeHTML(p.name)}，${score}/${target}分，持有${balls}个精灵球${active ? '，当前回合' : ''}">
        <span class="score-dot" style="background:${SEAT_COLORS[i]}" aria-hidden="true"></span>
        <span class="score-name">${escapeHTML(p.name)}</span><b>${score}</b><small>/${target}</small><span class="score-balls">球 ${balls}</span>
      </button>`;
    }).join('');
  }

  function megaBenefit(m) {
    const base = byId[m.baseId];
    const before = base ? BALL_NAMES[base.bonus] + ' ×' + base.bonusCount + ' → ' : '';
    return before + BALL_NAMES[m.bonus] + ' ×' + m.bonusCount;
  }
  function inspectMega(m, preview) {
    const base = byId[m.baseId];
    let status = `先捕捉${TIER_NAMES[base.tier]}卡「${m.megaFrom}」`;
    if (!preview && G && (!isOnline() || onlineSeat() >= 0) && me().board.includes(base.id)) {
      const p = me();
      const missing = [];
      if (!p.megaToken) missing.push('拿取 1 枚 Mega 代币');
      const payment = E.computePayment(G, p, m);
      if (!payment.ok) missing.push(payment.error);
      status = missing.length ? missing.join(' · ') : '回合末可进化 · 扣除折扣后' + E.payDesc(payment.pay);
      if (G.evolvedThisTurn && (!isOnline() || myTurn())) status = '本回合已经进化过了';
    }
    openInspect(m.img, `<div class="route-guide">
      <b>${m.name} · ${m.vp} 分${m.megaPlus ? ' · Mega+' : ''}</b>
      <span class="stone-info">${m.stoneName} · ${m.stoneEn}</span>
      <span>${megaBenefit(m)}</span>
      <span>卡面费用　${E.payDesc(m.cost)} ＋ 1 枚 Mega 代币</span>
      <strong>${status}</strong></div>`, m.name);
  }
  function renderMegaRow(wrap, human) {
    // A single Charizard or Mewtwo cannot take both paths. Retain the unused
    // card in the saved inventory but hide it when its unique base was spent.
    const spent = new Set(G.players.flatMap(p => p.buried || []));
    const ids = G.megaOffer.filter(id => !spent.has(byId[id].baseId));
    if (!ids.length) return;
    const hasBase = id => me().board.includes(byId[id].baseId);
    const row = document.createElement('div');
    row.className = 'tier-row tier-special tier-mega';
    row.dataset.rowKey = 'mega';
    let shown = ids;
    if (G.megaPlus) {
      const groups = {
        plus: ids.filter(id => byId[id].megaPlus),
        classic: ids.filter(id => !byId[id].megaPlus),
        owned: ids.filter(hasBase),
      };
      const names = { plus: '新增', classic: '经典', owned: '已有基础' };
      const active = groups[UI.megaTab]?.length ? UI.megaTab : groups.plus.length ? 'plus' : 'classic';
      UI.megaTab = active;
      shown = groups[active];
      const nav = document.createElement('div');
      nav.className = 'mega-tabs';
      nav.setAttribute('role', 'group');
      nav.setAttribute('aria-label', '切换 Mega 卡组');
      nav.innerHTML = '<b>Mega+</b>' + Object.keys(groups).map(k =>
        `<button data-mega-tab="${k}" data-focus-key="tab-${k}" aria-pressed="${!UI.megaFolded && active === k}" ${groups[k].length ? '' : 'disabled'}>${names[k]} ${groups[k].length}</button>`
      ).join('') + `<button data-mega-fold data-focus-key="mega-fold" aria-expanded="${!UI.megaFolded}">${UI.megaFolded ? '展开' : '收起'}</button>`;
      wrap.appendChild(nav);
      if (UI.megaFolded) return;
      row.classList.add('plus-strip');
      row.dataset.rowKey = 'mega-' + active;
      if (shown.length <= 5) row.classList.add('short-strip');
    }
    const canMega = human && (UI.phase === 'main' || UI.phase === 'evolve') && me().megaToken >= 1 && !G.evolvedThisTurn;
    row.innerHTML = (G.megaPlus ? '' : '<div class="tier-label">Mega</div>') +
      '<div class="card-strip">' + shown.map(id => {
        const pay = canMega && hasBase(id) && E.computePayment(G, me(), byId[id]);
        return cardHTML(id, { aff: pay && pay.ok ? { master: pay.pay.purple } : null });
      }).join('') + '</div>';
    wrap.appendChild(row);
  }
  function renderField() {
    const wrap = $('#field');
    wrap.classList.toggle('mega-plus', !!G.megaPlus);
    wrap.innerHTML = '';
    const human = (isOnline() ? (myTurn() && netReady()) : isHuman(G.turn)) && G.phase === 'play';
    // Megas expansion: a face-up "Mega 卡" row (zoom only; you mega-evolve at end of turn)
    if (G.megasEnabled && G.megaOffer.length) renderMegaRow(wrap, human);
    const rows = [
      { tiers: ['legend', 'rare'], special: true },
      { tiers: ['stage3'] }, { tiers: ['stage2'] }, { tiers: ['stage1'] },
    ];
    for (const row of rows) {
      const rowEl = document.createElement('div');
      rowEl.className = 'tier-row' + (row.special ? ' tier-special' : '');
      rowEl.dataset.rowKey = row.tiers.join('-');
      let inner = `<div class="tier-label">${row.tiers.map(t => TIER_NAMES[t]).join('/')}</div>`;
      for (const tier of row.tiers) {
        const deckN = G.decks[tier].length;
        const canReserveDeck = human && UI.phase === 'main' && E.NORMAL_TIERS.includes(tier) && deckN > 0 && me().reserve.length < E.HAND_MAX && !G.acted;
        inner += `<div class="deck-pile ${canReserveDeck ? 'reservable' : ''}" data-tier="${tier}" ${canReserveDeck ? `data-deck="${tier}" role="button" tabindex="0" data-focus-key="deck-${tier}" aria-label="保留${TIER_NAMES[tier]}牌堆顶，剩余${deckN}张"` : ''}>
                    <div class="count">${deckN}</div><div class="deck-tag">${TIER_NAMES[tier]}牌堆</div></div>`;
        inner += '<div class="card-strip">';
        for (const id of G.field[tier]) {
          if (!id) { inner += `<div class="card"><div class="empty-slot">—</div></div>`; continue; }
          const c = byId[id];
          const aff = (human && UI.phase === 'main' && !G.acted) ? affordInfo(c) : null;
          const canReserve = human && UI.phase === 'main' && !G.acted && E.NORMAL_TIERS.includes(tier) && me().reserve.length < E.HAND_MAX;
          inner += cardHTML(id, { aff, canReserve });
        }
        inner += '</div>';
      }
      rowEl.innerHTML = inner;
      wrap.appendChild(rowEl);
    }
    // Pokémart expansion: 2 shop cards per level, shown high→low like the base rows.
    if (G.pokemartEnabled) {
      const shopHead = document.createElement('div');
      shopHead.className = 'pokemart-head';
      shopHead.innerHTML = `<div class="pokemart-brand"><span class="pokemart-bag" aria-hidden="true">🛍️</span><div><strong>PokéMart</strong><span>宝可梦商店扩展</span></div></div>
        <div class="pokemart-legend" aria-label="商店卡牌状态"><span class="pm-dot ready"></span>可购买 <span class="pm-dot wild"></span>需万能球 <span class="pm-dot locked"></span>暂不可购买</div>`;
      wrap.appendChild(shopHead);
      const shopGrid = document.createElement('div');
      shopGrid.className = 'pokemart-grid';
      for (const tier of ['pmL3', 'pmL2', 'pmL1']) {
        const rowEl = document.createElement('div');
        rowEl.className = 'tier-row tier-pokemart';
        rowEl.dataset.rowKey = tier;
        const deckN = G.decks[tier].length;
        const canReserveDeck = human && UI.phase === 'main' && deckN > 0 && me().reserve.length < E.HAND_MAX && !G.acted;
        const level = tier.slice(-1);
        let inner = `<div class="tier-label"><strong>Lv.${level}</strong><span>${level === '3' ? '高级道具' : level === '2' ? '进阶道具' : '基础道具'}</span></div>`;
        inner += `<div class="deck-pile ${canReserveDeck ? 'reservable' : ''}" data-tier="${tier}" ${canReserveDeck ? `data-deck="${tier}" role="button" tabindex="0" data-focus-key="deck-${tier}" aria-label="保留${TIER_NAMES[tier]}牌堆顶，剩余${deckN}张"` : ''}>
                    <div class="count">${deckN}</div><div class="deck-tag">商店牌堆</div></div>`;
        inner += '<div class="card-strip">';
        for (const id of G.field[tier]) {
          if (!id) { inner += `<div class="card"><div class="empty-slot">—</div></div>`; continue; }
          const c = byId[id];
          const aff = (human && UI.phase === 'main' && !G.acted) ? affordInfo(c) : null;
          const canReserve = human && UI.phase === 'main' && !G.acted && me().reserve.length < E.HAND_MAX;
          inner += cardHTML(id, { aff, canReserve });
        }
        inner += '</div>';
        rowEl.innerHTML = inner;
        shopGrid.appendChild(rowEl);
      }
      wrap.appendChild(shopGrid);
    }
  }

  // Can the active human acquire this card right now (effect-aware)? Returns null if
  // not acquirable, else { master } where master = how many Master Balls (百搭) the
  // purchase would actually spend (0 = buyable with coloured balls alone). Drives both
  // the 捕捉 button and the green (free) vs purple (needs-wildcard) highlight.
  function affordInfo(card) {
    const p = me();
    if (E.isPokemart(card) && card.effect === 'discard_buy') {
      const col = card.effectParam.discardColor, n = card.effectParam.discardCount;
      return p.board.filter(id => E.effBonusColor(G, p, id) === col).length >= n ? { master: 0 } : null;
    }
    if (E.isPokemart(card) && (card.effect === 'copy' || card.effect === 'copy_free')) {
      if (!p.board.some(id => E.effBonusColor(G, p, id))) return null; // needs a bonus card to copy
    }
    const pay = E.computePayment(G, p, card);
    if (pay.ok) return { master: pay.pay.purple };
    // otherwise see if discarding owned POKÉDEX (2 virtual master each) would cover it
    const dex = p.board.filter(id => E.isPokemart(byId[id]) && byId[id].effect === 'colorless_master').length;
    for (let k = 1; k <= dex; k++) { const pp = E.computePayment(G, p, card, k * 2); if (pp.ok) return { master: pp.pay.purple, pokedex: k }; }
    return null;
  }
  function acquireBlockReason(card) {
    const p = me();
    if (E.isPokemart(card) && card.effect === 'discard_buy') {
      const col = card.effectParam.discardColor, need = card.effectParam.discardCount;
      const have = p.board.filter(id => E.effBonusColor(G, p, id) === col).length;
      return `需弃掉 ${need} 张${BALL_NAMES[col]}奖励卡，你现有 ${have} 张`;
    }
    if (E.isPokemart(card) && (card.effect === 'copy' || card.effect === 'copy_free') && !p.board.some(id => E.effBonusColor(G, p, id))) {
      return '需先拥有至少 1 张带颜色奖励的卡，用于复制折扣';
    }
    return '';
  }
  const captureAffordable = (card) => !!affordInfo(card);

  // --- purchase ledger: an at-a-glance payment breakdown shown when a card is
  // selected. Per colour it shows 需(required) · 抵(covered free by bonuses, no
  // ball spent) · 交(balls handed back to the supply), how many 大师球 (Master /
  // wildcard) fill the shortfall, then an aggregate "你交出" strip of the exact
  // balls leaving your stash. Colour-blind safe: every state carries a symbol
  // (斜线=抵扣 / 实心=交出 / ★=大师) + numerals, never colour alone (WCAG 1.4.1).
  // Derives the same split as E.paymentBreakdown but also renders a preview when
  // the card isn't affordable yet. `info` = affordInfo(card) result (or null).
  function purchaseLedgerHTML(card, info) {
    // Repel (discard_buy) is bought by discarding cards, not balls → no ball ledger.
    if (E.isPokemart(card) && card.effect === 'discard_buy') return '';
    const p = me();
    const b = E.bonuses(G, p);
    const rows = [];
    let wildNeed = 0;
    for (const c of E.COLORS) {
      const required = card.cost[c] || 0;
      if (!required) continue;
      const bonusCovered = Math.min(required, b[c]);
      const remaining = required - bonusCovered;
      const paidColor = Math.min(remaining, p.tokens[c]);
      rows.push({ color: c, required, bonusCovered, paidColor, paidWild: remaining - paidColor });
      wildNeed += remaining - paidColor;
    }
    const mandatory = card.cost.purple || 0;                 // rare/legend printed Master
    const virtual = info && info.pokedex ? info.pokedex * 2 : 0; // wildcard from discarding 图鉴
    const masterNeed = wildNeed + mandatory;
    const masterFromStash = Math.max(0, masterNeed - virtual);
    const affordable = !!info;
    const masterShort = Math.max(0, masterNeed - p.tokens.purple - virtual);
    if (!rows.length && !mandatory) return ''; // no ball cost at all

    const pip = (extra) => `<span class="pip ball ${extra}"></span>`;
    let rowsHtml = '';
    for (const r of rows) {
      let pips = '';
      for (let i = 0; i < r.bonusCovered; i++) pips += pip(r.color + ' pip-bonus');
      for (let i = 0; i < r.paidColor; i++) pips += pip(r.color + ' pip-paid');
      for (let i = 0; i < r.paidWild; i++) pips += pip('purple pip-wild');
      const disc = r.bonusCovered ? ` <span class="pl-disc">−抵${r.bonusCovered}</span>` : '';
      const wild = r.paidWild ? ` <span class="pl-wild">(${r.paidWild}★)</span>` : '';
      rowsHtml += `<div class="pl-row">
          <span class="pl-name"><span class="ball ${r.color} xs"></span>${BALL_NAMES[r.color]}</span>
          <span class="pl-pips">${pips}</span>
          <span class="pl-calc">需${r.required}${disc} = 交<b class="pl-pay">${r.paidColor + r.paidWild}</b>${wild}</span>
        </div>`;
    }
    if (mandatory) {
      let pips = '';
      for (let i = 0; i < mandatory; i++) pips += pip('purple pip-wild');
      rowsHtml += `<div class="pl-row">
          <span class="pl-name"><span class="ball purple xs"></span>大师球·必需</span>
          <span class="pl-pips">${pips}</span>
          <span class="pl-calc">需${mandatory} = 交<b class="pl-pay">${mandatory}</b></span>
        </div>`;
    }

    let hoChips = '';
    for (const r of rows) if (r.paidColor) hoChips += `<span class="ho-chip"><span class="ball ${r.color} sm"></span>×${r.paidColor}</span>`;
    if (masterFromStash) hoChips += `<span class="ho-chip ho-master"><span class="ball purple sm"></span>★×${masterFromStash}</span>`;

    let body;
    if (!affordable) {
      body = masterShort > 0 ? `<div class="pl-short">还差 <b>${masterShort}</b> 个球 · 大师球可抵任意颜色</div>` : '';
    } else if (!hoChips) {
      body = `<div class="pl-free">✓ 免费！奖励已全额抵扣，无需交出任何球</div>`;
    } else {
      const vNote = virtual ? `<span class="pl-vnote">（含弃置图鉴抵充 ${virtual}）</span>` : '';
      body = `<div class="handover"><span class="ho-label">你交出</span>${hoChips}<span class="ho-arrow">→ 供应区</span>${vNote}</div>`;
    }

    const legend = rows.some(r => r.bonusCovered || r.paidWild)
      ? `<div class="pl-legend"><span class="lg lg-bonus"></span>奖励抵扣·免交 <span class="lg lg-paid"></span>交出该色球 <span class="lg lg-wild"></span>大师球抵充</div>`
      : '';

    return `<div class="pay-ledger${affordable ? '' : ' unafford'}">${rowsHtml}${legend}${body}</div>`;
  }

  function renderSupply() {
    const counts = {}; UI.pick.forEach(c => counts[c] = (counts[c] || 0) + 1);
    const human = (isOnline() ? (myTurn() && netReady()) : isHuman(G.turn)) && G.phase === 'play' && UI.phase === 'main' && !G.acted;
    let html = '<div class="panel-title"><span>精灵球供应</span><span>供应</span></div>';
    for (const color of E.ALL_TOKENS) {
      const isMaster = color === 'purple';
      const pick = counts[color] || 0;
      const selectable = human && !isMaster && canAddBall(color);
      const dis = (!human || isMaster || (!selectable && !pick)) ? ' disabled' : '';
      const operable = human && !isMaster && (selectable || pick);
      html += `<div class="supply-row${pick ? ' picked' : ''}${dis}" ${(!isMaster) ? `data-color="${color}" role="button" tabindex="${human ? 0 : -1}" data-focus-key="supply-${color}" aria-disabled="${!operable}" aria-pressed="${!!pick}" aria-label="${BALL_NAMES[color]}，供应${G.supply[color]}个${pick ? `，已选${pick}个` : ''}"` : `aria-label="${BALL_NAMES[color]}，供应${G.supply[color]}个，不可直接拿取"`}>
                 ${ball(color, '')}
                 <span class="name">${BALL_NAMES[color]}</span>
                 ${pick ? `<span class="picked-n">+${pick}</span>` : ''}
                 <span class="cnt">${G.supply[color]}</span>
               </div>`;
    }
    if (G.megasEnabled) {
      const canTake = human && !UI.pick.length && me().megaToken < 1 && G.supply.megaToken > 0;
      const held = me().megaToken;
      html += `<div class="supply-row mega-row${canTake ? '' : ' disabled'}" ${canTake ? 'data-take-mega="1" role="button" tabindex="0" data-focus-key="supply-mega"' : ''} title="花费整个回合获得1个 Mega 代币">
                 <div class="ball mega-token"></div>
                 <span class="name">Mega 代币${held ? '（已持有）' : ''}</span>
                 <span class="cnt">${G.supply.megaToken}</span>
               </div>`;
    }
    $('#supply').innerHTML = html;
  }

  function canAddBall(color) {
    if (G.supply[color] <= 0) return false;
    const counts = {}; UI.pick.forEach(c => counts[c] = (counts[c] || 0) + 1);
    const distinct = Object.keys(counts);
    if (UI.pick.length === 0) return true;
    if (distinct.length === 1 && counts[distinct[0]] === 2) return false;     // already a pair
    if (distinct.length === 1 && counts[distinct[0]] === 1) {
      if (color === distinct[0]) return G.supply[color] >= 4;                 // make a pair
      return UI.pick.length < 3 && G.supply[color] > 0;                       // add distinct
    }
    return UI.pick.length < 3 && !counts[color] && G.supply[color] > 0;       // add 3rd distinct
  }
  function validTakeSelection() {
    if (!UI.pick.length) return false;
    try { return !!E.actionTake(E.clone(G), UI.pick.slice()).ok; } catch (e) { return false; }
  }
  function takeGuidance() {
    const counts = {}; UI.pick.forEach(c => counts[c] = (counts[c] || 0) + 1);
    const distinct = Object.keys(counts).length;
    if (validTakeSelection()) return `已选 ${UI.pick.length} 个球，点击下方的球可移除`;
    if (UI.pick.length === 1) return G.supply[UI.pick[0]] >= 4
      ? '再选 2 个其他颜色，或再点 1 次同色球' : '再选 2 个其他颜色，同色需至少 4 个库存';
    if (UI.pick.length === 2 && distinct === 2) return '再选 1 个不同颜色';
    return '请调整已选精灵球';
  }

  function renderActionBar() {
    const bar = $('#action-bar');
    if (G.phase === 'gameover') { bar.innerHTML = '<div class="act-hint">游戏已结束。</div>'; return; }
    const p = me();
    if (p.isAI) { bar.innerHTML = '<div class="act-hint">电脑正在行动…</div>'; return; }
    if (isOnline() && !netReady()) {
      const message = UI.net.status === 'syncing' ? '正在同步最新进度…'
        : UI.net.status === 'offline' ? '网络已断开，等待网络恢复…' : '正在重新连接房间…';
      bar.innerHTML = `<div class="act-hint">${message}<br><span style="font-size:12px;opacity:.7">同步完成后可继续操作，请勿重复提交</span></div>`;
      return;
    }
    if (isOnline() && !myTurn()) { bar.innerHTML = `<div class="act-hint">等待 <b>${escapeHTML(G.players[G.turn].name)}</b> 行动…<br><span style="font-size:12px;opacity:.7">轮到你时这里会出现操作按钮</span></div>`; return; }
    if (isOnline() && UI.net.pendingAction) { bar.innerHTML = '<div class="act-hint"><span class="thinking">正在等待服务器确认 <span class="dot"></span><span class="dot"></span><span class="dot"></span></span></div>'; return; }

    if (UI.phase === 'discard') {
      const over = E.tokenTotal(p) - E.TOKEN_MAX;
      let tray = E.ALL_TOKENS.filter(c => p.tokens[c] > 0)
        .map(c => `<div class="ball ${c}" data-discard="${c}" data-focus-key="discard-${c}" role="button" tabindex="0" aria-label="归还1个${BALL_NAMES[c]}" title="归还${BALL_NAMES[c]}" style="cursor:pointer">${''}</div>`).join('');
      bar.innerHTML = `<div class="act-hint">精灵球超过 10 个，请点击归还 <b>${over}</b> 个。</div><div class="tray">${tray}</div>`;
      return;
    }
    if (UI.phase === 'evolve') {
      const opts = dedupeEvo(E.evolutionOptions(G, p));
      let html = '<div class="act-hint">回合结束 · 可进化一只宝可梦（可选，每回合至多1次）：</div>';
      for (const o of opts) {
        const from = byId[o.fromId], to = byId[o.toId];
        html += `<button class="evo-option" data-evo-from="${o.fromId}" data-evo-to="${o.toId}">
                   <b>${from.name}</b> → <b>${to.name}</b>（+${to.vp - from.vp}分，需 ${o.count} 个${BALL_NAMES[o.color]}折扣）
                 </button>`;
      }
      const mopts = G.megasEnabled ? E.megaEvolveOptions(G, p) : [];
      for (const o of mopts) {
        const from = byId[o.fromId], mega = byId[o.megaId];
        const payment = E.computePayment(G, p, mega);
        const costStr = E.payDesc(payment.pay);
        html += `<button class="evo-option mega-evo" data-mega="${o.megaId}" data-mega-from="${o.fromId}">
                   ⚡<b>${mega.name}</b> · ${megaBenefit(mega)}<br>${mega.vp === from.vp ? '分数不变' : '+' + (mega.vp - from.vp) + '分'} · ${costStr} ＋ 1 枚 Mega 代币
                 </button>`;
      }
      html += `<div class="act-buttons"><button class="primary" data-act="end-turn">不进化，结束回合</button></div>`;
      bar.innerHTML = html;
      return;
    }
    // main phase
    if (UI.pick.length) {
      const ready = validTakeSelection();
      const trayHtml = UI.pick.map((c, i) => `<button class="ball ${c} sm tray-pick" data-unpick="${i}" aria-label="移除已选的${BALL_NAMES[c]}" title="点击移除"></button>`).join('');
      bar.innerHTML = `<div class="take-selection">
        <div class="act-hint" role="status">${takeGuidance()}</div>
        <div class="tray">${trayHtml}</div>
        <div class="act-buttons"><button class="primary" data-act="confirm-take" ${ready ? '' : 'disabled'}>拿取 ${UI.pick.length} 个</button><button class="ghost" data-act="clear-take">清空</button></div>
      </div>`;
      return;
    }
    if (UI.selCard) {
      const c = byId[UI.selCard];
      const info = affordInfo(c);
      const aff = !!info;
      const loc = E.locateCard(G, UI.selCard);
      const rs = reserveState(loc, p);
      const actionText = acquireLabel(c);
      const eff = E.isPokemart(c) && c.effect ? ` · <span class="eff-tag">${EFFECT_NAMES[c.effect] || ''}</span>` : '';
      let ledger = purchaseLedgerHTML(c, info);
      const block = !aff ? acquireBlockReason(c) : '';
      if (block) ledger = `<div class="pay-ledger unafford"><div class="pl-short">⚠ ${block}</div></div>` + ledger;
      else if (!ledger && !aff) ledger = `<div class="pay-ledger unafford"><div class="pl-short">⚠ 当前资源不足</div></div>`;
      if (rs && !rs.ok) ledger += `<div class="pay-ledger unafford"><div class="pl-short">🚫 ${rs.reason}</div></div>`;
      let html = `<img class="sel-preview${E.isPokemart(c) ? ' pm-card' : ''}" src="${c.img}" alt="放大${c.name}卡面" role="button" tabindex="0"><div class="act-hint detail-title"><b>${c.name}</b><br>${TIER_NAMES[c.tier]} · ${c.vp} 分${eff}<br><span>点卡面放大</span></div><div class="detail-ledgers">${ledger}</div><div class="act-buttons">`;
      if (aff) html += `<button class="primary" data-act="capture">${actionText}</button>`;
      if (rs) html += rs.ok
        ? `<button class="${aff ? 'ghost' : 'primary'}" data-act="reserve-card">保留</button>`   // can't capture → reserving IS the main move
        : `<button class="ghost" disabled aria-disabled="true">保留</button>`;
      html += `<button class="ghost" data-act="clear-sel">取消</button></div>`;
      bar.innerHTML = html;
      return;
    }
    if (UI.selDeck) {
      bar.innerHTML = `<div class="act-hint">保留 <b>${TIER_NAMES[UI.selDeck]}</b> 牌堆顶？${G.supply.purple ? '可获得 1 个大师球。' : '当前没有剩余大师球。'}</div>
        <div class="act-buttons"><button class="primary" data-act="reserve-deck">保留牌堆顶</button><button class="ghost" data-act="clear-sel">取消</button></div>`;
      return;
    }
    bar.innerHTML = `<div class="turn-help"><div class="act-hint"><b>选择行动</b><span>拿球（3 异色或 2 同色）</span><span>点卡牌捕捉或保留</span></div></div>`;
  }

  function dedupeEvo(opts) {
    // collapse to best target per fromId (highest VP target) for a tidy list
    const best = {};
    for (const o of opts) {
      const v = byId[o.toId].vp;
      if (!best[o.fromId] || v > byId[best[o.fromId].toId].vp) best[o.fromId] = o;
    }
    return Object.values(best);
  }

  // 联机时每位玩家名字前的在线状态点：一眼看出谁掉线了（对局中很关键）
  function netDot(seat) {
    if (!isOnline() || !UI.net.roster || !UI.net.roster.length) return '';
    const r = UI.net.roster.find(x => x.seat === seat);
    if (!r || r.ai) return '';   // 电脑座位不会掉线，不画状态点（名字后已有 🤖）
    const on = !!r.connected;
    const title = on ? '在线' : '已断线（可随时重连回来）';
    return '<span class="pdot ' + (on ? 'on' : 'off') + '" title="' + title + '"></span>';
  }

  function renderPlayers() {
    const wrap = $('#players');
    wrap.innerHTML = '';
    for (let i = 0; i < G.numPlayers; i++) {
      const p = G.players[i];
      const b = E.bonuses(G, p);
      const tot = E.tokenTotal(p);                // total Poké Balls held (10 max at turn end)
      const active = (i === G.turn && G.phase === 'play');
      const el = document.createElement('div');
      el.tabIndex = -1;
      el.className = 'player' + (active ? ' active' : '') + (p.isAI ? ' ai' : '');
      // bonus + token chips
      let chips = '';
      for (const c of E.COLORS) {
        chips += `<div class="chip" aria-label="${BALL_NAMES[c]}：手中 ${p.tokens[c]} 个，永久折扣 ${b[c]}">
          ${ball(c, 'sm')}<span class="num"><small>球</small>${p.tokens[c]}</span><span class="bonus-n"><small>折</small>${b[c]}</span>
        </div>`;
      }
      chips += `<div class="chip master" aria-label="大师球：手中 ${p.tokens.purple} 个">${ball('purple', 'sm')}<span class="num">${p.tokens.purple}</span></div>`;
      // captured cards grouped by effective bonus color (Pokémart copy cards take
      // their associated colour; effect cards with no colour go in a final group).
      let stacks = '';
      const groups = E.COLORS.map(c => ({ key: c, ids: p.board.filter(id => E.effBonusColor(G, p, id) === c) }));
      groups.push({ key: null, ids: p.board.filter(id => E.effBonusColor(G, p, id) === null) });
      for (const g of groups) {
        if (!g.ids.length) continue;
        let st = '';
        g.ids.forEach((id, idx) => {
          const mc = byId[id];
          st += `<div class="mini-card${idx ? ' stacked' : ''}${E.isPokemart(mc) ? ' pm-mini' : ''}" data-zoom="${mc.img}" role="button" tabindex="0" data-focus-key="owned-${i}-${id}" aria-label="查看${mc.name}"><img src="${mc.img}" alt=""></div>`;
        });
        stacks += `<div class="color-stack"><div class="ministack">${st}</div></div>`;
      }
      // reserve: revealed only for YOUR OWN hand; others show card-backs.
      // (online, opponents' reserves arrive as {hidden,tier} stubs, never real ids.)
      const revealReserve = !p.isAI && (isOnline() ? (i === onlineSeat()) : active);
      let rz = '';
      if (p.reserve.length) {
        const cards = p.reserve.map(rid => {
          const stub = (rid && typeof rid === 'object');
          const realId = stub ? null : rid;
          const tier = stub ? rid.tier : byId[realId].tier;
          if (revealReserve && !stub) return `<div class="mini-card${UI.selCard === realId ? ' selected' : ''}${E.isPokemart(byId[realId]) ? ' pm-mini' : ''}" data-zoom="${byId[realId].img}" data-reserve-capture="${realId}" role="button" tabindex="0" data-focus-key="reserve-${realId}" aria-label="选择保留的${byId[realId].name}"><img src="${byId[realId].img}" alt=""></div>`;
          return `<div class="mini-card card-back" data-tier="${tier}"></div>`;
        }).join('');
        const hint = revealReserve ? '（点击可捕捉）' : '';
        rz = `<div class="reserve-zone"><div class="rz-title">保留区 (${p.reserve.length})${hint}</div><div class="pcards">${cards}</div></div>`;
      }
      el.innerHTML =
        `<div class="player-head">
           <div class="pavatar" style="background-color:${SEAT_COLORS[i]};background-image:url(${seatAvatar(i)});box-shadow:0 0 0 2px ${SEAT_COLORS[i]}"></div>
           <div class="pname">${netDot(i)}${escapeHTML(p.name)}</div>
           <div class="ptokens${tot > E.TOKEN_MAX ? ' over' : tot === E.TOKEN_MAX ? ' full' : ''}" title="持有的精灵球总数（回合结束上限 ${E.TOKEN_MAX} 个）" aria-label="持有精灵球 ${tot}/${E.TOKEN_MAX}"><span class="pt-lbl">球</span>${tot}<small>/${E.TOKEN_MAX}</small></div>
           <div class="pscore" aria-label="${E.scoreOf(G, p)}分，目标${G.megasEnabled ? E.MEGA_WIN_SCORE : E.WIN_SCORE}分">${E.scoreOf(G, p)}<small>/${G.megasEnabled ? E.MEGA_WIN_SCORE : E.WIN_SCORE}</small></div>
         </div>
         ${p.buried.length ? `<div class="buried-badge">已进化 ${p.buried.length} 次</div>` : ''}
         <div class="pstats">${chips}</div>
         <div class="pcards">${stacks || '<span style="color:var(--muted);font-size:12px">尚无宝可梦</span>'}</div>
         ${rz}`;
      wrap.appendChild(el);
    }
  }

  function renderLog() {
    const lines = G.log.slice(-40).map(l => `<div class="ln">${escapeHTML(l.msg)}</div>`).join('');
    const box = $('#log-lines');
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
    const prevTop = box.scrollTop;
    if (box.dataset.logHtml === lines) return; // selecting a card must not reset log reading position
    box.innerHTML = lines;
    box.dataset.logHtml = lines;
    if (atBottom || !box.dataset.hadLog) box.scrollTop = box.scrollHeight;
    else box.scrollTop = prevTop;
    box.dataset.hadLog = '1';
  }

  // ---------------------------------------------------------------- interactions
  function onSupplyClick(color) {
    if (!interactable()) return;
    if (canAddBall(color)) {
      UI.pick.push(color); UI.selCard = UI.selDeck = null; render();
      if (validTakeSelection()) focusActionPanel();
    } else if (UI.pick.includes(color)) {
      UI.pick.splice(UI.pick.lastIndexOf(color), 1); render();
    }
  }
  function onCardClick(id) {
    if (!interactable() || UI.pick.length) return;
    if (byId[id] && byId[id].tier === 'mega') return; // Mega cards: zoom only; evolve at end of turn
    UI.selCard = id; UI.selDeck = null; render(); focusActionPanel();
  }
  function onDeckClick(tier) {
    if (!interactable()) return;
    UI.selDeck = tier; UI.selCard = null; render(); focusActionPanel();
  }
  function interactable() { return G && G.phase === 'play' && UI.phase === 'main' && !G.acted && !me().isAI && !UI.busy && (!isOnline() || (myTurn() && netReady() && !UI.net.pendingAction)); }
  function focusActionPanel() {
    requestAnimationFrame(() => {
      const bar = $('#action-bar');
      const primary = bar && (bar.querySelector('button.primary:not(:disabled)') || bar.querySelector('button:not(:disabled)'));
      if (!bar || !primary) return;
      try { bar.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); } catch (e) { }
      primary.focus({ preventScroll: true });
    });
  }
  // 联机时还要求：连接正常（断线时点击会被静默丢弃，不如直接禁用）
  function netReady() { return !isOnline() || (UI.net.status === 'connected'); }

  // ---------------------------------------------------------------- animations
  const ANIM_MS = 620;
  function centerOf(el) { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }
  function flyNode(n, fx, fy, tx, ty) {
    n.style.transform = `translate(${fx}px,${fy}px)`;
    document.body.appendChild(n);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      n.style.transform = `translate(${tx}px,${ty}px) scale(.62)`;
      n.style.opacity = '0.12';
    }));
    setTimeout(() => n.remove(), ANIM_MS + 90);
  }
  function flyBall(color, rect, dc) {
    if (!rect) return;
    const n = document.createElement('div'); n.className = 'fly'; n.innerHTML = `<div class="ball ${color}"></div>`;
    flyNode(n, rect.left + rect.width / 2 - 17, rect.top + rect.height / 2 - 17, dc[0] - 17, dc[1] - 17);
  }
  function flyCard(img, rect, dc, tier) {
    const n = document.createElement('div'); n.className = 'fly fly-card';
    if (img) n.innerHTML = `<img src="${img}">`;
    else if (tier) n.setAttribute('data-tier', tier);          // blind deck reserve → tier-correct back
    else n.style.background = 'linear-gradient(135deg,#3a2a6e,#221a4a)';
    const fx = rect ? rect.left + rect.width / 2 : dc[0], fy = rect ? rect.top + rect.height / 2 : dc[1];
    flyNode(n, fx - 30, fy - 40, dc[0] - 30, dc[1] - 40);
  }
  function captureSrc(dec) {
    const src = [];
    if (!dec) return src;
    if (dec.type === 'take') {
      for (const c of (dec.colors || [])) { const el = $(`.supply-row[data-color="${c}"] .ball`); src.push({ color: c, rect: el ? el.getBoundingClientRect() : null }); }
    } else if (dec.type === 'takeMega') {
      const el = $('[data-take-mega] .ball'); src.push({ color: 'mega-token', rect: el ? el.getBoundingClientRect() : null });
    } else if (dec.cardId) {
      let el = $(`.card[data-card="${dec.cardId}"]`) || $(`[data-reserve-capture="${dec.cardId}"]`);
      const card = G.byId[dec.cardId];
      src.push({ rect: el ? el.getBoundingClientRect() : null, img: card ? card.img : null });
    } else if (dec.type === 'reserve' && dec.deck) {
      const el = $(`.deck-pile[data-tier="${dec.deck}"]`);   // blind deck reserve: fly a face-down card from the pile
      src.push({ rect: el ? el.getBoundingClientRect() : null, img: null, tier: dec.deck });
    }
    return src;
  }
  function playGhosts(src, dec, pid) {
    let panel = $$('#players .player')[pid];
    if (panel) {
      const r = panel.getBoundingClientRect();
      if (r.bottom < 0 || r.top > innerHeight) {
        const score = $(`#score-strip [data-player="${pid}"]`);
        const dock = (pid === G.turn) ? $('#my-resources') : null;
        panel = (score && score.offsetParent) ? score : (dock && dock.offsetParent ? dock : $('#turn-banner'));
      }
    }
    if (!panel) return;
    panel.classList.add('receiving'); setTimeout(() => panel.classList.remove('receiving'), 520);
    const dc = centerOf(panel);
    if (dec.type === 'take' || dec.type === 'takeMega') { for (const it of (src || [])) flyBall(it.color, it.rect, dc); }
    else if (dec.type === 'capture' || dec.type === 'reserve') { const it = (src || [])[0]; if (it) flyCard(it.img, it.rect, dc, it.tier); }
  }
  function actionReceipt(dec, pid, before) {
    const p = G.players[pid];
    if (!dec || !p || !before) return '';
    if (dec.type === 'take') {
      const counts = {};
      (dec.colors || []).forEach(c => counts[c] = (counts[c] || 0) + 1);
      const got = Object.keys(counts).map(c => `${BALL_NAMES[c]}×${counts[c]}`).join('、');
      return got ? `拿取成功：${got} · 当前 ${E.tokenTotal(p)}/${E.TOKEN_MAX} 个球` : '';
    }
    if (dec.type === 'capture') {
      const card = byId[dec.cardId], gained = E.scoreOf(G, p) - before.score;
      const paid = E.ALL_TOKENS.map(c => ({ c, n: before.tokens[c] - p.tokens[c] })).filter(x => x.n > 0)
        .map(x => `${BALL_NAMES[x.c]}×${x.n}`).join('、');
      return `${card && E.isPokemart(card) ? '购买' : '捕捉'}成功：${card ? card.name : '卡牌'}${gained ? ` · +${gained}分` : ''}${paid ? ` · 交出 ${paid}` : ' · 无需交球'}`;
    }
    if (dec.type === 'reserve') {
      const name = dec.cardId && byId[dec.cardId] ? byId[dec.cardId].name : `${TIER_NAMES[dec.deck] || ''}牌堆顶`;
      const masters = Math.max(0, p.tokens.purple - before.tokens.purple);
      return `已保留 ${name}${masters ? ` · 获得${masters}个大师球` : ''}`;
    }
    return '';
  }
  // capture source rects, apply mutation, render, animate ghosts to the player, then continue
  function applyAnimated(dec, pid, mutate, after) {
    const src = captureSrc(dec);
    const bp = G.players[pid];
    const before = { tokens: Object.assign({}, bp.tokens), score: E.scoreOf(G, bp) };
    const r = mutate();
    if (r && r.ok === false) { flashHint(r.error); return; }
    const epoch = gameEpoch;
    render(); playGhosts(src, dec, pid);
    const receipt = actionReceipt(dec, pid, before);
    if (receipt) flashHint(receipt, 'success');
    setTimeout(() => { if (epoch === gameEpoch) after(); }, ANIM_MS);   // skip if game changed (undo/new game)
  }

  function doTake() {
    const colors = UI.pick.slice(); const pid = G.turn;
    if (isOnline()) { if (sendNetAction({ type: 'take', colors }, '正在提交拿取…')) UI.pick = []; render(); return; }
    applyAnimated({ type: 'take', colors }, pid, () => { const r = E.actionTake(G, colors); if (r.ok) UI.pick = []; return r; }, afterMainAction);
  }
  function commitCapture(cid, opts) {
    const pid = G.turn;
    if (isOnline()) { if (sendNetAction({ type: 'capture', cardId: cid, opts }, '正在提交获得…')) UI.selCard = null; render(); return; }
    applyAnimated({ type: 'capture', cardId: cid }, pid, () => { const r = E.actionCapture(G, cid, opts); if (r.ok) UI.selCard = null; return r; }, afterMainAction);
  }
  function doCapture() {
    const cid = UI.selCard, card = byId[cid];
    // Cards needing player choices (Pokémart effects, or spending POKÉDEX) collect
    // them via a modal first; everything else captures immediately.
    UI.busy = true; updateUndoBtn();
    gatherCaptureOpts(card).then((opts) => {
      UI.busy = false;
      if (opts === null) { render(); return; } // cancelled
      commitCapture(cid, opts);
    });
  }

  // ---- Pokémart effect choice collection (returns a Promise<opts|null>) ----
  function pickCards(o) {
    return new Promise((resolve) => {
      const modal = $('#choice-modal'), confirm = $('#choice-confirm'), cancel = $('#choice-cancel');
      const returnFocus = document.activeElement;
      $('#choice-title').textContent = o.title;
      $('#choice-hint').textContent = o.hint || '';
      confirm.textContent = o.confirmLabel || '确认选择';
      const progress = $('#choice-progress');
      const wrap = $('#choice-cards'); wrap.innerHTML = '';
      const count = o.count, sel = [];
      const update = () => {
        confirm.disabled = sel.length !== count;
        progress.textContent = `已选 ${sel.length} / ${count}`;
        progress.classList.toggle('complete', sel.length === count);
      };
      (o.candidates || []).forEach((id) => {
        const c = byId[id];
        const owned = me().board.includes(id);
        const color = owned ? E.effBonusColor(G, me(), id) : (c.bonus && c.bonus !== 'none' ? c.bonus : null);
        const el = document.createElement('div');
        el.className = 'choice-card' + (E.isPokemart(c) ? ' pm-choice' : ''); el.dataset.id = id; el.dataset.zoom = c.img;
        el.tabIndex = 0; el.setAttribute('role', 'checkbox'); el.setAttribute('aria-checked', 'false');
        el.setAttribute('aria-label', `${c.name}，${TIER_NAMES[c.tier]}，${c.vp}分${color ? `，${BALL_NAMES[color]}奖励` : ''}`);
        el.innerHTML = `<img src="${c.img}" alt=""><span>${c.name}</span><small>${TIER_NAMES[c.tier]} · ${c.vp}分${color ? ` · ${BALL_NAMES[color]}奖励` : ''}</small>`;
        const toggle = () => {
          const i = sel.indexOf(id);
          if (i >= 0) { sel.splice(i, 1); el.classList.remove('sel'); }
          else {
            if (count === 1) { sel.length = 0; wrap.querySelectorAll('.choice-card').forEach(x => { x.classList.remove('sel'); x.setAttribute('aria-checked', 'false'); }); }
            else if (sel.length >= count) return;
            sel.push(id); el.classList.add('sel');
          }
          el.setAttribute('aria-checked', String(sel.includes(id)));
          update();
        };
        el.addEventListener('click', toggle);
        el.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); toggle(); } });
        wrap.appendChild(el);
      });
      update();
      const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); no(); } };
      const close = (val) => {
        modal.classList.add('hidden'); document.body.classList.remove('tutorial-choice-open');
        const game = $('#game'); if (game) game.inert = false;
        confirm.removeEventListener('click', ok); cancel.removeEventListener('click', no); document.removeEventListener('keydown', onKey);
        if (returnFocus && returnFocus.focus) returnFocus.focus({ preventScroll: true });
        resolve(val);
      };
      const ok = () => { if (sel.length === count) close(sel.slice()); };
      const no = () => close(null);
      confirm.addEventListener('click', ok); cancel.addEventListener('click', no);
      document.body.classList.toggle('tutorial-choice-open', !!(window.Tutorial && Tutorial.active && Tutorial.active()));
      const game = $('#game'); if (game) game.inert = true;
      modal.classList.remove('hidden');
      document.addEventListener('keydown', onKey);
      const firstChoice = wrap.querySelector('.choice-card');
      (firstChoice || cancel).focus();
    });
  }
  async function gatherCaptureOpts(card) {
    const p = me(); const opts = {};
    // 1) spend POKÉDEX as virtual master balls if needed to afford it (not for REPEL)
    if (card.effect !== 'discard_buy' && !E.canAfford(G, p, card)) {
      const dex = p.board.filter(id => E.isPokemart(byId[id]) && byId[id].effect === 'colorless_master');
      let need = -1;
      for (let k = 0; k <= dex.length; k++) if (E.computePayment(G, p, card, k * 2).ok) { need = k; break; }
      if (need > 0) {
        const sel = await pickCards({ title: '弃用图鉴抵款', hint: `弃 ${need} 张图鉴，各抵 2 个万能球以获得这张卡`, candidates: dex, count: need, confirmLabel: `弃用 ${need} 张并继续` });
        if (!sel) return null;
        opts.spendPokedex = sel;
      }
    }
    // 2) copy association (TM / RARE CANDY)
    if (card.effect === 'copy' || card.effect === 'copy_free') {
      const cands = p.board.filter(id => E.effBonusColor(G, p, id));
      const sel = await pickCards({ title: '复制折扣（技能机 / 神奇糖果）', hint: '选择一张卡，本卡永久视同其奖励颜色', candidates: cands, count: 1, confirmLabel: '复制该奖励' });
      if (!sel) return null;
      opts.copyTargetId = sel[0];
    }
    // 3) REPEL: discard N owned cards of its colour
    if (card.effect === 'discard_buy') {
      const col = card.effectParam.discardColor, n = card.effectParam.discardCount;
      const cands = p.board.filter(id => E.effBonusColor(G, p, id) === col);
      const sel = await pickCards({ title: '驱虫喷雾', hint: `弃掉 ${n} 张${BALL_NAMES[col]}卡以获得本卡（不付精灵球）`, candidates: cands, count: n, confirmLabel: `弃掉 ${n} 张并购买` });
      if (!sel) return null;
      opts.discardCards = sel;
    }
    // 4) take a free card (EVOLVE STONE / RARE CANDY), possibly recursive
    if (card.effect === 'free' || card.effect === 'copy_free') {
      const fo = await gatherFreeTake(card);
      if (fo === null) return null;
      Object.assign(opts, fo);
    }
    return opts;
  }
  async function gatherFreeTake(parentCard) {
    const p = me();
    const cands = [];
    for (const t of E.freeTiers(parentCard)) for (const id of (G.field[t] || [])) if (id && E.freeTakeable(G, p, byId[id])) cands.push(id);
    if (!cands.length) { flashHint('场上没有符合条件的免费卡，本次免费取卡效果略过', 'info'); return { freeTakeId: undefined }; }
    const sel = await pickCards({ title: '免费获得一张卡', hint: '立即免费获得（不付其成本），结算其效果', candidates: cands, count: 1, confirmLabel: '免费获得这张卡' });
    if (!sel) return null;
    const freeId = sel[0], fc = byId[freeId], freeOpts = {};
    if (E.isPokemart(fc) && (fc.effect === 'copy' || fc.effect === 'copy_free')) {
      const cc = p.board.filter(id => E.effBonusColor(G, p, id));
      const cp = await pickCards({ title: `关联「${fc.name}」`, hint: '为免费获得的卡选择复制奖励的卡', candidates: cc, count: 1, confirmLabel: '复制该奖励' });
      if (!cp) return null;
      freeOpts.copyTargetId = cp[0];
    }
    if (E.isPokemart(fc) && (fc.effect === 'free' || fc.effect === 'copy_free')) {
      const sub = await gatherFreeTake(fc);
      if (sub === null) return null;
      Object.assign(freeOpts, sub);
    }
    return { freeTakeId: freeId, freeOpts };
  }
  function doReserveCard() {
    const cid = UI.selCard, pid = G.turn;
    if (isOnline()) { if (sendNetAction({ type: 'reserve', target: { fromField: cid } }, '正在提交保留…')) UI.selCard = null; render(); return; }
    applyAnimated({ type: 'reserve', cardId: cid }, pid, () => { const r = E.actionReserve(G, { fromField: cid }); if (r.ok) UI.selCard = null; return r; }, afterMainAction);
  }
  function doReserveDeck() {
    const tier = UI.selDeck, pid = G.turn;
    if (isOnline()) { if (sendNetAction({ type: 'reserve', target: { fromDeck: tier } }, '正在提交保留…')) UI.selDeck = null; render(); return; }
    applyAnimated({ type: 'reserve', deck: tier }, pid, () => { const r = E.actionReserve(G, { fromDeck: tier }); if (r.ok) UI.selDeck = null; return r; }, afterMainAction);
  }
  function decodePlan(plan) {
    const a = plan && plan.action; if (!a) return { type: 'pass' };
    if (a.type === 'take') return { type: 'take', colors: a.colors };
    if (a.type === 'capture') return { type: 'capture', cardId: a.cardId };
    if (a.type === 'reserve') return { type: 'reserve', cardId: (a.target && a.target.fromField) || null, deck: (a.target && a.target.fromDeck) || null };
    if (a.type === 'takeMega') return { type: 'takeMega' };
    return { type: 'pass' };
  }

  // ---------------------------------------------------------------- undo (悔棋, vs AI)
  let undoStack = [];
  // bumped whenever G is reassigned (new game / undo / leave game); pending timers
  // capture the epoch and bail if it changed, so a stale timer can't mutate a fresh game.
  let gameEpoch = 0;
  function pushUndo() { undoStack.push({ s: E.clone(G), log: G.log.slice() }); if (undoStack.length > 60) undoStack.shift(); }
  function doUndo() {
    if (UI.busy || undoStack.length < 2) return;
    undoStack.pop();                                   // drop current turn's snapshot
    const snap = undoStack[undoStack.length - 1];      // back to previous human-turn start
    G = E.clone(snap.s); G.log = snap.log.slice(); gameEpoch++;   // cancel any in-flight timers
    UI.phase = 'main'; UI.pick = []; UI.selCard = UI.selDeck = null; UI.busy = false;
    autosave(); render(); updateUndoBtn();
  }
  // Keep the button between re-renders, out of the way of card and take confirmations.
  const undoButton = $('#undo-btn');
  function updateUndoBtn() {
    const slot = $('#action-bar .turn-help');
    const show = slot && UI.hasAI && UI.humans === 1 && G && G.phase === 'play' &&
      UI.phase === 'main' && !me().isAI && !UI.busy && undoStack.length >= 2;
    undoButton.classList.toggle('hidden', !show);
    if (show) slot.appendChild(undoButton);
  }
  function doDiscard(color) {
    if (UI.phase !== 'discard') return;
    if (isOnline()) { sendNetAction({ type: 'discard', color }, '正在归还精灵球…'); render(); return; }
    E.actionDiscard(G, color);
    if (!E.needsDiscard(G, me())) toEvolveOrEnd();
    render();
  }
  function doEvolve(fromId, toId) {
    if (isOnline()) { sendNetAction({ type: 'evolve', fromId, toId }, '正在提交进化…'); render(); return; }
    const r = E.actionEvolve(G, fromId, toId);
    if (!r.ok) { flashHint(r.error); return; }
    flashHint(`进化成功：${byId[fromId].name} → ${byId[toId].name}`, 'success');
    endTurn();
  }
  function doMegaEvolve(megaId, fromId) {
    if (isOnline()) { sendNetAction({ type: 'megaEvolve', megaId, fromId }, '正在提交超级进化…'); render(); return; }
    const r = E.actionMegaEvolve(G, megaId, fromId);
    if (!r.ok) { flashHint(r.error); return; }
    flashHint(`超级进化成功：${byId[fromId].name} → ${byId[megaId].name}`, 'success');
    endTurn();
  }
  function doTakeMega() {
    if (!interactable()) return;
    if (isOnline()) { sendNetAction({ type: 'takeMega' }, '正在提交 Mega 代币…'); render(); return; }
    const r = E.actionTakeMega(G);
    if (!r.ok) { flashHint(r.error); return; }
    flashHint('获得 1 枚 Mega 代币', 'success');
    afterMainAction();
  }

  function afterMainAction() {
    UI.selCard = UI.selDeck = null; UI.pick = [];
    if (E.needsDiscard(G, me())) { UI.phase = 'discard'; render(); return; }
    toEvolveOrEnd();
  }
  function toEvolveOrEnd() {
    const opts = E.evolutionOptions(G, me());
    const mopts = G.megasEnabled ? E.megaEvolveOptions(G, me()) : [];
    if ((opts.length || mopts.length) && !me().isAI) { UI.phase = 'evolve'; render(); return; }
    endTurn();
  }
  function endTurn() {
    if (isOnline()) { sendNetAction({ type: 'endTurn' }, '正在结束回合…'); render(); return; }
    const r = E.endTurn(G);
    UI.phase = 'main'; UI.pick = []; UI.selCard = UI.selDeck = null;
    if (G.phase === 'gameover') { render(); showWin(); return; }
    render();
    beginTurn();
  }

  // ---------------------------------------------------------------- turn control
  function beginTurn() {
    if (G.phase === 'gameover') { updateUndoBtn(); return; }
    autosave();                               // snapshot the clean turn start (resume point)
    const p = me();
    if (p.isAI) { render(); updateUndoBtn(); const e = gameEpoch; setTimeout(() => { if (e === gameEpoch) aiPlay(); }, 120); return; }
    if (UI.hasAI && UI.humans === 1) pushUndo(); // snapshot each human turn start (undo target; 1-human-vs-AI only)
    // hotseat: hide previous player's hidden info before a human's turn
    if (UI.humans >= 2) { showPassOverlay(p); }
    else render();
    updateUndoBtn();
  }

  function showPassOverlay(p) {
    let ov = $('#pass-overlay');
    if (!ov) {
      ov = document.createElement('div'); ov.id = 'pass-overlay';
      ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-labelledby', 'pass-title');
      document.body.appendChild(ov);
    }
    ov.innerHTML = `<div class="po-inner"><div class="pavatar" style="margin:0 auto 14px;width:56px;height:56px;background-color:${SEAT_COLORS[G.turn]};background-image:url(${seatAvatar(G.turn)});box-shadow:0 0 0 3px ${SEAT_COLORS[G.turn]}"></div>
      <h2 id="pass-title">请将设备交给<br>${escapeHTML(p.name)}</h2><p>其他玩家的保留区会保持隐藏</p>
      <button class="primary" id="ready-btn" style="margin-top:16px;padding:12px 30px">我准备好了</button></div>`;
    const game = $('#game'); if (game) game.inert = true;
    ov.classList.remove('hidden');
    $('#ready-btn').onclick = () => {
      ov.classList.add('hidden'); if (game) game.inert = false; render();
      requestAnimationFrame(() => { const first = $('#supply [role="button"]'); if (first) first.focus({ preventScroll: true }); });
    };
    $('#ready-btn').focus();
    renderBanner();
  }

  let policyLoaded = false;
  function loadPolicy() {
    if (policyLoaded || !window.AZAI) return;
    fetch('assets/policy.json').then(r => (r.ok ? r.json() : null)).then(j => {
      if (j && j.weights) { AZAI.setWeights(j); policyLoaded = true; }
    }).catch(() => {});
  }

  function aiPlay() {
    if (G.phase === 'gameover') return;
    const p = me(), pid = G.turn, epoch = gameEpoch;
    UI.busy = true; updateUndoBtn();
    // 究极 runs a real determinized MCTS (validated ~58% vs 高手 in 2p). It only helps HEAD-TO-HEAD:
    // measured worse than 高手 at 3-4p (multiplayer search is misled by opponent/kingmaking noise),
    // so above 2 players 究极 falls back to the heuristic. The search itself IS the "thinking" time,
    // so use a short artificial pacing for it instead of the full 1.7–3.2s.
    const isUltra = p.diff === 'ultra' && window.VSearch && G.numPlayers === 2;
    const think = isUltra ? (250 + Math.random() * 250) : (1700 + Math.random() * 1500);
    // Start the heavy search NOW, in the worker, so it runs DURING the "thinking"
    // pause instead of freezing the UI after it. AZ seats keep their own sync path.
    const fallbackDiff = (p.diff === 'alphazero' || p.diff === 'ultra') ? 'hard' : (p.diff || 'hard');
    // The experimental model only encodes a single legendary slot.
    const useAZ = !G.megaPlus && p.diff === 'alphazero' && window.AZAI && AZAI.hasWeights();
    const planPromise = useAZ
      ? null
      : aiComputeAsync(isUltra ? 'ultra' : fallbackDiff, isUltra ? ULTRA_CFG : undefined);
    setTimeout(async () => {
      if (epoch !== gameEpoch) return;                // game was replaced/undone mid-think — drop this timer
      if (!G || G.phase === 'gameover') { UI.busy = false; return; }
      let dec = null, applyFn = null;
      // AlphaZero seat: net-guided MCTS; fall back to heuristic if the net move fails
      if (useAZ) {
        let a = null; try { a = AZAI.mctsMove(G, 100); } catch (e) { a = null; }
        if (a != null) {
          dec = AZAI.decodeAction ? AZAI.decodeAction(G, a) : { type: 'pass' };
          applyFn = () => { try { AZAI.stepAuto(G, a); } catch (e) { } };
        }
      }
      if (!applyFn) {                                  // heuristic / 究极-search (default seat, or AZ fallback)
        const plan = planPromise ? await planPromise
          : AI.chooseTurn(G, { difficulty: fallbackDiff });   // AZ seat whose net move failed
        if (epoch !== gameEpoch) return;               // undo/new-game while the worker searched
        if (!G || G.phase === 'gameover') { UI.busy = false; return; }
        // Megas moves (takeMega action, mega evolution) now come from the plan
        // itself: legalActions enumerates takeMega and AI.manage weighs mega vs
        // normal evolution — no UI bolt-ons, so search and reality stay in sync.
        dec = decodePlan(plan);
        applyFn = () => {
          if (plan.action) E.applyAction(G, plan.action); else E.actionPass(G);
          for (const c of plan.discards) E.actionDiscard(G, c);
          if (plan.megaEvolution && !G.evolvedThisTurn) E.actionMegaEvolve(G, plan.megaEvolution.megaId, plan.megaEvolution.fromId);
          else if (plan.evolution && !G.evolvedThisTurn) E.actionEvolve(G, plan.evolution.fromId, plan.evolution.toId);
          E.endTurn(G);
        };
      }
      const src = captureSrc(dec);     // capture pre-move source positions
      applyFn();                       // mutate G (incl. endTurn)
      UI.busy = false; UI.phase = 'main';
      // The human can act as soon as the board renders. Save that clean turn
      // and make undo available before the animation, even on a fast tap.
      if (G.phase === 'play' && UI.humans === 1 && !me().isAI) {
        beginTurn();
        playGhosts(src, dec, pid);
        return;
      }
      render(); playGhosts(src, dec, pid);
      if (G.phase === 'gameover') { setTimeout(() => { if (epoch === gameEpoch) showWin(); }, ANIM_MS); return; }
      setTimeout(() => { if (epoch === gameEpoch) beginTurn(); }, ANIM_MS);
    }, think);
  }

  // ---------------------------------------------------------------- win
  function showWin() {
    const scores = G.players.map((p, i) => ({ i, s: E.scoreOf(G, p), bur: p.buried.length, brd: p.board.length, name: p.name }));
    const w = G.winner;
    let rows = scores.slice().sort((a, b) => b.s - a.s || b.bur - a.bur || b.brd - a.brd)
      .map(r => `<div class="wrow${r.i === w ? ' winner' : ''}"><span>${r.i === w ? '👑 ' : ''}${escapeHTML(r.name)}</span><span>${r.s} 分 · ${r.brd} 只 · 进化 ${r.bur}</span></div>`).join('');
    // 和棋（牌与球耗尽、无人达成胜利条件）要说清楚，否则玩家看到「某某获胜」会以为是正常结束
    const stale = !!G.stalemate;
    const head = stale
      ? `<div class="win-trophy">🤝</div><h2 id="win-title">牌局结束 · ${escapeHTML(G.players[w].name)} 分数最高</h2>` +
        '<div class="win-note">卡牌与精灵球都已耗尽，无人达成胜利条件 —— 按当前分数结算</div>'
      : `<div class="win-trophy">🏆</div><h2 id="win-title">${escapeHTML(G.players[w].name)} 获胜！</h2>`;
    $('#win-content').innerHTML = head + `<div class="win-scores">${rows}</div>`;
    // 联机：房主可以原地重开，座位/房间码/邀请链接都不变；非房主等房主开
    const wa = $('#win-actions');
    if (wa) {
      if (isOnline()) {
        wa.innerHTML = UI.net.host
          ? '<button class="primary" id="win-rematch">再来一局（同房间）</button>' +
            '<button class="ghost" id="win-leave">离开房间</button>'
          : '<div class="win-wait">等待房主开下一局…</div>' +
            '<button class="ghost" id="win-leave">离开房间</button>';
        const rm = $('#win-rematch');
        if (rm) rm.addEventListener('click', () => {
          if (!window.Net || !Net.rematch()) { flashHint('连接已断开，重连后再试'); return; }
          rm.disabled = true; rm.textContent = '正在重开…';
        });
        const lv = $('#win-leave');
        if (lv) lv.addEventListener('click', () => { $('#win-modal').classList.add('hidden'); leaveOnline(); });
      } else {
        wa.innerHTML = '<button class="primary" id="play-again">再来一局</button>';
        const pa = $('#play-again');
        if (pa) pa.addEventListener('click', () => { if (window.Tutorial && Tutorial.stop) Tutorial.stop(); backToSetup(); });
      }
    }
    $('#win-modal').classList.remove('hidden');
    // 联机时按钮被换成了「再来一局（同房间）」/「离开房间」，#play-again 可能不存在，
    // 这里聚焦「弹窗里第一个按钮」而不是写死 id（否则联机结算时会抛 TypeError）。
    const firstBtn = document.querySelector('#win-actions button');
    if (firstBtn) firstBtn.focus();
  }

  let toastTimer = null;
  function flashHint(msg, tone) {
    const toast = $('#toast'); if (!toast) return;
    tone = tone || 'error';
    clearTimeout(toastTimer);
    toast.textContent = String(msg || '操作未完成');
    toast.className = `toast ${tone}`;
    toast.setAttribute('role', tone === 'error' ? 'alert' : 'status');
    toastTimer = setTimeout(() => toast.classList.add('hidden'), tone === 'error' ? 3800 : 2600);
  }

  // ---------------------------------------------------------------- zoom preview
  function setupZoom() {
    const z = $('#zoom'), img = $('#zoom-img');
    document.addEventListener('mousemove', (e) => {
      const t = e.target.closest('[data-zoom]');
      if (!t) { z.classList.add('hidden'); return; }
      img.src = t.dataset.zoom;
      z.classList.remove('hidden');
      const pad = 16, w = 260, h = 347;
      let x = e.clientX + pad, y = e.clientY + pad;
      if (x + w > innerWidth) x = e.clientX - w - pad;
      if (y + h > innerHeight) y = innerHeight - h - 6;
      z.style.left = x + 'px'; z.style.top = Math.max(6, y) + 'px';
    });
  }

  // ------------------------------------------------------- tap-to-inspect (touch)
  // On touch there is no hover; tapping a card opens a large, readable overlay.
  let inspectReturnFocus = null, inspectScreen = null;
  function openInspect(src, actionsHtml, altText) {
    const ov = $('#inspect'); if (!ov || !src) return;
    $('#zoom').classList.add('hidden');
    inspectReturnFocus = document.activeElement;
    $('#inspect-img').src = src;
    $('#inspect-img').alt = altText || '卡牌详情';
    $('#inspect-actions').innerHTML = (actionsHtml || '') + `<button class="ghost" data-inspect-close>关闭</button>`;
    inspectScreen = document.querySelector('#setup:not(.hidden), #lobby:not(.hidden), #game:not(.hidden)');
    if (inspectScreen) inspectScreen.inert = true;
    ov.classList.remove('hidden');
    $('[data-inspect-close]', ov).focus();
  }
  function closeInspect() {
    const ov = $('#inspect'); if (ov) ov.classList.add('hidden');
    if (inspectScreen) inspectScreen.inert = false;
    inspectScreen = null;
    if (inspectReturnFocus && inspectReturnFocus.focus) inspectReturnFocus.focus({ preventScroll: true });
    inspectReturnFocus = null;
  }
  // Can this field card be reserved right now? null = reserving doesn't apply (not a field card);
  // otherwise {ok, reason}. The UI shows a disabled 保留 with the rule rather than omitting the
  // button — players read a missing button as a bug ("联机时保留按钮没了").
  function reserveState(loc, p) {
    if (!loc || loc.where !== 'field') return null;
    if (!(E.NORMAL_TIERS.includes(loc.tier) || E.PM_TIERS.includes(loc.tier))) return { ok: false, reason: '稀有 / 传说不可保留，只能用大师球捕捉' };
    if (p.reserve.length >= E.HAND_MAX) return { ok: false, reason: `手牌已满（最多保留 ${E.HAND_MAX} 张）` };
    return { ok: true };
  }
  // build capture/reserve buttons for the inspect overlay, if the card is actionable now
  function inspectActionsFor(id) {
    if (!interactable()) return '';
    const p = me(), c = byId[id]; if (!c) return '';
    const loc = E.locateCard(G, id);
    const rs = loc ? reserveState(loc, p) : null, aff = !!affordInfo(c);
    let h = '';
    if (aff) h += `<button class="primary" data-inspect-act="capture">${acquireLabel(c)}</button>`;
    if (rs) h += rs.ok
      ? `<button class="${aff ? 'ghost' : 'primary'}" data-inspect-act="reserve-card">保留</button>`
      : `<button class="ghost" disabled aria-disabled="true">保留</button><span class="inspect-note">🚫 ${rs.reason}</span>`;
    return h;
  }

  // keep --dock-h in sync with the fixed mobile control dock so scroll content clears it
  function syncDockH() {
    const dock = $('#controls'); if (!dock) return;
    const onMobile = matchMedia('(max-width:999px)').matches;
    document.documentElement.style.setProperty('--dock-h', onMobile ? dock.offsetHeight + 'px' : '0px');
  }
  function trackDock() {
    const dock = $('#controls'); if (!dock) return;
    if (window.ResizeObserver) new ResizeObserver(syncDockH).observe(dock);
    const mq = matchMedia('(max-width:999px)');
    (mq.addEventListener ? mq.addEventListener('change', syncDockH) : mq.addListener && mq.addListener(syncDockH));
    window.addEventListener('resize', syncDockH, { passive: true });
    // Keep a shortcut back to the market available when browsing hands or the log.
    const topbar = $('#topbar');
    const syncReturn = () => topbar.classList.toggle('has-scrolled', window.scrollY > 120);
    window.addEventListener('scroll', syncReturn, { passive: true });
    syncReturn();
    // Board rows start snapping only after the player scrolls them (css .tier-row.snap).
    // Snapping from load pre-scrolled every row, sliding the deck pile under the sticky
    // tier label, which then swallowed the tap. Rows are rebuilt each render, so this is cheap.
    document.addEventListener('scroll', (e) => {
      const row = e.target && e.target.closest && e.target.closest('.tier-row');
      if (row) row.classList.add('snap');
    }, { capture: true, passive: true });
    window.addEventListener('orientationchange', syncDockH);
    syncDockH();
  }

  // ---------------------------------------------------------------- events
  function bind() {
    // setup
    $('#player-count').addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      $$('#player-count button').forEach(x => { x.classList.remove('active'); x.setAttribute('aria-pressed', 'false'); });
      b.classList.add('active'); buildSeats(+b.dataset.n);
      b.setAttribute('aria-pressed', 'true');
    });
    $('#start-btn').addEventListener('click', startGame);
    if ($('#opt-megas')) $('#opt-megas').addEventListener('change', syncSetupGoal);
    for (const scope of ['opt', 'lobby']) {
      $('#' + scope + '-mega-plus').addEventListener('change', e => {
        syncPool(scope);
        // The preview strip can push the start button below a phone's viewport.
        if (e.target.checked) {
          const start = $(scope === 'opt' ? '#start-btn' : '#lobby-start');
          if (start.getBoundingClientRect().bottom > innerHeight) start.scrollIntoView({ block: 'nearest' });
        }
      });
      $('#' + scope + '-pool').addEventListener('click', e => {
        const btn = e.target.closest('[data-preview-mega]');
        if (btn) inspectMega(byId[btn.dataset.previewMega], true);
      });
    }
    $('#lobby-megas').addEventListener('change', () => syncPool('lobby'));
    syncSetupGoal(); syncTutorialProgress();
    // online lobby
    if ($('#online-create')) $('#online-create').addEventListener('click', () => openOnline(makeRoomCode(), true));
    const joinModal = $('#join-modal'), joinCode = $('#join-code'), joinError = $('#join-error');
    function resetJoinError() {
      joinCode.removeAttribute('aria-invalid');
      joinError.textContent = '';
    }
    function closeJoin() {
      joinModal.classList.add('hidden');
      $('#setup').inert = false;
      $('#online-join').focus({ preventScroll: true });
    }
    $('#online-join').addEventListener('click', () => {
      resetJoinError();
      $('#setup').inert = true;
      joinModal.classList.remove('hidden');
      joinCode.focus(); joinCode.select();
    });
    $('#join-close').addEventListener('click', closeJoin);
    joinModal.addEventListener('click', e => { if (e.target === joinModal) closeJoin(); });
    joinCode.addEventListener('input', resetJoinError);
    $('#join-form').addEventListener('submit', e => {
      e.preventDefault();
      const code = roomFromInput(joinCode.value);
      if (!code) {
        joinCode.setAttribute('aria-invalid', 'true');
        joinError.textContent = '请检查 5 位字母或数字，或粘贴完整的邀请链接。';
        joinCode.focus(); joinCode.select();
        return;
      }
      closeJoin();
      openOnline(code, false);
    });
    // 大厅昵称：边打边同步给房间（去抖），所有人立刻看到新名字
    const nick = $('#lobby-nick');
    if (nick) {
      let nickTimer = null;
      nick.addEventListener('input', () => {
        const v = nick.value.trim().slice(0, 12);
        if (!v) return;
        saveNick(v);
        clearTimeout(nickTimer);
        nickTimer = setTimeout(() => { if (window.Net && UI.net) Net.setName(v); }, 350);
      });
    }
    if ($('#lobby-start')) $('#lobby-start').addEventListener('click', () => {
      if (!window.Net || !UI.net || !UI.net.host || UI.net.status !== 'connected') return;
      const megas = $('#lobby-megas').checked;
      if (!Net.start({ megas, megaPlus: megas && $('#lobby-mega-plus').checked, pokemart: $('#lobby-pokemart').checked })) flashHint('连接已断开，重连后再开始');
    });
    document.addEventListener('click', (e) => {
      if (e.target.closest('[data-net-retry]') && window.Net && UI.net) Net.retry();
    });
    // 房主调整座位：空位「＋ 电脑」、改难度、移除电脑、随机座位顺序（服务器会二次校验房主身份）
    const lobbySent = (ok) => { if (!ok) flashHint('连接已断开，重连后再试'); };
    const lobbyRoster = $('#lobby-roster');
    if (lobbyRoster) {
      lobbyRoster.addEventListener('click', (e) => {
        if (!window.Net || !UI.net) return;
        const add = e.target.closest('[data-add]'), rm = e.target.closest('[data-remove]');
        const btn = add || rm;
        if (!btn || btn.disabled) return;
        btn.disabled = true;                                 // 防连点加出两个电脑；名单一变按钮就被重绘
        setTimeout(() => { btn.disabled = false; }, 1500);   // 被拒绝/没发出时名单不变，稍后恢复可点
        if (add) { lobbySent(Net.addAI('normal')); return; }
        // 带上点击时看到的电脑名字：若在新名单到达前连点，服务器会拒绝过期的座位号，而不是误删别的电脑
        const seatNo = Number(rm.dataset.remove), seen = (UI.net.roster || []).find(p => p.seat === seatNo);
        lobbySent(Net.removeAI(seatNo, seen ? seen.name : undefined));
      });
      lobbyRoster.addEventListener('change', (e) => {
        const sel = e.target.closest('select[data-seat]');
        if (!sel || !window.Net || !UI.net) return;
        const seatNo = Number(sel.dataset.seat), seen = (UI.net.roster || []).find(p => p.seat === seatNo);
        lobbySent(Net.setAILevel(seatNo, sel.value, seen ? seen.name : undefined));
      });
    }
    if ($('#lobby-tools')) $('#lobby-tools').addEventListener('click', (e) => {
      if (e.target.closest('#lobby-shuffle') && window.Net && UI.net) lobbySent(Net.shuffle());
    });
    if ($('#lobby-leave')) $('#lobby-leave').addEventListener('click', leaveOnline);
    $('#lobby-copy').addEventListener('click', async () => {
      const link = $('#lobby-link'), invite = location.href;
      try {
        await navigator.clipboard.writeText(invite);
        link.classList.add('hidden');
        flashHint('邀请链接已复制', 'success');
      } catch (_) {
        if (!UI.net || location.href !== invite) return;
        link.value = invite; link.classList.remove('hidden');
        link.focus(); link.select();
        flashHint('请长按链接或按 Ctrl+C 复制', 'info');
      }
    });
    if ($('#tutorial-btn')) $('#tutorial-btn').addEventListener('click', () => { if (window.Tutorial) Tutorial.start('base'); });
    if ($('#tutorial-mega-btn')) $('#tutorial-mega-btn').addEventListener('click', () => { if (window.Tutorial) Tutorial.start('megas'); });
    if ($('#tutorial-pokemart-btn')) $('#tutorial-pokemart-btn').addEventListener('click', () => { if (window.Tutorial) Tutorial.start('pokemart'); });
    $('#undo-btn').addEventListener('click', doUndo);
    let rulesReturnFocus = null;
    const closeRules = () => {
      $('#rules-modal').classList.add('hidden'); $('#setup').inert = false;
      if (rulesReturnFocus) rulesReturnFocus.focus({ preventScroll: true }); rulesReturnFocus = null;
    };
    $('#rules-btn').addEventListener('click', () => {
      rulesReturnFocus = $('#rules-btn'); $('#setup').inert = true;
      $('#rules-modal').classList.remove('hidden');
      $('#rules-modal .modal-box').scrollTop = 0;
      $('#rules-title').focus({ preventScroll: true });
    });
    $('#rules-modal').addEventListener('click', (e) => { if (e.target.id === 'rules-modal' || e.target.closest('.close-rules')) closeRules(); });
    $('#menu-btn').addEventListener('click', () => {
      const message = UI.tutorial ? '退出教程，返回主菜单？'
        : isOnline() ? '离开房间，返回主菜单？座位与进度会保留，可用邀请链接重新加入。'
        : loadSave() ? '返回主菜单？稍后可从最近保存的回合开始时继续。'
        : '当前设备未保存进度，返回主菜单将丢失本局。确定退出？';
      if (confirm(message)) {
        if (isOnline()) { leaveOnline(); return; }
        if (window.Tutorial && Tutorial.stop) Tutorial.stop();
        backToSetup();
      }
    });
    // 注意：#play-again 现在由 showWin() 动态重建（联机时换成「再来一局（同房间）」），
    // 这里只做初始绑定的空安全兜底。
    if ($('#play-again')) $('#play-again').addEventListener('click', () => { if (window.Tutorial && Tutorial.stop) Tutorial.stop(); backToSetup(); });

    // delegated game clicks
    $('#supply').addEventListener('click', (e) => {
      if (e.target.closest('[data-take-mega]')) { doTakeMega(); return; }
      const r = e.target.closest('[data-color]'); if (r && r.getAttribute('aria-disabled') !== 'true') onSupplyClick(r.dataset.color);
    });
    $('#field').addEventListener('click', (e) => {
      const tab = e.target.closest('[data-mega-tab]');
      if (tab || e.target.closest('[data-mega-fold]')) {
        if (tab) UI.megaTab = tab.dataset.megaTab;
        UI.megaFolded = tab ? false : !UI.megaFolded;
        $('#zoom').classList.add('hidden'); render(); return;
      }
      const dk = e.target.closest('[data-deck]'); if (dk) { onDeckClick(dk.dataset.deck); return; }
      const cd = e.target.closest('[data-card]');
      if (cd) {
        const id = cd.dataset.card;
        const isMega = byId[id] && byId[id].tier === 'mega';
        // Mega cards (zoom-only) and any tap when it's not your turn → just enlarge for reading.
        if (isMega) { inspectMega(byId[id], false); return; }
        if (!interactable() || UI.pick.length) { openInspect(cd.dataset.zoom || (byId[id] && byId[id].img), '', byId[id] && byId[id].name); return; }
        onCardClick(id);
      }
    });
    // tap the enlarged card thumbnail in the dock to open the full-screen reader (+ act)
    $('#inspect').addEventListener('click', (e) => {
      const ia = e.target.closest('[data-inspect-act]');
      if (ia) { const a = ia.dataset.inspectAct; closeInspect(); if (a === 'capture') doCapture(); else if (a === 'reserve-card') doReserveCard(); return; }
      if (e.target.id === 'inspect' || e.target.closest('[data-inspect-close]')) closeInspect();
    });
    $('#log-toggle') && $('#log-toggle').addEventListener('click', (e) => {
      const collapsed = $('#log').classList.toggle('collapsed');
      e.target.textContent = collapsed ? '展开' : '收起';
      e.target.setAttribute('aria-expanded', String(!collapsed));
    });
    $('#action-bar').addEventListener('click', (e) => {
      if (e.target.closest('.sel-preview')) { if (UI.selCard) openInspect(byId[UI.selCard].img, inspectActionsFor(UI.selCard), byId[UI.selCard].name); return; }
      const b = e.target.closest('[data-act],[data-discard],[data-evo-from],[data-mega],[data-unpick]'); if (!b) return;
      if (b.dataset.act === 'confirm-take') doTake();
      else if (b.dataset.act === 'clear-take') { UI.pick = []; render(); }
      else if (b.dataset.unpick != null) { UI.pick.splice(+b.dataset.unpick, 1); render(); }
      else if (b.dataset.act === 'clear-sel') { UI.selCard = UI.selDeck = null; render(); }
      else if (b.dataset.act === 'capture') doCapture();
      else if (b.dataset.act === 'reserve-card') doReserveCard();
      else if (b.dataset.act === 'reserve-deck') doReserveDeck();
      else if (b.dataset.act === 'end-turn') endTurn();
      else if (b.dataset.discard) doDiscard(b.dataset.discard);
      else if (b.dataset.mega) doMegaEvolve(b.dataset.mega, b.dataset.megaFrom);
      else if (b.dataset.evoFrom) doEvolve(b.dataset.evoFrom, b.dataset.evoTo);
    });
    $('#score-strip').addEventListener('click', e => {
      const score = e.target.closest('[data-player]');
      if (!score) return;
      const panel = $$('#players .player')[Number(score.dataset.player)];
      if (!panel) return;
      panel.scrollIntoView({ block: matchMedia('(max-width:1219px)').matches ? 'start' : 'nearest' });
      panel.focus({ preventScroll: true });
    });
    $('#back-to-board').addEventListener('click', () => {
      window.scrollTo(0, 0);
      const active = $('#score-strip .active');
      if (active) active.focus({ preventScroll: true });
    });
    // own-reserve capture: clicking a revealed reserve mini-card selects it
    $('#players').addEventListener('click', (e) => {
      const mc = e.target.closest('[data-reserve-capture]');
      if (mc && interactable()) { UI.selCard = mc.dataset.reserveCapture; UI.selDeck = null; UI.pick = []; render(); focusActionPanel(); return; }
      // any other captured/opponent card: tap to enlarge & read
      const z = e.target.closest('[data-zoom]');
      if (z && z.dataset.zoom) openInspect(z.dataset.zoom, '', z.getAttribute('aria-label') || '卡牌详情');
    });
    // Div-based board controls retain the card layout while remaining fully keyboard operable.
    document.addEventListener('keydown', (e) => {
      const dialog = $$('.modal:not(.hidden),#inspect:not(.hidden)').find(x => !x.classList.contains('hidden'));
      if (dialog && e.key === 'Tab') {
        const focusable = $$('button:not(:disabled),a[href],summary,input:not(:disabled),select:not(:disabled),[tabindex]:not([tabindex="-1"])', dialog).filter(x => x.offsetParent !== null);
        if (focusable.length) {
          const first = focusable[0], last = focusable[focusable.length - 1];
          if (e.shiftKey && (document.activeElement === first || !focusable.includes(document.activeElement))) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        }
      }
      const ctl = e.target.closest && e.target.closest('[role="button"]');
      if (ctl && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); ctl.click(); return; }
      if (e.key === 'Escape') {
        if (!$('#inspect').classList.contains('hidden')) closeInspect();
        else if (!joinModal.classList.contains('hidden')) closeJoin();
        else if (!$('#rules-modal').classList.contains('hidden')) closeRules();
        else if (!dialog && !inTutorial() && interactable() && (UI.selCard || UI.selDeck || UI.pick.length)) {
          UI.selCard = UI.selDeck = null; UI.pick = []; render();
        }
      }
    });
  }

  buildSeats(2);
  // A shared preview link only preselects the variant. Never start a game or overwrite a save.
  const query = new URLSearchParams(location.search);
  if (!query.has('room') && query.get('mega') === 'plus') {
    $('#opt-megas').checked = $('#opt-mega-plus').checked = true;
  }
  bind();
  setupZoom();
  trackDock();
  offerResume();   // if a previous game was left unfinished, offer to continue it
  // deep-link: ?room=CODE → jump straight into that online lobby
  try { const rc = new URLSearchParams(location.search).get('room'); if (rc && window.Net) openOnline(rc, false); } catch (e) { }

  // lightweight debug hook (harmless in production): inspect/drive from console
  window.PSDebug = {
    get G() { return G; }, get UI() { return UI; }, E, AI, byId, render,
    afterMainAction, beginTurn, endTurn, showWin,
  };

  // public surface used by the tutorial (js/tutorial.js)
  window.PSGame = {
    E, AI, byId, MEGA_DB, POKEMART_DB,
    get DB() { return DB; },
    get G() { return G; },
    get UI() { return UI; },
    render, enterGame, backToSetup, endTurn,
    setPhase(ph) { UI.phase = ph; },
  };
})();
