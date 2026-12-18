/* 幸运积分中心（独立页面）：积分抽奖 / 积分夺宝
 * 抽奖：5 分/次，需保留 100 底分；夺宝：固定消耗，概率按本期抽数分阶段，全班共享保底
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]);
  const api = App.api;
  const toast = App.toast;

  const state = { tab: 'lottery', students: [], busy: false, tre: null, pick: { lottery: '', treasure: '' } };

  /* ---------------- 门类切换 ---------------- */
  const TABS = {
    lottery: { title: '积分抽奖', sub: '5 分/次 · 即抽即得', logo: '🎲', sec: 'tabLottery' },
    treasure: { title: '积分夺宝', sub: '固定消耗 · 抽得越多概率越高 · 全班共享保底', logo: '💎', sec: 'tabTreasure' }
  };

  function setTab(tab) {
    const t = TABS[tab] ? tab : 'lottery';
    state.tab = t;
    document.querySelectorAll('.lk-tab').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
    Object.keys(TABS).forEach((k) => { $(TABS[k].sec).hidden = k !== t; });
    $('lkTitle').textContent = TABS[t].title;
    $('lkSub').textContent = TABS[t].sub;
    const logo = $('lkLogo');
    logo.textContent = TABS[t].logo;
    logo.classList.toggle('tre', t === 'treasure');
    document.title = TABS[t].title + ' · 幸运积分中心';
    if (history.replaceState) history.replaceState(null, '', '?tab=' + t);
    if (t === 'treasure') loadTreasure().catch(() => {});
  }

  document.querySelectorAll('.lk-tab').forEach((b) => {
    b.addEventListener('click', () => setTab(b.dataset.tab));
  });

  /* ---------------- 学生名单 + 点击切换 ---------------- */
  async function loadStudents() {
    try {
      const d = await api.get('/api/board');
      state.students = (d && d.students) || [];
      const opts = state.students.map((s) =>
        `<option value="${esc(s.name)}">${esc(s.sid || '')}</option>`).join('');
      $('loList').innerHTML = opts;
      $('treList').innerHTML = opts;
      renderPicks('lottery');
      renderPicks('treasure');
    } catch (e) { /* 忽略：仍可手输姓名 */ }
  }

  function renderPicks(kind) {
    const box = $(kind === 'lottery' ? 'loPick' : 'trePick');
    if (!box) return;
    const input = $(kind === 'lottery' ? 'loName' : 'treName');
    const cur = ((input && input.value) || '').trim();
    if (!state.students.length) { box.innerHTML = '<span class="lk-empty">学生名单加载中…</span>'; return; }
    box.innerHTML = state.students.map((s) => {
      const on = s.name === cur;
      const low = Number(s.total) < 105;
      return `<button class="lk-pick ${on ? 'on' : ''} ${low && !on ? 'dim' : ''}" data-name="${esc(s.name)}" type="button">` +
        `${esc(s.name)}<span class="pt">${Math.round(Number(s.total) || 0)}</span></button>`;
    }).join('');
    const tip = $(kind === 'lottery' ? 'loPickTip' : 'trePickTip');
    if (tip) {
      const stu = state.students.find((x) => x.name === cur);
      tip.textContent = stu ? `已选 ${stu.name} · ${Math.round(Number(stu.total) || 0)} 分` : '';
    }
  }

  function pickStudent(kind, name) {
    state.pick[kind] = name;
    const input = $(kind === 'lottery' ? 'loName' : 'treName');
    if (input) input.value = name;
    renderPicks(kind);
    if (kind === 'treasure') loadTreasure().catch(() => {});
    const btn = $(kind === 'lottery' ? 'loBtn' : 'treBtn');
    if (input) { try { input.focus(); } catch (e) { /* ignore */ } }
    return btn;
  }

  ['lottery', 'treasure'].forEach((kind) => {
    const box = $(kind === 'lottery' ? 'loPick' : 'trePick');
    if (!box) return;
    box.addEventListener('click', (e) => {
      const b = e.target.closest('.lk-pick');
      if (!b) return;
      pickStudent(kind, b.dataset.name);
    });
  });

  function findStudent(name) {
    return (state.students || []).find((x) => x.name === name || String(x.sid) === name) || null;
  }

  /** 需要该学生登录态：未登录则免密切换到该学生 */
  async function ensureStudent(stu) {
    let me = null;
    try { me = await api.get('/api/me'); } catch (e) { me = null; }
    if (!me || me.role !== 'student' || me.name !== stu.name) {
      await api.post('/api/student/enter', { studentId: stu.id });
    }
  }

  /* ---------------- 积分抽奖 ---------------- */
  const MARKS = [1, 3, 5, 10, 15, 20];
  let loTimer = null;

  function loMsg(html, cls) {
    const s = $('loStage');
    s.className = 'lk-stage' + (cls ? ' ' + cls : '');
    s.innerHTML = html;
  }

  async function loadOdds() {
    try {
      const d = await api.get('/api/lottery/info');
      const list = (d && d.prizes) || [];
      $('loOdds').innerHTML = list.map((v) => {
        const n = (v && typeof v === 'object') ? v.prize : v;
        return `<div class="lk-odd"><b>+${n} 分</b></div>`;
      }).join('') || '<div class="lk-empty">暂无奖品数据</div>';
    } catch (e) {
      $('loOdds').innerHTML = '<div class="lk-empty">奖品读取失败</div>';
    }
  }

  async function loadRecent() {
    try {
      const d = await api.get('/api/lottery/recent');
      const list = ((d && d.list) || []).slice(0, 8);
      $('loRecent').innerHTML = list.length
        ? list.map((r) => `<span class="lk-chip"><b>${esc(r.student)}</b><i>+${r.prize}</i></span>`).join('')
        : '<span class="lk-empty">还没有人中奖，快来试试</span>';
    } catch (e) {
      $('loRecent').innerHTML = '<span class="lk-empty">暂时读取不到中奖记录</span>';
    }
  }

  (function bindLottery() {
    const btn = $('loBtn');
    const input = $('loName');

    function startRoll() {
      const s = $('loStage');
      s.className = 'lk-stage rolling';
      s.innerHTML = '<span class="num">1</span><span class="unit">分</span>';
      loTimer = setInterval(() => {
        s.innerHTML = `<span class="num">${MARKS[Math.floor(Math.random() * MARKS.length)]}</span><span class="unit">分</span>`;
      }, 60);
    }
    function stopRoll(prize) {
      if (loTimer) { clearInterval(loTimer); loTimer = null; }
      const s = $('loStage');
      s.className = 'lk-stage';
      s.innerHTML = `<span class="num win">${prize}</span><span class="unit">分</span>`;
    }

    btn.addEventListener('click', async () => {
      if (state.busy) return;
      const name = (input.value || '').trim();
      if (!name) { loMsg('<span class="ph">先点一个学生姓名</span>'); return; }
      const stu = findStudent(name);
      if (!stu) { loMsg('<span class="ph">未找到该学生：' + esc(name) + '</span>'); return; }
      if (Number(stu.total) < 105) {
        loMsg(`<span class="msg">${esc(stu.name)} 目前 ${stu.total} 分，满 105 分才能抽奖</span>`);
        return;
      }
      state.busy = true; btn.disabled = true; btn.textContent = '抽奖中…';
      const t0 = Date.now();
      startRoll();
      try {
        await ensureStudent(stu);
        const r = await api.post('/api/lottery/draw', {});
        const wait = Math.max(0, 2600 - (Date.now() - t0));
        setTimeout(() => {
          stopRoll(r.prize);
          const net = Number(r.net) || 0;
          const p = document.createElement('div');
          p.className = 'msg';
          p.textContent = `${r.student} 中 ${r.prize} 分 · 净 ${net >= 0 ? '+' : ''}${net}`;
          $('loStage').appendChild(p);
          loadRecent();
          loadStudents();
          state.busy = false; btn.disabled = false; btn.textContent = '抽奖';
        }, wait);
      } catch (e) {
        if (loTimer) { clearInterval(loTimer); loTimer = null; }
        state.busy = false; btn.disabled = false; btn.textContent = '抽奖';
        loMsg('<span class="ph">' + esc(e.message || '抽奖失败') + '</span>');
      }
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); btn.click(); } });
    input.addEventListener('input', () => renderPicks('lottery'));
  })();

  /* ---------------- 积分夺宝 ---------------- */
  function treMsg(html, cls) {
    const s = $('treStage');
    s.className = 'lk-stage tre' + (cls ? ' ' + cls : '');
    s.innerHTML = html;
  }

  /* 只展示「第几抽起概率提升」，不显示具体概率数值 */
  function renderStages(round) {
    const starts = [1].concat((round && round.boostAt) || []);
    const next = (round && round.draws ? round.draws : 0) + 1;
    const rows = starts.map((from, i) => {
      const to = i + 1 < starts.length ? starts[i + 1] - 1 : 0;
      const range = to ? (from === to ? `第 ${from} 抽` : `第 ${from}–${to} 抽`) : `第 ${from} 抽起`;
      const on = next >= from && (!to || next <= to);
      const up = i === 0 ? '' : '<span class="up">↑ 概率提升</span>';
      return `<div class="lk-segrow ${on ? 'on' : ''}"><span>${range}${up}</span>` +
        `${on ? '<span class="now">当前</span>' : '<span></span>'}</div>`;
    }).join('');
    $('treStages').innerHTML = rows || '<div class="lk-empty">暂未配置</div>';
  }

  function renderTreasure(d) {
    state.tre = d || {};
    const cfg = (d && d.config) || {};
    const r = (d && d.round) || {};
    const me = (d && d.me) || {};

    $('trePrize').innerHTML = `<div class="n">🏆 ${esc(cfg.prizeName || '神秘大奖')}</div>` +
      (cfg.prizeDesc ? `<div class="d">${esc(cfg.prizeDesc)}</div>` : '') +
      (cfg.prizeImage ? `<img src="${esc(cfg.prizeImage)}" alt="大奖">` : '');

    $('treStats').innerHTML = [
      ['第 ' + (r.no || 1) + ' 期', '期号'],
      [(cfg.cost || 0) + ' 分', '单抽消耗'],
      [(r.draws || 0) + ' 次', '本期已抽'],
      [(r.pityLeft != null ? r.pityLeft : 0) + ' 抽', '距共享保底']
    ].map(([v, k]) => `<div class="lk-stat"><b>${esc(v)}</b><span>${esc(k)}</span></div>`).join('');

    const pity = $('trePity');
    if (cfg.pity > 0) {
      pity.hidden = false;
      pity.innerHTML = `<b>全班共享保底</b>：本期已累计 ${r.pity || 0} 抽，` +
        `再抽 <b>${r.pityLeft || 0}</b> 抽必出大奖（中奖后计数清零，所有人一起累计）` +
        (me.name ? `<br>${esc(me.name)}：本期 ${me.draws || 0} 抽 / ${me.spent || 0} 分` +
          (me.rank ? ` · 贡献榜第 ${me.rank} 名` : '') : '');
    } else {
      pity.hidden = true;
    }

    renderStages(r);

    const board = (d && d.board) || [];
    $('treBoard').innerHTML = board.length
      ? '<div class="lk-row h"><span class="r">#</span><span>学生</span><span class="dr">抽数</span><span class="sp">消耗</span></div>' +
        board.slice(0, 10).map((x) =>
          `<div class="lk-row ${x.rank <= 3 ? 'top' : ''} ${me.name && x.name === me.name ? 'me' : ''}">` +
          `<span class="r">${x.rank}</span><span class="nm">${esc(x.name)}</span>` +
          `<span class="dr">${x.draws} 抽</span><span class="sp">${x.spent} 分</span></div>`).join('')
      : '<div class="lk-empty">本期还没有人参与，来做第一个</div>';

    const hist = (d && d.history) || [];
    $('treHist').innerHTML = hist.length
      ? hist.map((h) => `<div class="lk-hitem">第 ${h.roundNo} 期 · ${esc(h.prize || '大奖')}` +
          `${h.winner ? ' · 得主 <b>' + esc(h.winner) + '</b>' : ' · 未抽出'}` +
          `<span class="dr" style="color:#94a3b8">（${h.draws || 0} 抽 / ${h.spent || 0} 分）</span></div>`).join('')
      : '<div class="lk-empty">还没有开出过大奖</div>';

    if (!d || d.enabled === false) {
      treMsg('<span class="msg">积分夺宝暂未开启，敬请期待</span>');
    }
  }

  async function loadTreasure() {
    const name = (($('treName') || {}).value || '').trim();
    const d = await api.get('/api/treasure' + (name ? '?name=' + encodeURIComponent(name) : ''));
    renderTreasure(d || {});
    return d;
  }

  (function bindTreasure() {
    const btn = $('treBtn');
    const input = $('treName');
    let timer = null;

    function startRoll() {
      const s = $('treStage');
      s.className = 'lk-stage tre rolling';
      const words = ['💎 夺宝中…', '✨ 正在开启宝箱…', '🔮 天机难测…'];
      let i = 0;
      s.innerHTML = '<span class="msg">' + words[0] + '</span>';
      timer = setInterval(() => {
        i = (i + 1) % words.length;
        s.innerHTML = '<span class="msg">' + words[i] + '</span>';
      }, 520);
    }
    function stopRoll(html, cls) {
      if (timer) { clearInterval(timer); timer = null; }
      treMsg(html, cls);
    }

    btn.addEventListener('click', async () => {
      if (state.busy) return;
      const name = (input.value || '').trim();
      if (!name) { treMsg('<span class="msg">先点一个学生姓名</span>'); return; }
      const stu = findStudent(name);
      if (!stu) { treMsg('<span class="msg">未找到该学生：' + esc(name) + '</span>'); return; }

      const d = await loadTreasure().catch(() => null);
      const cfg = (d && d.config) || {};
      const cost = Number(cfg.cost || 30);
      const min = 100 + cost;
      if (Number(stu.total) < min) {
        treMsg(`<span class="msg">${esc(stu.name)} 目前 ${stu.total} 分，需满 ${min} 分才能夺宝</span>`);
        return;
      }
      if (!window.confirm(`确认给「${stu.name}」夺宝 1 次，扣 ${cost} 分？`)) return;

      state.busy = true; btn.disabled = true; btn.textContent = '夺宝中…';
      const t0 = Date.now();
      startRoll();
      try {
        await ensureStudent(stu);
        const r = await api.post('/api/treasure/draw', {});
        const wait = Math.max(0, 1800 - (Date.now() - t0));
        setTimeout(() => {
          if (r.win) {
            stopRoll(`<span class="msg">🎉 ${esc(r.student)} 抽中「${esc(r.prizeName)}」！` +
              `第 ${r.roundNo} 期已结宝，新一期已开始` +
              (r.prizePoints > 0 ? `<br>额外奖励 ${r.prizePoints} 分已到账` : '') + '</span>', 'win');
          } else {
            const boosts = (r.round && r.round.boostAt) || [];
            const nb = boosts.filter((x) => x > (r.round.draws || 0))[0];
            stopRoll(`<span class="msg">未中奖 · 本期已抽 ${r.round.draws} 次` +
              (nb ? `<br>第 ${nb} 抽起概率提升` : '') +
              (cfg.pity ? `<br>全班共享保底：再抽 ${r.round.pityLeft} 抽必出大奖` : '') + '</span>');
          }
          loadTreasure().catch(() => {});
          loadStudents();
          state.busy = false; btn.disabled = false; btn.textContent = '夺宝';
        }, wait);
      } catch (e) {
        stopRoll('<span class="msg">' + esc(e.message || '夺宝失败') + '</span>');
        state.busy = false; btn.disabled = false; btn.textContent = '夺宝';
      }
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); btn.click(); } });
    input.addEventListener('input', () => renderPicks('treasure'));
    input.addEventListener('change', () => { renderPicks('treasure'); loadTreasure().catch(() => {}); });
  })();

  /* ---------------- 启动 ---------------- */
  (async function boot() {
    const tab = new URLSearchParams(location.search).get('tab');
    await loadStudents();
    setTab(tab === 'treasure' ? 'treasure' : 'lottery');
    loadOdds();
    loadRecent();
    if (tab === 'treasure') loadTreasure().catch(() => {});
  })();
})();
