/* 学生积分墙（教室大屏）：全班同屏展示，点击姓名免密进入兑换商城 */
(function () {
  'use strict';
  const { api, toast, esc, initials, subscribe } = App;
  const $ = (id) => document.getElementById(id);

  const state = {
    data: null,
    sort: 'rank',      // 默认按积分从多到少
    keyword: '',
    prev: new Map(),   // id -> total，用于分数变化动画
    sig: '',           // 数据签名，避免无变化重绘
    entering: false
  };

  const AVATAR_COLORS = [
    'linear-gradient(135deg,#6366f1,#8b5cf6)',
    'linear-gradient(135deg,#0ea5e9,#2563eb)',
    'linear-gradient(135deg,#10b981,#059669)',
    'linear-gradient(135deg,#f59e0b,#f97316)',
    'linear-gradient(135deg,#ec4899,#db2777)',
    'linear-gradient(135deg,#8b5cf6,#d946ef)',
    'linear-gradient(135deg,#14b8a6,#0891b2)',
    'linear-gradient(135deg,#64748b,#475569)'
  ];
  function avatarColor(name) {
    let h = 0;
    for (const ch of String(name || '?')) h = (h * 31 + ch.codePointAt(0)) % 9973;
    return AVATAR_COLORS[h % AVATAR_COLORS.length];
  }

  // ---------------- 时钟 ----------------
  const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  function tickClock() {
    const d = new Date();
    $('mClock').textContent =
      String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    $('mDate').textContent =
      (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + WEEK[d.getDay()];
  }

  // ---------------- 渲染 ----------------
  function sortedList() {
    if (!state.data) return [];
    const kw = state.keyword.trim().toLowerCase();
    let list = state.data.students.slice();
    if (kw) {
      list = list.filter((s) =>
        s.name.toLowerCase().includes(kw) || String(s.sid).includes(kw));
    }
    if (state.sort === 'rank') {
      list.sort((a, b) => b.total - a.total || String(a.sid).localeCompare(String(b.sid)));
    } else {
      list.sort((a, b) => String(a.sid).localeCompare(String(b.sid), 'zh-CN', { numeric: true }));
    }
    return list;
  }

  // 右侧「兑换动态」栏：待批准 / 最近兑换 / 兑换达人
  function renderSide(d) {
    const el = $('bdRedeem');
    if (!el) return;
    const pend = d.pendingRedemptions || [];
    const recent = (d.recentRedemptions || []).filter((r) => r.status === 'done');
    const rank = (d.students || []).filter((s) => s.redeemCost > 0)
      .sort((a, b) => b.redeemCost - a.redeemCost);
    const html = [];
    if (pend.length) {
      html.push('<div class="bd-side-sec warn">⏳ 待批准 ' + pend.length + '</div>');
      pend.forEach((r) => {
        html.push(`<div class="bd-side-item pending"><span class="nm">${esc(r.studentName)}</span><span class="rw">${esc(r.rewardName)}</span><span class="ct">${r.cost}分</span></div>`);
      });
    }
    if (recent.length) {
      html.push('<div class="bd-side-sec done">✅ 最近兑换</div>');
      recent.slice(0, 10).forEach((r) => {
        const ap = r.approver ? `<span class="ap" title="批准人">批:${esc(r.approver)}</span>` : '';
        html.push(`<div class="bd-side-item"><span class="nm">${esc(r.studentName)}</span><span class="rw">${esc(r.rewardName)}</span>${ap}<span class="ct">${r.cost}分</span></div>`);
      });
    }
    if (rank.length) {
      html.push('<div class="bd-side-sec rank">🏅 兑换达人 TOP3 <span style="font-weight:400;font-size:11px;opacity:.65">昨日至今</span></div>');
      rank.slice(0, 3).forEach((s, i) => {
        const medal = ['🥇', '🥈', '🥉'][i] || '🏅';
        html.push(`<div class="bd-side-item"><span class="nm">${medal} ${esc(s.name)}</span><span class="rw">用 ${s.redeemCost} 分</span><span class="ct">${s.redeemCount}次</span></div>`);
      });
    }
    el.innerHTML = html.join('') || '<div class="bd-side-empty">暂无兑换记录<br>学生兑换后会实时显示在这里</div>';
  }

  // 下方「七日冲分榜」：近 7 天得分最多的学生（同分并列同名次）
  function renderWeek(d) {
    const el = $('weekBoard');
    if (!el) return;
    const list = d.topWeek || [];
    if (!list.length) {
      el.innerHTML = '<div class="bd-side-empty">近 7 天还没有加分记录</div>';
      return;
    }
    let lastPts = null;
    let lastRank = 0;
    el.innerHTML = list.map((s, i) => {
      const rank = s.points === lastPts ? lastRank : i + 1;
      lastPts = s.points;
      lastRank = rank;
      const medal = ['🥇', '🥈', '🥉'][rank - 1] || ('#' + rank);
      return `<div class="bd-week-item ${rank <= 3 ? 'top' : ''}"><span class="md">${medal}</span><span class="nm">${esc(s.name)}</span><span class="pt">+${s.points}<i>分</i></span></div>`;
    }).join('');
  }

  function render() {
    const d = state.data;
    if (!d) return;

    $('mTotal').textContent = d.stats.classTotal;
    $('mAvg').textContent = d.stats.avg;
    $('mToday').textContent = d.stats.todayRedeem;
    $('mCount').textContent = d.stats.count;
    const title = d.meta.className ? d.meta.className + '积分墙' : '学生积分墙';
    $('boardTitle').textContent = title;
    document.title = title + ' · 积分成长中心';
    $('boardSub').textContent = [d.meta.school, '点击学生姓名即可进入兑换商城'].filter(Boolean).join(' · ');

    // 公告栏（后台「积分说明」页填写，无内容时整块隐藏）
    const bEl = $('bdBulletin');
    const bTxt = $('bdBulletinText');
    if (bEl && bTxt) {
      const text = String(d.meta.bulletin || '').trim();
      bTxt.textContent = text;
      bEl.hidden = !text;
    }

    const list = sortedList();
    const max = Math.max(100, ...d.students.map((s) => s.total));
    // 同分并列时不显示名次徽章（开学初全班同分时界面更干净）
    const sameScore = new Map();
    d.students.forEach((s) => sameScore.set(s.total, (sameScore.get(s.total) || 0) + 1));
    const grid = $('boardGrid');

    if (!list.length) {
      grid.innerHTML = '<div class="bd-empty">没有匹配的学生，换个关键词试试</div>';
    } else {
      grid.innerHTML = list.map((s) => {
        const showRank = !s.frozen && s.rank <= 3 && sameScore.get(s.total) === 1;
        const rankCls = showRank ? (s.rank === 1 ? 'r1' : s.rank === 2 ? 'r2' : 'r3') : '';
        const pct = Math.max(2, Math.min(100, Math.round((s.total / max) * 100)));
        const sub = [s.sid, s.combo && s.combo !== '待补全' ? s.combo : ''].filter(Boolean).join(' · ');
        return `
        <article class="bd-card ${rankCls} ${s.frozen ? 'is-frozen' : ''}" data-id="${s.id}" tabindex="0" role="button"
                 aria-label="进入 ${esc(s.name)} 的兑换商城">
          ${s.frozen ? '<span class="bd-flag">低于100</span>' : showRank ? `<span class="bd-rank">${s.rank}</span>` : ''}
          <div class="bd-row">
            <div class="bd-ava" style="background:${avatarColor(s.name)}">${esc(initials(s.name))}</div>
            <div class="bd-who">
              <div class="bd-name">${esc(s.name)}</div>
              <div class="bd-sub">${esc(sub)}</div>
            </div>
          </div>
          <div class="bd-scoreline">
            <span class="bd-score">${s.total}<i>分</i></span>
            <span class="bd-uses">${s.redeemCount ? '兑换 ' + s.redeemCount + ' 次' : '未兑换'}</span>
          </div>
          <div class="bd-track"><i style="width:${pct}%"></i></div>
          <div class="bd-go">进入兑换商城 →</div>
        </article>`;
      }).join('');
    }

    // 分数变化提示
    d.students.forEach((s) => {
      const before = state.prev.get(s.id);
      if (before != null && before !== s.total) {
        const card = grid.querySelector(`[data-id="${s.id}"]`);
        if (card) {
          card.classList.add('flash');
          const delta = document.createElement('span');
          delta.className = 'bd-delta ' + (s.total > before ? 'up' : 'down');
          delta.textContent = (s.total > before ? '+' : '') + (s.total - before);
          card.appendChild(delta);
        }
      }
      state.prev.set(s.id, s.total);
    });

    renderSide(d);
    renderWeek(d);
  }

  // ---------------- 数据 ----------------
  async function load(silent) {
    try {
      const d = await api.get('/api/board');
      state.data = d;
      render();
    } catch (e) {
      if (!silent) toast(e.message || '加载失败', 'err');
    }
  }

  // ---------------- 加分项 / 扣分说明 ----------------
  function renderGuide(kind) {
    const g = (state.data && state.data.guide && state.data.guide[kind]) || null;
    $('gdTitle').textContent = (g && g.title) || (kind === 'deduct' ? '扣分说明' : '加分项说明');
    const body = $('gdBody');
    if (!g || !(g.items || []).length) {
      body.innerHTML = '<div class="gd-empty">暂无说明，可在积分后台「积分说明」中填写。</div>';
      return;
    }
    const html = [];
    if (g.intro) html.push('<div class="gd-intro">' + esc(g.intro) + '</div>');
    (g.items || []).forEach((it) => {
      if (!it) return;
      if (it.g) {
        html.push('<div class="gd-group">' + esc(String(it.g).replace(/[【】]/g, '')) + '</div>');
        return;
      }
      const p = Number(it.p);
      const has = Number.isFinite(p) && p !== 0;
      html.push('<div class="gd-item"><span class="t">' + esc(it.t || '') + '</span>'
        + (has ? '<span class="p ' + (p > 0 ? 'up' : 'down') + '">' + (p > 0 ? '+' : '') + p + ' 分</span>' : '')
        + '</div>');
    });
    body.innerHTML = html.join('');
  }

  function openGuide(kind) {
    renderGuide(kind);
    const mask = $('gdMask');
    mask.classList.add('open');
    mask.scrollTop = 0;
    $('gdBody').scrollTop = 0;
  }

  function closeGuide() { $('gdMask').classList.remove('open'); }

  (function bindGuide() {
    const add = $('btnGuideAdd');
    const ded = $('btnGuideDeduct');
    if (add) add.addEventListener('click', () => openGuide('add'));
    if (ded) ded.addEventListener('click', () => openGuide('deduct'));
    const close = $('gdClose');
    if (close) close.addEventListener('click', closeGuide);
    const mask = $('gdMask');
    if (mask) mask.addEventListener('click', (e) => { if (e.target === mask) closeGuide(); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeGuide();
    });
  })();

  // ---------------- 进入兑换商城 ----------------
  async function enter(studentId) {
    if (state.entering) return;
    const s = (state.data.students || []).find((x) => x.id === studentId);
    if (!s) return;
    state.entering = true;
    // 免密进入：密码只在「确认兑换」时使用，进入/浏览商城不再输密码
    try {
      await api.post('/api/student/enter', { studentId });
      location.href = '/student.html';
    } catch (e) {
      state.entering = false;
      toast(e.message || '进入失败', 'err');
    }
  }

  $('boardGrid').addEventListener('click', (e) => {
    const card = e.target.closest('[data-id]');
    if (card) enter(card.dataset.id);
  });
  $('boardGrid').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const card = e.target.closest('[data-id]');
    if (card) { e.preventDefault(); enter(card.dataset.id); }
  });

  // ---------------- 学生密码弹窗（进入兑换 / 抽奖 / 改密） ----------------
  let authCtx = null;
  let authWantChange = false;

  function openAuth(student, onSuccess) {
    authCtx = { student, onSuccess };
    authWantChange = false;
    $('authTitle').textContent = student.name;
    $('authSub').textContent = '请输入该学生的登录密码';
    $('authPwd').value = '';
    $('authErr').textContent = '';
    $('authStepLogin').style.display = '';
    $('authStepSet').style.display = 'none';
    $('authMask').classList.add('open');
    setTimeout(() => { const el = $('authPwd'); if (el) el.focus(); }, 60);
  }
  function closeAuth() {
    const m = $('authMask'); if (m) m.classList.remove('open');
    authCtx = null;
  }
  function showSetStep(tip) {
    $('authStepLogin').style.display = 'none';
    $('authStepSet').style.display = '';
    $('authSetTip').textContent = tip || '请设置新密码（至少 6 位）';
    $('authNew1').value = ''; $('authNew2').value = '';
    $('authErr2').textContent = '';
    setTimeout(() => { const el = $('authNew1'); if (el) el.focus(); }, 60);
  }
  async function authDoLogin() {
    if (!authCtx) return;
    const pwd = ($('authPwd').value || '');
    if (!pwd) { $('authErr').textContent = '请输入密码'; return; }
    const s = authCtx.student;
    const username = s.sid || s.username || s.name;
    const okBtn = $('authOk');
    okBtn.disabled = true; okBtn.textContent = '验证中…';
    try {
      const r = await api.post('/api/login', { username, password: pwd });
      if (r && r.needSetPwd) { showSetStep('首次使用，请设置新密码（至少 6 位）'); return; }
      if (authWantChange) { showSetStep('已登录，请设置新密码'); return; }
      const cb = authCtx.onSuccess; closeAuth(); if (cb) cb();
    } catch (e) {
      $('authErr').textContent = e.message || '密码错误';
    } finally {
      okBtn.disabled = false; okBtn.textContent = '确定';
    }
  }
  async function authDoSet() {
    if (!authCtx) return;
    const p1 = ($('authNew1').value || '');
    const p2 = ($('authNew2').value || '');
    if (p1.length < 6) { $('authErr2').textContent = '密码至少 6 位'; return; }
    if (p1 !== p2) { $('authErr2').textContent = '两次输入的密码不一致'; return; }
    const okBtn = $('authSetOk');
    okBtn.disabled = true; okBtn.textContent = '保存中…';
    try {
      await api.post('/api/student/set-password', { password: p1 });
      const cb = authCtx.onSuccess; closeAuth(); if (cb) cb();
    } catch (e) {
      $('authErr2').textContent = e.message || '设置失败';
    } finally {
      okBtn.disabled = false; okBtn.textContent = '保存并继续';
    }
  }
  (function bindAuth() {
    if (!$('authMask')) return;
    $('authOk').addEventListener('click', authDoLogin);
    $('authCancel').addEventListener('click', closeAuth);
    $('authPwd').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); authDoLogin(); } });
    $('authSetOk').addEventListener('click', authDoSet);
    $('authSetCancel').addEventListener('click', closeAuth);
    $('authChange').addEventListener('click', (e) => {
      e.preventDefault();
      authWantChange = true;
      $('authSub').textContent = '输入当前密码后，可设置新密码';
      $('authPwd').focus();
    });
    $('authMask').addEventListener('click', (e) => { if (e.target === $('authMask')) closeAuth(); });
  })();

  // ---------------- 幸运积分中心入口（门类卡片跳转独立页面） ----------------
  (function bindLuck() {
    // 夺宝卡片副标题跟随后台设置（大奖名 / 消耗 / 保底）
    api.get('/api/treasure').then((d) => {
      const c = (d && d.config) || {};
      const hint = $('luckTreHint');
      if (hint && c.prizeName) hint.textContent = c.prizeName + ' · ' + c.cost + ' 分/次 · 保底 ' + c.pity + ' 抽';
    }).catch(() => { /* 忽略 */ });

    // 退出：结束当前学生登录（下一位学生进入时重新免密切换）
    const exitBtn = $('lotteryExit');
    if (exitBtn) exitBtn.addEventListener('click', async () => {
      try { await api.post('/api/logout'); } catch (e) { /* ignore */ }
      toast('已退出，请重新点击门类进入', 'ok');
    });
  })();


  // ---------------- 交互 ----------------
  $('sortSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-sort]');
    if (!btn) return;
    state.sort = btn.dataset.sort;
    [...$('sortSeg').children].forEach((b) => b.classList.toggle('on', b === btn));
    render();
  });

  let searchTimer = null;
  $('searchInput').addEventListener('input', (e) => {
    const v = e.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.keyword = v;
      render();
    }, 120);
  });

  $('refreshBtn').addEventListener('click', async () => {
    await load(false);
    toast('已刷新', 'ok');
  });

  $('fullBtn').addEventListener('click', () => {
    if (!document.fullscreenElement) {
      (document.documentElement.requestFullscreen || (() => {})).call(document.documentElement);
    } else {
      document.exitFullscreen();
    }
  });

  // 键盘：F 全屏，R 刷新
  document.addEventListener('keydown', (e) => {
    if (e.target.matches('input, textarea')) return;
    if (e.key === 'f' || e.key === 'F') $('fullBtn').click();
    if (e.key === 'r' || e.key === 'R') $('refreshBtn').click();
  });

  // ---------------- 实时同步（多端） ----------------
  function setSyncTip(state) {
    const el = $('syncTip');
    if (!el) return;
    const on = state === 'online';
    el.classList.toggle('warn', !on);
    const label = el.querySelector('span');
    if (label) label.textContent = on ? '实时同步' : (state === 'polling' ? '定时同步' : '重连中…');
  }

  let timer = null;
  subscribe((msg) => {
    if (msg.type === 'online') return;
    clearTimeout(timer);
    timer = setTimeout(() => load(true), 320);
  }, setSyncTip);
  setInterval(() => load(true), 30000);

  tickClock();
  setInterval(tickClock, 1000);

  // 已用学生统一账号登录时，把「登录」换成「退出登录」
  api.get('/api/me').then((me) => {
    const link = document.querySelector('.bd-tools a[href="/login.html"]');
    if (!link || me.role !== 'student-access') return;
    link.textContent = '退出学生端';
    link.setAttribute('href', '#');
    link.addEventListener('click', async (e) => {
      e.preventDefault();
      try { await api.post('/api/logout'); } catch (err) { /* ignore */ }
      location.href = '/login.html';
    });
  }).catch(() => {});

  load(false);
})();
