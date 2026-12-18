/* 学生展示端 */
(function () {
  const { api, toast, esc, fmtTime, initials, subscribe } = App;
  const state = { me: null, data: null, pending: null, loading: false, blessing: '', blessingAsked: false };

  const $ = (id) => document.getElementById(id);

  function scoreClass(n) {
    if (n > 100) return 'high';
    if (n > 0) return '';
    return 'low';
  }

  function renderHero(s, stats) {
    $('avatar').textContent = initials(s.name);
    $('uname').textContent = s.name;
    $('umeta').textContent = [s.className, '学号 ' + s.sid, s.combo && s.combo !== '待补全' ? s.combo : '']
      .filter(Boolean).join(' · ');
    $('brandSub').textContent = [s.className, '积分成长中心'].filter(Boolean).join(' · ');
    $('totalScore').textContent = s.total;
    $('balanceSource').textContent = s.balanceSource === 'center' ? '积分中心' : '本地';
    $('streakDays').textContent = (s.streak || 0);
    $('monthEarned').textContent = '+' + stats.monthEarned;
    $('redeemCount').textContent = stats.redeemCount + ' 次';

    const badge = $('statusBadge');
    const keep = (s.exchangeMin == null || s.exchangeMin === undefined) ? 0 : Number(s.exchangeMin);
    if (s.todayClean === false) {
      // 兑换资格只看「今天有没有违纪」
      badge.className = 'status-badge is-frozen';
      badge.textContent = '⛔ 今日有违纪记录' + (s.todayViolations && s.todayViolations.length ? '（' + s.todayViolations[0] + '）' : '') + ' · 明天可兑换';
    } else if (s.frozen) {
      badge.className = 'status-badge is-frozen';
      badge.textContent = '⚠️ 当前积分为 ' + s.total + ' 分，先补正再兑换';
    } else {
      badge.className = 'status-badge';
      badge.textContent = '✅ 兑换资格正常 · 今日无违纪';
    }
    $('heroTip').innerHTML = state.blessing
      ? '<span class="bless-ico">💬</span><span class="bless-txt">' + esc(state.blessing) + '</span>'
      + '<button class="bless-refresh" type="button" title="换一句" aria-label="换一句">↻</button>'
      : '';
    $('heroTip').classList.toggle('bless-on', !!state.blessing);
  }

  /** 换一句祝福（force=1 跳过 30 分钟缓存，服务端有 15 秒节流） */
  async function refreshBlessing() {
    const btn = document.querySelector('.bless-refresh');
    if (btn && btn.disabled) return;
    if (btn) { btn.disabled = true; btn.classList.add('spin'); }
    try {
      const r = await api.get('/api/student/blessing?force=1');
      if (r && r.throttled) { toast('刚换过一句，稍等几秒再试'); return; }
      if (r && r.text) {
        state.blessing = r.text;
        if (state.me && state.data && state.data.stats) renderHero(state.me, state.data.stats);
      }
    } catch (e) {
      toast('换一句失败，稍后再试', 'err');
    } finally {
      if (btn) { btn.disabled = false; btn.classList.remove('spin'); }
    }
  }

  // 祝福旁的刷新按钮（事件委托，renderHero 重建 DOM 后仍有效）
  const heroTipEl = $('heroTip');
  if (heroTipEl) {
    heroTipEl.addEventListener('click', (e) => {
      const b = e.target.closest && e.target.closest('.bless-refresh');
      if (b) { e.preventDefault(); refreshBlessing(); }
    });
  }

  /** 进入时向 AI 要一句鼓励语（服务端 30 分钟缓存，失败回落本地文案） */
  async function loadBlessing() {
    try {
      const r = await api.get('/api/student/blessing');
      if (r && r.text) {
        state.blessing = r.text;
        if (state.me && state.data && state.data.stats) renderHero(state.me, state.data.stats);
      }
    } catch (e) { /* 祝福失败不影响主流程 */ }
  }

  function renderCatalog(catalog) {
    const grid = $('rewardGrid');
    if (!catalog.length) {
      grid.innerHTML = '<div class="empty" style="grid-column:1/-1"><span class="ico">🎁</span>暂无开放中的奖励</div>';
      return;
    }
    // 按所需积分从小到大排列，便宜的在前
    const list = catalog.slice().sort((a, b) => (Number(a.cost) || 0) - (Number(b.cost) || 0));
    grid.innerHTML = list.map((r) => {
      const limitTag = r.limitCount
        ? (r.limitType === 'day' ? '每日' : r.limitType === 'week' ? '每周' : '每月') + '限 ' + r.limitCount + ' 次'
        : '';
      return `
      <article class="reward ${r.available ? '' : 'is-locked'}">
        <div class="head">
          <div class="icon">${esc(r.icon || '🎁')}</div>
          <div>
            <h3>${esc(r.name)}</h3>
            <div class="cost"><b>${r.cost}</b> 积分</div>
          </div>
        </div>
        <div class="note">${esc(r.note || '')}</div>
        <div class="foot">
          <span class="limit-tag">${limitTag ? limitTag + (r.used ? '（已用 ' + r.used + '）' : '') : '不限次数'}</span>
          ${r.available
            ? `<button class="btn btn-soft btn-sm" data-redeem="${r.id}">立即兑换</button>`
            : `<span class="lock-reason">${esc(r.reason)}</span>`}
        </div>
      </article>`;
    }).join('');
  }

  // 「积分明细 / 我的兑换」两个栏目已移除：与 hero 中「查看详情 ›」的积分详情弹窗重复，
  // 明细改由 /api/student/points-detail 提供（全部 / 近 30 天 / 近 7 天 + 分类筛选），不再需要这里的两份渲染。

  async function load(silent) {
    if (state.loading) return;
    state.loading = true;
    try {
      const data = await api.get('/api/student/dashboard');
      data.student.exchangeMin = (data.exchangeMin == null ? 0 : Number(data.exchangeMin));
      state.data = data;
      state.me = data.student;
      // 密码系统关闭时，隐藏「修改密码」入口
      const pb = $('pwdBtn');
      if (pb) pb.style.display = data.pwdRequired === false ? 'none' : '';
      renderHero(data.student, data.stats);
      if (!state.blessingAsked) { state.blessingAsked = true; loadBlessing(); }
      renderCatalog(data.catalog);
      $('notice').textContent = data.notice || '';
      $('catalogHint').textContent = data.student.frozen
        ? '当前积分为 ' + data.student.total + ' 分，先补正再兑换'
        : (data.student.exchangeMin > 0
          ? '兑换后积分需保留 ' + data.student.exchangeMin + ' 分'
          : '');
    } catch (e) {
      if (e.status === 401) { location.href = '/board.html'; return; }
      if (!silent) toast(e.message, 'err');
    } finally {
      state.loading = false;
    }
  }

  // 点击兑换 → 二次确认
  $('rewardGrid').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-redeem]');
    if (!btn) return;
    const reward = (state.data.catalog || []).find((r) => r.id === btn.dataset.redeem);
    if (!reward) return;
    state.pending = reward;
    const remain = state.me.total - reward.cost;
    const keep = state.me.exchangeMin == null ? 0 : Number(state.me.exchangeMin);
    $('confirmBody').innerHTML = `
      <div style="display:flex;gap:12px;align-items:center;margin-bottom:12px">
        <div style="font-size:30px">${esc(reward.icon || '🎁')}</div>
        <div>
          <div style="font-weight:700;font-size:15px">${esc(reward.name)}</div>
          <div class="tiny muted" style="margin-top:3px">${esc(reward.note || '')}</div>
        </div>
      </div>
      <div style="background:#f8f9ff;border-radius:12px;padding:12px 14px;font-size:13px;line-height:2">
        消耗积分：<b style="color:#4f46e5">${reward.cost} 分</b><br>
        兑换后余额：<b>${remain} 分</b>（基础分 ${state.me.base} + 奖励分 ${state.me.bonus}）<br>
        <span class="muted tiny">兑换后余额不能低于 ${keep} 分；兑换成功后积分立即扣除，如需撤销请联系老师。</span>
      </div>
      ${state.data.pwdRequired === false ? '' :
        `<input id="confirmPwd" type="password" placeholder="请输入登录密码确认兑换" autocomplete="current-password"
        style="margin-top:12px;width:100%;padding:11px 13px;border:1px solid #c7d2fe;border-radius:10px;font-size:14px">`}`;
    $('confirmMask').classList.add('open');
    setTimeout(() => { const pw = $('confirmPwd'); if (pw) pw.focus(); }, 60);
  });

  $('cancelBtn').addEventListener('click', () => {
    $('confirmMask').classList.remove('open');
    state.pending = null;
  });
  $('confirmMask').addEventListener('click', (e) => {
    if (e.target.id === 'confirmMask') {
      $('confirmMask').classList.remove('open');
      state.pending = null;
    }
  });

  $('confirmBtn').addEventListener('click', async () => {
    if (!state.pending) return;
    const needPwd = state.data.pwdRequired !== false;
    const pwdEl = $('confirmPwd');
    const pwd = pwdEl ? (pwdEl.value || '') : '';
    if (needPwd && !pwd) { toast('请输入密码确认兑换', 'err'); return; }
    const btn = $('confirmBtn');
    btn.disabled = true;
    btn.textContent = '处理中…';
    try {
      const payload = { rewardId: state.pending.id };
      if (needPwd) payload.password = pwd;
      const res = await api.post('/api/student/redeem', payload);
      $('confirmMask').classList.remove('open');
      toast(res.message + '，剩余 ' + res.balance + ' 分', 'ok');
      state.pending = null;
      await load(true);
    } catch (e) {
      toast(e.message, 'err');
      // 尚未设置密码：直接引导去设置页（密码只在这里用到）
      if (/设置密码/.test(String(e.message || ''))) {
        setTimeout(() => { location.href = '/setpwd.html'; }, 900);
      }
    } finally {
      btn.disabled = false;
      btn.textContent = '确认兑换';
    }
  });

  // ---------------- 积分详情（完整明细，类似导师端时间线） ----------------
  let detailRange = 'all';

  function dtCls(v) { return v > 0 ? 'up' : (v < 0 ? 'down' : 'flat'); }
  function dtFmt(v) { const n = Number(v) || 0; return (n > 0 ? '+' : '') + (Math.round(n * 10) / 10); }
  /** 详情文本里会带内部 ID（rw_xxx / r_xxx / m_xxx），对学生无意义，剔除后只留可读部分 */
  function dtClean(txt) {
    return String(txt || '')
      .replace(/\b(?:rw|st|r|m)_[A-Za-z0-9]+\b/g, '')
      .replace(/\s*·\s*·\s*/g, ' · ')
      .replace(/^[\s·,，、]+|[\s·,，、]+$/g, '')
      .trim();
  }

  function syncRangeBtns() {
    document.querySelectorAll('#detailRange .dt-btn').forEach(b => {
      b.classList.toggle('on', b.dataset.range === detailRange);
    });
  }

  async function loadDetail() {
    const body = $('detailBody');
    if (!body) return;
    body.innerHTML = '<div class="tiny muted">加载中…</div>';
    try {
      const d = await api.get('/api/student/points-detail?range=' + encodeURIComponent(detailRange));
      renderDetail(d);
    } catch (e) {
      body.innerHTML = '<div class="tiny muted">读取失败：' + esc(e.message || '未知错误') + '</div>';
    }
  }

  function renderDetail(d) {
    const body = $('detailBody');
    const st = (d && d.student) || {};
    const catMeta = {};
    ((d && d.categories) || []).forEach(c => { catMeta[c.key] = c; });

    const byCat = st.byCat || {};
    const keys = Object.keys(byCat)
      .filter(k => Math.abs(Number(byCat[k]) || 0) > 0.001)
      .sort((a, b) => Math.abs(Number(byCat[b])) - Math.abs(Number(byCat[a])));
    const chips = keys.map(k => {
      const m = catMeta[k] || {};
      const v = Math.round(Number(byCat[k]) * 10) / 10;
      return `<div class="dt-chip"><span>${esc(m.icon || '·')} ${esc(m.name || k)}</span><b class="${dtCls(v)}">${dtFmt(v)}</b></div>`;
    }).join('');

    const all = [];
    Object.keys((d && d.groups) || {}).forEach(k => {
      ((d.groups[k]) || []).forEach(r => { r._cat = r.cat || k; all.push(r); });
    });

    const byDate = new Map();
    all.forEach(r => {
      const k = r.date || '未标日期';
      if (!byDate.has(k)) byDate.set(k, []);
      byDate.get(k).push(r);
    });
    const dateKeys = Array.from(byDate.keys()).filter(k => k !== '未标日期')
      .sort((a, b) => String(b).localeCompare(String(a)));
    if (byDate.has('未标日期')) dateKeys.push('未标日期');

    const timeline = dateKeys.map(k => {
      const rows = byDate.get(k);
      const noDate = k === '未标日期';
      const sum = Math.round(rows.filter(r => r.enabled !== false)
        .reduce((a, r) => a + (Number(r.points) || 0), 0) * 10) / 10;
      return `<div class="dt-day">
        <div class="dt-day-h"><span>${esc(k)}${rows.length > 1 ? ' · ' + rows.length + ' 条' : ''}</span>
          <span>${noDate ? '小计' : '当日'} ${dtFmt(sum)}</span></div>
        ${rows.map(r => {
        const m = catMeta[r._cat] || {};
        const p = Number(r.points) || 0;
        return `<div class="dt-item ${r.enabled === false ? 'off' : ''}">
            <span class="dt-cat">${esc(m.name || r._cat || '')}</span>
            <span class="dt-txt">${esc(r.title || '')}
              ${r.detail && dtClean(r.detail) ? `<span class="sub">（${esc(dtClean(r.detail))}）</span>` : ''}
              ${r.subject ? `<span class="sub"> · ${esc(r.subject)}</span>` : ''}
              ${r.enabled === false ? '<span class="sub"> · 不计分</span>' : ''}
            </span>
            <span class="dt-v ${dtCls(p)}">${dtFmt(p)}</span>
          </div>`;
      }).join('')}
      </div>`;
    }).join('');

    if ($('detailHead')) $('detailHead').textContent = (st.name || '我') + ' 的积分详情';

    body.innerHTML = `
      <div style="display:flex;gap:16px;align-items:baseline;flex-wrap:wrap;margin-bottom:12px">
        <div><span style="font-size:26px;font-weight:800;color:#4f46e5">${st.total == null ? '—' : st.total}</span><span class="tiny muted"> 分</span></div>
        <div class="tiny muted">共 ${st.eventCount == null ? all.length : st.eventCount} 条计分记录</div>
      </div>
      ${chips ? `<div class="dt-sum">${chips}</div>` : ''}
      ${timeline || '<div class="tiny muted" style="padding:18px 0">该时间段内没有积分记录</div>'}
    `;
  }

  const detailBtn = $('openDetailBtn');
  if (detailBtn) detailBtn.addEventListener('click', () => {
    detailRange = 'all';
    syncRangeBtns();
    $('detailMask').classList.add('open');
    loadDetail();
  });
  const detailCloseBtn = $('detailClose');
  if (detailCloseBtn) detailCloseBtn.addEventListener('click', () => $('detailMask').classList.remove('open'));
  const detailMaskEl = $('detailMask');
  if (detailMaskEl) detailMaskEl.addEventListener('click', (e) => {
    if (e.target.id === 'detailMask') $('detailMask').classList.remove('open');
  });
  document.querySelectorAll('#detailRange .dt-btn').forEach(b => {
    b.addEventListener('click', () => {
      detailRange = b.dataset.range;
      syncRangeBtns();
      loadDetail();
    });
  });

  $('backBtn').addEventListener('click', () => { location.href = '/board.html'; });

  $('logoutBtn').addEventListener('click', async () => {
    try { await api.post('/api/logout'); } catch (e) { /* ignore */ }
    location.href = '/board.html';
  });

  // 实时同步：老师加减分 / 兑换变更后自动刷新
  let timer = null;
  subscribe((msg) => {
    if (!state.me) return;
    if (msg.type === 'adjust' && msg.payload.studentId === state.me.id) {
      const p = msg.payload;
      toast(`${p.operator} ${p.points > 0 ? '给你加了' : '扣了'} ${Math.abs(p.points)} 分 · ${p.reason}`, p.points > 0 ? 'ok' : '');
    }
    if (msg.type === 'redeem' && msg.payload.studentId === state.me.id) {
      toast('兑换成功：' + msg.payload.rewardName, 'ok');
    }
    if (msg.type === 'cancel' && msg.payload.studentId === state.me.id) {
      toast('兑换已撤销：' + msg.payload.rewardName + '，积分已退回');
    }
    clearTimeout(timer);
    timer = setTimeout(() => load(true), 320);
  });

  setInterval(() => load(true), 60000);

  (async () => {
    // 从积分墙进入时会带上会话；未登录则回到积分墙重新选择
    try {
      const me = await api.get('/api/me');
      if (me.role !== 'student') {
        location.href = me.role === 'teacher' ? '/teacher.html' : '/board.html';
        return;
      }
    } catch (e) {
      location.href = '/board.html';
      return;
    }
    await load(false);
  })();
})();
