/* 教师管理端 */
(function () {
  const { api, toast, esc, fmtTime, subscribe, logout } = App;
  const $ = (id) => document.getElementById(id);

  /** 加减分记录的删除按钮（仅加分 / 扣分记录可删） */
  function delBtn(l, studentName) {
    if (l.type !== 'add' && l.type !== 'deduct') return '';
    return `<button class="tl-del" title="删除这条记录并回退积分"
      data-del-log="${l.id}"
      data-del-name="${esc(studentName || '')}"
      data-del-reason="${esc(l.reason || '')}"
      data-del-points="${l.points}"
      data-del-when="${esc(fmtTime(l.createdAt))}">✕</button>`;
  }

  const state = {
    me: null,
    view: 'overview',
    overview: null,
    students: [],
    redeemData: null,
    catalog: [],
    logData: null,
    logRange: 'all',
    logType: 'all',
    logSearch: '',
    detail: null,
    clients: null,
    mode: 'add',
    preset: null,
    search: '',
    sort: 'total',
    range: 'all',
    showHidden: false
  };

  // ------------------------------------------------------------------
  // 任务挑战（悬赏挑战）
  // ------------------------------------------------------------------
  let questData = null;

  async function loadQuestAdmin() {
    try {
      const d = await api.get('/api/teacher/quest');
      questData = d;
      const c = d.config || {};
      $('questMult').value = c.winMult != null ? c.winMult : 2;
      $('questG3').value = c.gold3Pct != null ? c.gold3Pct : 5;
      $('questG5').value = c.gold5Pct != null ? c.gold5Pct : 1;
      $('questRule').value = c.rule || '';
      $('questMaxPoints').value = c.maxPoints != null ? c.maxPoints : 235;
      $('questAllowLow').value = c.allowBelow100 === false ? '0' : '1';
      $('questEnabled').value = c.enabled === false ? '0' : '1';
      $('questCfgTag').textContent = (c.enabled === false ? '已关闭 · ' : '') +
        '2 倍基准 · 3 倍 ' + c.gold3Pct + '% / 5 倍 ' + c.gold5Pct + '%' + (c.maxPoints > 0 ? ' · 参与 ≤' + c.maxPoints + ' 分' : ' · 参与不限分');

      const items = d.items || [];
      $('questItemTag').textContent = items.length + ' 项';
      $('questItems').innerHTML = items.length
        ? items.map((it) => `<div style="display:flex;align-items:center;gap:8px;padding:7px 0;border-bottom:1px dashed #eef2f7">
            <span style="font-size:18px">${esc(it.icon || '🎯')}</span>
            <div style="flex:1;min-width:0">
              <div style="font-weight:600;color:#1f2937">${esc(it.title)}${it.enabled ? '' : ' <span class="pill" style="font-size:10.5px">已停用</span>'}</div>
              <div class="tiny muted">${esc(it.note || '')}</div>
            </div>
            <button class="btn btn-ghost btn-sm" data-qi-edit="${it.id}">编辑</button>
            <button class="btn btn-ghost btn-sm" data-qi-toggle="${it.id}">${it.enabled ? '停用' : '启用'}</button>
            <button class="btn btn-ghost btn-sm" style="color:var(--danger)" data-qi-del="${it.id}">删除</button>
          </div>`).join('')
        : '还没有悬赏项目，先在下方添加一条';

      const pend = d.pending || [];
      $('questPendTag').textContent = pend.length ? (pend.length + ' 条待判定') : '暂无待判定';
      $('questPending').innerHTML = pend.length
        ? pend.map((r) => `<div style="display:flex;align-items:center;gap:8px;padding:8px 0;border-bottom:1px dashed #eef2f7">
            <span style="font-size:18px">${esc(r.icon || '🎯')}</span>
            <div style="flex:1;min-width:0">
              <div><b>${esc(r.student)}</b> · ${esc(r.itemTitle)}</div>
              <div class="tiny muted">投入 ${r.stake} 分 · ${esc(fmtTime(r.createdAt))}</div>
            </div>
            <button class="btn btn-primary btn-sm" data-qj-ok="${r.id}">判定通过</button>
            <button class="btn btn-danger btn-sm" data-qj-no="${r.id}">判定失败</button>
          </div>`).join('')
        : '暂无待判定挑战';

      const rec = d.recent || [];
      $('questRecentTag').textContent = rec.length ? (rec.length + ' 条') : '暂无';
      $('questRecent').innerHTML = rec.length
        ? rec.map((r) => {
          const st = r.status === 'win'
            ? `<span style="color:#059669;font-weight:700">${r.mult} 倍 +${r.award} 分${r.mult >= 3 ? ' 🏆' : ''}</span>`
            : '<span style="color:#dc2626;font-weight:700">失败 · 不加分</span>';
          return `<div style="display:flex;align-items:center;gap:8px;padding:6px 0;border-bottom:1px dashed #eef2f7">
            <span style="flex:1">${esc(r.student)} · ${esc(r.itemTitle)} <span class="tiny muted">（投入 ${r.stake} 分）</span></span>
            ${st}<span class="tiny muted" style="width:110px;text-align:right">${esc(r.by || '')}</span></div>`;
        }).join('')
        : '还没有判定记录';
    } catch (e) { toast(e.message, 'err'); }
  }

  async function saveQuestConfig() {
    try {
      await api.post('/api/teacher/quest/config', {
        winMult: $('questMult').value,
        gold3Pct: $('questG3').value,
        gold5Pct: $('questG5').value,
        maxPoints: $('questMaxPoints').value,
        allowBelow100: $('questAllowLow').value === '1',
        enabled: $('questEnabled').value === '1',
        rule: $('questRule').value
      });
      toast('任务挑战设置已保存', 'ok');
      loadQuestAdmin();
    } catch (e) { toast(e.message, 'err'); }
  }

  async function addQuestItem() {
    const title = ($('qiTitle').value || '').trim();
    if (!title) return toast('请填写悬赏标题', 'err');
    try {
      await api.post('/api/teacher/quest/item', {
        title, note: $('qiNote').value, icon: $('qiIcon').value || '🎯'
      });
      toast('已添加悬赏：' + title, 'ok');
      $('qiTitle').value = ''; $('qiNote').value = '';
      loadQuestAdmin();
    } catch (e) { toast(e.message, 'err'); }
  }

  async function editQuestItem(id) {
    const it = (questData && questData.items || []).find((x) => x.id === id);
    if (!it) return;
    const title = window.prompt('悬赏标题', it.title);
    if (title == null) return;
    const note = window.prompt('补充说明（可留空）', it.note || '');
    if (note == null) return;
    try {
      await api.post('/api/teacher/quest/item', { id, title, note, icon: it.icon || '🎯', enabled: it.enabled });
      toast('已更新', 'ok');
      loadQuestAdmin();
    } catch (e) { toast(e.message, 'err'); }
  }

  async function toggleQuestItem(id) {
    const it = (questData && questData.items || []).find((x) => x.id === id);
    if (!it) return;
    try {
      await api.post('/api/teacher/quest/item', { id, title: it.title, note: it.note, icon: it.icon, enabled: !it.enabled });
      toast(it.enabled ? '已停用' : '已启用', 'ok');
      loadQuestAdmin();
    } catch (e) { toast(e.message, 'err'); }
  }

  async function deleteQuestItem(id) {
    const it = (questData && questData.items || []).find((x) => x.id === id);
    if (!it) return;
    if (!window.confirm('删除悬赏「' + it.title + '」？历史挑战记录会保留。')) return;
    try {
      await api.post('/api/teacher/quest/item/delete', { id });
      toast('已删除', 'ok');
      loadQuestAdmin();
    } catch (e) { toast(e.message, 'err'); }
  }

  async function judgeQuest(id, ok) {
    if (!window.confirm(ok ? '判定通过并按倍数发分？（金色传说随机触发）' : '判定失败？该学生本次不加分。')) return;
    try {
      const r = await api.post('/api/teacher/quest/judge', { id, ok });
      toast(r.message || (ok ? '已通过' : '已判定失败'), ok ? 'ok' : 'err');
      loadQuestAdmin();
      loadStudents();
    } catch (e) { toast(e.message, 'err'); }
  }

  if ($('questCfgSave')) $('questCfgSave').addEventListener('click', saveQuestConfig);
  if ($('qiAdd')) $('qiAdd').addEventListener('click', addQuestItem);
  if ($('questItems')) {
    $('questItems').addEventListener('click', (e) => {
      const t = e.target.closest('[data-qi-edit],[data-qi-toggle],[data-qi-del]');
      if (!t) return;
      if (t.dataset.qiEdit) return editQuestItem(t.dataset.qiEdit);
      if (t.dataset.qiToggle) return toggleQuestItem(t.dataset.qiToggle);
      if (t.dataset.qiDel) return deleteQuestItem(t.dataset.qiDel);
    });
  }
  if ($('questPending')) {
    $('questPending').addEventListener('click', (e) => {
      const t = e.target.closest('[data-qj-ok],[data-qj-no]');
      if (!t) return;
      if (t.dataset.qjOk) return judgeQuest(t.dataset.qjOk, true);
      if (t.dataset.qjNo) return judgeQuest(t.dataset.qjNo, false);
    });
  }

  // ------------------------------------------------------------------
  // 心算对决设置
  // ------------------------------------------------------------------
  function mathWinRow(w) {
    const s = (w && w.start) || '07:30';
    const e = (w && w.end) || '07:55';
    return `<div class="math-win-row" style="display:flex;align-items:center;gap:8px">
      <input class="input" type="time" data-mw-start value="${esc(s)}" style="width:140px">
      <span class="muted">—</span>
      <input class="input" type="time" data-mw-end value="${esc(e)}" style="width:140px">
      <button class="btn btn-ghost btn-sm" type="button" data-mw-del style="color:var(--danger)">删除</button>
    </div>`;
  }

  async function loadMathAdmin() {
    try {
      const d = await api.get('/api/teacher/math');
      const c = d.config || {};
      $('mathEnabled').value = c.enabled === false ? '0' : '1';
      $('mathWinTarget').value = c.winTarget != null ? c.winTarget : 5;
      $('mathCost').value = c.cost != null ? c.cost : 2;
      $('mathReward').value = c.reward != null ? c.reward : 4;
      const wins = c.windows || [];
      $('mathWinList').innerHTML = wins.length ? wins.map(mathWinRow).join('') : mathWinRow({ start: '07:30', end: '07:55' });
      $('mathCfgTag').textContent = (c.enabled === false ? '已关闭 · ' : (d.open ? '进行中 · ' : '未开放 · ')) +
        '先答对 ' + c.winTarget + ' 题 · 每人 ' + c.cost + ' 分 · 胜者 +' + c.reward + ' 分 · ' + wins.length + ' 个时段';
      const rec = d.recent || [];
      $('mathRecentTag').textContent = rec.length ? ('最近 ' + rec.length + ' 场') : '暂无记录';
      $('mathRecent').innerHTML = rec.length
        ? rec.map((m) => {
          const wName = m.winnerName || (m.winner === 'p1' ? m.p1 : m.p2);
          return `<div style="display:flex;align-items:center;gap:8px;padding:6px 0;border-bottom:1px dashed #eef2f7">
            <span style="flex:1">🏆 <b>${esc(wName)}</b> 胜 ${esc(m.p1)} vs ${esc(m.p2)}</span>
            <span class="tiny muted">+${m.reward} 分 · ${esc(fmtTime(m.finishedAt))}</span></div>`;
        }).join('')
        : '还没有对局记录';
    } catch (e) { toast(e.message, 'err'); }
  }

  async function saveMathConfig() {
    const rows = [...document.querySelectorAll('#mathWinList .math-win-row')];
    const windows = rows.map((r) => ({
      start: r.querySelector('[data-mw-start]').value,
      end: r.querySelector('[data-mw-end]').value
    }));
    try {
      await api.post('/api/teacher/math/config', {
        enabled: $('mathEnabled').value === '1',
        winTarget: $('mathWinTarget').value,
        cost: $('mathCost').value,
        reward: $('mathReward').value,
        windows
      });
      toast('心算对决设置已保存', 'ok');
      loadMathAdmin();
    } catch (e) { toast(e.message, 'err'); }
  }

  if ($('mathCfgSave')) $('mathCfgSave').addEventListener('click', saveMathConfig);
  if ($('mathWinAdd')) $('mathWinAdd').addEventListener('click', () => {
    $('mathWinList').insertAdjacentHTML('beforeend', mathWinRow({ start: '07:30', end: '07:55' }));
  });
  if ($('mathWinList')) $('mathWinList').addEventListener('click', (e) => {
    const t = e.target.closest('[data-mw-del]');
    if (!t) return;
    if (document.querySelectorAll('#mathWinList .math-win-row').length <= 1) return toast('至少保留一个开放时段', 'err');
    t.closest('.math-win-row').remove();
  });

  // ------------------------------------------------------------------
  // 视图切换
  // ------------------------------------------------------------------
  function switchView(view) {
    state.view = view;
    document.querySelectorAll('.nav-item').forEach((b) => {
      b.classList.toggle('active', b.dataset.view === view);
    });
    document.querySelectorAll('.view').forEach((s) => {
      s.classList.toggle('hidden', s.id !== 'view-' + view);
    });
    if (view === 'overview') loadOverview();
    if (view === 'students') loadStudents();
    if (view === 'redemptions') loadRedemptions();
    if (view === 'logs') loadLogs();
    if (view === 'catalog') loadCatalog();
    if (view === 'guide') loadGuide();
    if (view === 'quiz') loadQuizAdmin();
    if (view === 'treasure') loadTreasureAdmin();
    if (view === 'quest') loadQuestAdmin();
    if (view === 'math') loadMathAdmin();
    if (view === 'accounts') loadAccounts();
  }
  document.querySelectorAll('.nav-item').forEach((b) => {
    // 动作型入口（如「积分清空」）不参与视图切换，否则 switchView(undefined) 会把所有视图隐藏
    if (b.dataset.action) return;
    b.addEventListener('click', () => switchView(b.dataset.view));
  });

  // ------------------------------------------------------------------
  // 弹窗
  // ------------------------------------------------------------------
  function openModal(opts) {
    const mask = $('modalMask');
    $('modalTitle').textContent = opts.title || '操作确认';
    $('modalBody').innerHTML = opts.body || '';
    const foot = $('modalFoot');
    foot.innerHTML = '';
    if (opts.cancelText !== null) {
      const b = document.createElement('button');
      b.className = 'btn btn-ghost';
      b.textContent = opts.cancelText || '取消';
      b.addEventListener('click', closeModal);
      foot.appendChild(b);
    }
    const c = document.createElement('button');
    c.className = 'btn ' + (opts.danger ? 'btn-danger' : 'btn-primary');
    c.textContent = opts.confirmText || '确定';
    c.addEventListener('click', async () => {
      c.disabled = true;
      try {
        await opts.onConfirm();
      } catch (e) {
        toast(e.message, 'err');
      } finally {
        c.disabled = false;
      }
    });
    foot.appendChild(c);
    mask.classList.add('open');
    if (opts.onOpen) setTimeout(opts.onOpen, 30);
  }
  function closeModal() { $('modalMask').classList.remove('open'); }
  $('modalMask').addEventListener('click', (e) => { if (e.target.id === 'modalMask') closeModal(); });

  // ------------------------------------------------------------------
  // 积分清空（需二次密码，密码由积分中心校验）
  // ------------------------------------------------------------------
  function openResetDialog() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const today = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    openModal({
      title: '🧹 积分清空',
      danger: true,
      confirmText: '确认清空',
      body: `
        <div style="font-size:13.5px;line-height:1.9">
          <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:10px;padding:10px 14px;color:#b91c1c;font-weight:700;margin-bottom:12px">
            此操作会让全部学生的积分归零，并从 <u>${today}</u> 起重新累计。
          </div>
          <div style="color:#475569">
            · 只重置「计分起点」，<b>不会删除任何原始记录</b>（作业、违纪、手工调整都还在，可回退）<br>
            · 清空前会自动备份积分配置到 <code>积分中心/备份/</code><br>
            · 清理后自动奖励也从今天重新起算，不会补算历史天数<br>
            · 兑换余额同步归零，学生需要重新攒分
          </div>
          <div style="margin-top:14px;font-weight:700">请输入清空密码：</div>
          <input id="resetPwd" type="password" autocomplete="off" placeholder="清空密码"
            style="width:100%;margin-top:6px;padding:10px 12px;border:1px solid #cbd5e1;border-radius:9px;font-size:14px">
          <div id="resetErr" style="color:#dc2626;font-size:12.5px;margin-top:6px;min-height:16px"></div>
        </div>`,
      onOpen: () => { const i = $('resetPwd'); if (i) i.focus(); },
      onConfirm: async () => {
        const el = $('resetPwd');
        const pwd = ((el && el.value) || '').trim();
        if (!pwd) { $('resetErr').textContent = '请输入清空密码'; throw new Error('请输入清空密码'); }
        const r = await api.post('/api/teacher/points-reset', { password: pwd, confirm: 'CLEAR' });
        closeModal();
        toast(`已清空 ${(r.before && r.before.students) || 0} 名学生的积分，自 ${r.countFrom} 起重新累计`, 'ok');
        state.overview = null;
        state.students = [];
        try { await loadOverview(); } catch (e) { /* 忽略 */ }
        if (state.view !== 'overview') switchView('overview');
      }
    });
  }
  const btnReset = $('navPointsReset');
  if (btnReset) btnReset.addEventListener('click', openResetDialog);

  // ------------------------------------------------------------------
  // 总览
  // ------------------------------------------------------------------
  async function loadOverview() {
    try {
      const o = await api.get('/api/teacher/overview');
      state.overview = o;
      state.students = o.students;
      renderOverview(o);
    } catch (e) {
      if (e.status === 401) return logout();
      toast(e.message, 'err');
    }
  }

  function renderOverview(o) {
    const clsLabel = [o.meta.school, o.meta.className].filter(Boolean).join(' ');
    $('overviewSub').textContent = (clsLabel ? clsLabel + ' · ' : '') +
      '每人每天最多加 ' + o.config.dailyBonusCap + ' 分（个人上限，总分可继续累计）';
    $('statGrid').innerHTML = `
      <div class="stat accent">
        <div class="k">班级总积分</div>
        <div class="v">${o.stats.classTotal}<small>分</small></div>
        <div class="d">${o.stats.studentCount} 名学生 · 平均 ${o.stats.average} 分</div>
      </div>
      <div class="stat">
        <div class="k">今日兑换</div>
        <div class="v">${o.stats.todayRedeems}<small>次</small></div>
        <div class="d">今天学生发起的兑换</div>
      </div>
      <div class="stat">
        <div class="k">今日加减分</div>
        <div class="v">${o.stats.todayAdjusts}<small>次</small></div>
        <div class="d">课堂与日常记录</div>
      </div>
      <div class="stat">
        <div class="k">低于 100 分</div>
        <div class="v">${o.stats.frozenCount}<small>人</small></div>
        <div class="d">兑换功能已锁定</div>
      </div>`;

    $('rankList').innerHTML = o.ranking.length ? o.ranking.map((s, i) => `
      <li data-act="open" data-id="${s.id}" style="cursor:pointer">
        <div class="rank-badge ${i === 0 ? 'top1' : i === 1 ? 'top2' : i === 2 ? 'top3' : ''}">${i + 1}</div>
        <div class="nm">${esc(s.name)}${s.combo ? ` <span class="pill" style="font-size:10.5px;padding:2px 7px;vertical-align:middle">${esc(s.combo)}</span>` : ''}
          <div class="tiny muted" style="font-weight:400;margin-top:2px">
            基础 ${s.base} · 奖励 ${s.bonus} · 兑换 ${s.redeemCount} 次
          </div>
        </div>
        <div class="sc">${s.total}</div>
      </li>`).join('') : '<li class="empty">暂无学生</li>';

    $('todayCount').textContent = o.todayLogs.length + ' 条';
    $('todayLogs').innerHTML = o.todayLogs.length ? o.todayLogs.slice(0, 20).map((l) => {
      const isPlus = l.points > 0;
      const isSys = l.type === 'system';
      const cls = isSys ? 'system' : l.type === 'redeem' ? 'gift' : isPlus ? 'plus' : 'minus';
      const ico = isSys ? '⚙' : l.type === 'redeem' ? '🎁' : l.type === 'refund' ? '↩' : isPlus ? '+' : '−';
      return `<li>
        <div class="tl-icon ${cls}">${ico}</div>
        <div class="tl-body">
          <div class="r">${esc(l.studentName)} · ${esc(l.reason)}</div>
          <div class="m"><span>${esc(l.operator || '')}</span><span>·</span><span>${fmtTime(l.createdAt)}</span></div>
        </div>
        <div class="tl-val ${cls}">${isSys ? '—' : (isPlus ? '+' : '') + l.points}</div>
        ${delBtn(l, l.studentName)}
      </li>`;
    }).join('') : '<li class="empty"><span class="ico">🌤</span>今天还没有记录</li>';

    $('recentRedeemBody').innerHTML = o.recentRedemptions.length ? o.recentRedemptions.map((r) => `
      <tr>
        <td class="muted tiny">${fmtTime(r.createdAt)}</td>
        <td class="name">${esc(r.studentName)}</td>
        <td>${esc(r.rewardName)}</td>
        <td class="num-cell neg">−${r.cost}</td>
        <td>${r.status === 'done' ? '<span class="pill pill-ok">已兑换</span>' : '<span class="pill">已撤销</span>'}</td>
      </tr>`).join('') : '<tr><td colspan="5" class="empty">暂无兑换记录</td></tr>';
  }

  // ------------------------------------------------------------------
  // 学生列表
  // ------------------------------------------------------------------
  async function loadStudents() {
    try {
      // showHidden 打开时连已删除学生一起拉，便于恢复
      const o = await api.get('/api/teacher/overview' + (state.showHidden ? '?all=1' : ''));
      state.overview = o;
      state.students = o.students;
      renderStudents();
      if (state.view === 'overview') renderOverview(o);
    } catch (e) {
      if (e.status === 401) return logout();
      toast(e.message, 'err');
    }
  }

  function renderStudents() {
    let list = state.students.slice();
    const q = state.search.trim().toLowerCase();
    if (q) list = list.filter((s) => s.name.toLowerCase().includes(q) || s.sid.includes(q));

    if (state.sort === 'total') list.sort((a, b) => b.total - a.total);
    else if (state.sort === 'total-asc') list.sort((a, b) => a.total - b.total);
    else if (state.sort === 'sid') list.sort((a, b) => String(a.sid).localeCompare(String(b.sid)));
    else if (state.sort === 'redeem') list.sort((a, b) => b.redeemCount - a.redeemCount);

    $('studentCount').textContent = list.length + ' / ' + state.students.length + ' 人';

    $('studentBody').innerHTML = list.length ? list.map((s) => {
      const cls = s.total <= 0 ? 'low' : s.total < 60 ? 'mid' : '';
      return `<tr${s.hidden ? ' style="opacity:.55"' : ''}>
        <td>
          <div class="name">${esc(s.name)}${s.hidden ? ' <span class="pill" style="font-size:11px">已删除</span>' : ''}</div>
          <div class="sid">${esc(s.sid)}${s.className ? ' · ' + esc(s.className) : ''}${s.combo ? ' · ' + esc(s.combo) : ''}</div>
        </td>
        <td><span class="score-chip ${cls}">${s.total}</span></td>
        <td class="hide-sm num-cell muted">${s.base}</td>
        <td class="hide-sm num-cell" style="color:#4f46e5">${s.bonus}</td>
        <td class="hide-sm num-cell">${s.redeemCount} 次</td>
        <td class="hide-sm num-cell pos">+${s.weekEarned}</td>
        <td>
          <div class="row-actions">
            <button class="btn btn-ghost btn-sm" data-act="open" data-id="${s.id}">详情</button>
            <button class="btn btn-ghost btn-sm" data-act="edit" data-id="${s.id}">编辑</button>
            <button class="btn btn-soft btn-sm" data-act="add" data-id="${s.id}">＋分</button>
            <button class="btn btn-danger btn-sm" data-act="deduct" data-id="${s.id}">−分</button>
            ${s.hidden
              ? `<button class="btn btn-ghost btn-sm" data-act="restore" data-id="${s.id}">恢复</button>`
              : `<button class="btn btn-ghost btn-sm" data-act="hide" data-id="${s.id}">删除</button>`}
          </div>
        </td>
      </tr>`;
    }).join('') : '<tr><td colspan="7" class="empty">没有匹配的学生</td></tr>';
  }

  $('searchInput').addEventListener('input', (e) => {
    state.search = e.target.value;
    renderStudents();
  });
  $('sortSelect').addEventListener('change', (e) => {
    state.sort = e.target.value;
    renderStudents();
  });

  const shToggle = $('showHidden');
  if (shToggle) {
    shToggle.addEventListener('change', () => {
      state.showHidden = !!shToggle.checked;
      loadStudents();
    });
  }

  /** 删除 / 恢复学生：隐藏展示 + 积分不再计入，不删原始教学记录 */
  async function toggleHidden(id, hide) {
    const s = (state.students || []).find((x) => x.id === id);
    const name = s ? s.name : '该学生';
    const tip = hide
      ? `删除「${name}」？\n\n删除后：积分不再计入、积分墙与商城隐藏；原始教学记录不会删除，可随时恢复。`
      : `恢复「${name}」？恢复后积分与榜单立即回来。`;
    if (!window.confirm(tip)) return;
    try {
      const r = await api.post('/api/teacher/student/' + id + '/hide', { hidden: hide });
      toast(r.message || (hide ? '已删除' : '已恢复'), r.synced === false ? 'err' : 'ok');
      await loadStudents();
    } catch (e) { toast(e.message, 'err'); }
  }

  /** 编辑学生班级信息：班级 / 组合 / 外语 / 选科（姓名、学号不可改，它们是跨系统唯一键） */
  function openStudentInfo(id) {
    const s = (state.students || []).find((x) => x.id === id);
    if (!s) return;
    openModal({
      title: '✏️ 编辑班级信息 · ' + s.name,
      confirmText: '保存',
      body: `
        <div style="display:grid;gap:12px;font-size:13.5px">
          <div class="field"><label for="editClass">班级</label>
            <input class="input" id="editClass" maxlength="40" placeholder="例如 易而知 / 高三(2)班" value="${esc(s.className || '')}"></div>
          <div class="field"><label for="editCombo">选科组合</label>
            <input class="input" id="editCombo" maxlength="24" placeholder="例如 物化生 / 历政地" value="${esc(s.combo || '')}"></div>
          <div class="field"><label for="editLang">外语语种</label>
            <input class="input" id="editLang" maxlength="16" placeholder="例如 英语 / 日语" value="${esc(s.lang || '')}"></div>
          <div class="field"><label for="editSubjects">选考科目（用顿号或逗号分隔）</label>
            <input class="input" id="editSubjects" placeholder="例如 语文、数学、英语、物理" value="${esc((s.subjects || []).join('、'))}"></div>
          <div class="tiny muted" style="line-height:1.7">
            姓名与学号是跨系统唯一标识（学科作业、违纪、积分都按姓名对应），此处不可修改。<br>
            班级信息只影响兑换后台与此处的展示，不改变积分。
          </div>
        </div>`,
      onConfirm: async () => {
        const className = ($('editClass').value || '').trim();
        if (!className) throw new Error('班级不能为空');
        const subjects = ($('editSubjects').value || '').split(/[、,，;；\s]+/).map((x) => x.trim()).filter(Boolean);
        const r = await api.post('/api/teacher/student/' + id + '/info', {
          className,
          combo: $('editCombo').value,
          lang: $('editLang').value,
          subjects
        });
        toast(r.message || '已保存', 'ok');
        closeModal();
        await loadStudents();
      },
      onOpen: () => {
        const el = $('editClass');
        if (el) { el.focus(); el.select(); }
      }
    });
  }

  function bindStudentClicks(tbodyId) {
    $(tbodyId).addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;
      if (act === 'hide' || act === 'restore') return toggleHidden(btn.dataset.id, act === 'hide');
      if (act === 'edit') return openStudentInfo(btn.dataset.id);
      openDetail(btn.dataset.id, act === 'deduct' ? 'deduct' : act === 'add' ? 'add' : null);
    });
  }

  // ------------------------------------------------------------------
  // 学生详情抽屉
  // ------------------------------------------------------------------
  async function openDetail(id, mode) {
    try {
      const d = await api.get('/api/teacher/student/' + id);
      state.detail = d;
      state.mode = mode || 'add';
      state.preset = null;
      renderDetail();
      $('drawerMask').classList.add('open');
      $('drawer').classList.add('open');
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  function renderDetail() {
    const d = state.detail;
    if (!d) return;
    const s = d.student;
    $('dName').textContent = s.name + (s.frozen ? '（低于 100 分，兑换锁定）' : '');
    $('dMeta').textContent = [
      s.className,
      '学号 ' + s.sid,
      s.combo && s.combo !== '待补全' ? s.combo : '',
      s.lang
    ].filter(Boolean).join(' · ');

    $('dStats').innerHTML = `
      <div class="mini-stat"><div class="k">当前积分</div><div class="v">${s.total}</div></div>
      <div class="mini-stat"><div class="k">基础分</div><div class="v">${s.base}</div></div>
      <div class="mini-stat"><div class="k">奖励积分</div><div class="v" style="color:#4f46e5">${s.bonus}</div></div>
      <div class="mini-stat"><div class="k">连续无违纪</div><div class="v">${s.streak || 0}<small>天</small></div></div>`;

    const left = Math.max(0, d.dailyCap - d.todayAdded);
    $('dCapHint').innerHTML =
      `该生今天已加 ${d.todayAdded} 分，个人上限 ${d.dailyCap} 分，今天还能加 ${left} 分。` +
      `这个上限只管「今天还能加多少」，不影响他的总分继续累计（当前总分 ${s.total}）。答疑沟通类不计入上限。<br>` +
      `兑换后余额需保留 ${d.exchangeMin > 0 ? d.exchangeMin : 0} 分（当前 0 = 可以全部用完）。`;
    renderChips();

    const rs = d.summaryByReward || [];
    $('dRewardSummary').innerHTML = rs.length
      ? rs.map((r) => `<div style="display:flex;justify-content:space-between;gap:10px;border-bottom:1px dashed #f0f2f7;padding:7px 0">
          <span>${esc(r.name)}</span>
          <span><b>${r.count}</b> 次 · ${r.cost} 分</span>
        </div>`).join('') + `<div class="tiny muted" style="margin-top:8px">累计兑换 ${rs.reduce((a, r) => a + r.count, 0)} 次</div>`
      : '<div class="tiny muted">该学生暂无兑换记录</div>';

    $('dLogs').innerHTML = d.logs.length ? d.logs.slice(0, 30).map((l) => {
      const isPlus = l.points > 0;
      const isSys = l.type === 'system';
      const cls = isSys ? 'system' : l.type === 'redeem' ? 'gift' : isPlus ? 'plus' : 'minus';
      const ico = isSys ? '⚙' : l.type === 'redeem' ? '🎁' : l.type === 'refund' ? '↩' : isPlus ? '+' : '−';
      return `<li>
        <div class="tl-icon ${cls}">${ico}</div>
        <div class="tl-body">
          <div class="r">${esc(l.reason)}</div>
          <div class="m"><span>${esc(l.category || '')}</span><span>·</span><span>${esc(l.operator || '')}</span><span>·</span><span>${fmtTime(l.createdAt)}</span></div>
        </div>
        <div class="tl-val ${cls}">${isSys ? '—' : (isPlus ? '+' : '') + l.points}</div>
        ${delBtn(l, s.name)}
      </li>`;
    }).join('') : '<li class="empty">暂无积分记录</li>';
  }

  function renderChips() {
    const d = state.detail;
    if (!d) return;
    const list = (state.mode === 'add' ? d.presets.add : d.presets.deduct) || [];
    $('dChips').innerHTML = list.map((p) => `
      <button class="chip ${state.mode === 'deduct' ? 'neg' : ''} ${state.preset && state.preset.id === p.id ? 'active' : ''}"
        data-preset="${p.id}" ${p.auto ? 'disabled title="此项由系统自动结算或学科作业评价计分，无需手动登记"' : ''}
        style="${p.auto ? 'opacity:.55;cursor:not-allowed' : ''}">
        ${esc(p.name.replace(/（.*?）/g, ''))}<span class="pt">${p.points > 0 ? '+' : ''}${p.points}</span>
      </button>`).join('');
  }

  $('dChips').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-preset]');
    if (!btn || !state.detail) return;
    const list = state.mode === 'add' ? state.detail.presets.add : state.detail.presets.deduct;
    const p = list.find((x) => x.id === btn.dataset.preset);
    if (!p) return;
    state.preset = p;
    $('dReason').value = p.name;
    $('dPoints').value = Math.abs(p.points);
    renderChips();
  });

  $('dPoints').addEventListener('input', () => { /* 允许手动覆盖 */ });

  document.querySelectorAll('.adjust-card .tabs button').forEach((b) => {
    b.addEventListener('click', () => {
      state.mode = b.dataset.mode;
      state.preset = null;
      document.querySelectorAll('.adjust-card .tabs button').forEach((x) => x.classList.toggle('active', x === b));
      $('dReason').value = '';
      $('dPoints').value = state.mode === 'add' ? 10 : 10;
      renderChips();
    });
  });

  $('dSubmit').addEventListener('click', async () => {
    if (!state.detail) return;
    const reason = $('dReason').value.trim();
    const raw = Math.abs(Number($('dPoints').value));
    if (!reason) return toast('请填写或选择加减分事由', 'err');
    if (!raw || raw <= 0) return toast('请输入有效的分值', 'err');

    const btn = $('dSubmit');
    btn.disabled = true;
    btn.textContent = '提交中…';
    try {
      const res = await api.post('/api/teacher/adjust', {
        studentId: state.detail.student.id,
        points: state.mode === 'add' ? raw : -raw,
        reason,
        presetId: state.preset ? state.preset.id : null,
        category: state.preset ? state.preset.cat : (state.mode === 'add' ? '手动加分' : '手动扣分'),
        override: $('dOverride').checked
      });
      toast(res.message + '，当前 ' + res.student.total + ' 分', 'ok');
      const fresh = await api.get('/api/teacher/student/' + state.detail.student.id);
      state.detail = fresh;
      renderDetail();
      if (state.view === 'students' || state.view === 'overview') loadStudents();
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = '确认提交';
    }
  });

  function closeDrawer() {
    $('drawerMask').classList.remove('open');
    $('drawer').classList.remove('open');
  }
  $('drawerClose').addEventListener('click', closeDrawer);
  $('drawerMask').addEventListener('click', closeDrawer);

  // ------------------------------------------------------------------
  // 兑换记录
  // ------------------------------------------------------------------
  async function loadRedemptions() {
    try {
      const d = await api.get('/api/teacher/redemptions?range=' + state.range);
      state.redeemData = d;
      renderRedemptions(d);
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  function renderRedemptions(d) {
    $('redeemStats').innerHTML = `
      <div class="stat accent">
        <div class="k">兑换总次数</div>
        <div class="v">${d.totalCount}<small>次</small></div>
        <div class="d">${state.range === 'all' ? '全部时间' : state.range === 'today' ? '今天' : state.range === 'week' ? '本周' : '本月'}</div>
      </div>
      <div class="stat">
        <div class="k">消耗积分合计</div>
        <div class="v">${d.totalCost}<small>分</small></div>
        <div class="d">兑换成功后立即扣除</div>
      </div>
      <div class="stat">
        <div class="k">参与学生</div>
        <div class="v">${d.summaryByStudent.length}<small>人</small></div>
        <div class="d">有兑换记录的学生数</div>
      </div>`;

    const maxCount = Math.max(1, ...d.summaryByReward.map((r) => r.count));
    $('byRewardBox').innerHTML = d.summaryByReward.length ? d.summaryByReward.map((r) => `
      <div class="bar-row">
        <div class="lb" title="${esc(r.name)}">${esc(r.name)}</div>
        <div class="bar-track"><div class="bar-fill" style="width:${Math.round(r.count / maxCount * 100)}%"></div></div>
        <div class="vl">${r.count} 次</div>
      </div>`).join('') + `<p class="tiny muted" style="margin-top:10px">合计消耗 ${d.totalCost} 分</p>`
      : '<div class="empty">该时间段暂无兑换</div>';

    $('byStudentBody').innerHTML = d.summaryByStudent.length ? d.summaryByStudent.map((s) => `
      <tr>
        <td class="name">${esc(s.name)}</td>
        <td class="num-cell">${s.count}</td>
        <td class="num-cell neg">${s.cost}</td>
      </tr>`).join('') : '<tr><td colspan="3" class="empty">暂无数据</td></tr>';

    const pendCount = d.list.filter((r) => r.status === 'pending').length;
    $('redeemTotalHint').textContent = `共 ${d.list.length} 条记录，其中有效 ${d.totalCount} 条` + (pendCount ? ` · 待批准 ${pendCount} 条` : '');
    $('redeemBody').innerHTML = d.list.length ? d.list.map((r) => {
      const statusPill = r.status === 'done'
        ? '<span class="pill pill-ok">已批准</span>'
        : r.status === 'pending'
          ? '<span class="pill pill-warn">待批准</span>'
          : r.status === 'rejected'
            ? '<span class="pill">已拒绝</span>'
            : '<span class="pill">已撤销</span>';
      const approver = ((r.status === 'done' && r.approved) || r.status === 'rejected') && r.approver
        ? `<div class="sid">批准人：${esc(r.approver)}</div>`
        : (r.approved ? `<div class="sid">批准人：${esc(r.approver)}</div>` : '');
      return `
      <tr>
        <td class="muted tiny">${fmtTime(r.createdAt)}</td>
        <td><div class="name">${esc(r.studentName)}</div><div class="sid">${esc(r.sid)}</div></td>
        <td>${esc(r.rewardName)}</td>
        <td class="num-cell neg">−${r.cost}</td>
        <td>${statusPill}${approver}</td>
        <td>
          <div class="row-actions">
            ${r.status === 'pending' ? `<button class="btn btn-soft btn-sm" data-approve="${r.id}">批准</button><button class="btn btn-ghost btn-sm" data-reject="${r.id}">拒绝</button>` : ''}
            ${r.status === 'done' ? `<button class="btn btn-ghost btn-sm" data-cancel="${r.id}" data-name="${esc(r.studentName)}" data-reward="${esc(r.rewardName)}" data-cost="${r.cost}">撤销</button>` : (r.status === 'pending' ? '' : '<span class="tiny muted">—</span>')}
          </div>
        </td>
      </tr>`;}).join('') : '<tr><td colspan="6" class="empty">该时间段暂无兑换记录</td></tr>';
  }

  $('rangeSelect').addEventListener('change', (e) => {
    state.range = e.target.value;
    loadRedemptions();
  });

  $('redeemBody').addEventListener('click', (e) => {
    const ap = e.target.closest('[data-approve]');
    if (ap) {
      openModal({
        title: '批准兑换',
        body: `确定批准这条兑换申请？批准后积分保持已扣状态，兑换正式生效。`,
        confirmText: '批准',
        onConfirm: async () => {
          const res = await api.post('/api/teacher/redemption/' + ap.dataset.approve + '/approve');
          toast(res.message, 'ok');
          closeModal();
          loadRedemptions();
        }
      });
      return;
    }
    const rj = e.target.closest('[data-reject]');
    if (rj) {
      openModal({
        title: '拒绝兑换',
        body: `拒绝后将<b>退回该学生已扣的积分</b>，请确认。`,
        confirmText: '拒绝并退回',
        danger: true,
        onConfirm: async () => {
          const res = await api.post('/api/teacher/redemption/' + rj.dataset.reject + '/reject');
          toast(res.message, 'ok');
          closeModal();
          loadRedemptions();
        }
      });
      return;
    }
    const btn = e.target.closest('[data-cancel]');
    if (!btn) return;
    openModal({
      title: '撤销兑换并退还积分',
      body: `确认撤销 <b>${btn.dataset.name}</b> 的兑换「<b>${btn.dataset.reward}</b>」？<br>
            撤销后将向该学生退还 <b>${btn.dataset.cost}</b> 分，并记录一条退回流水。`,
      confirmText: '确认撤销',
      danger: true,
      onConfirm: async () => {
        const res = await api.post('/api/teacher/redemption/' + btn.dataset.cancel + '/cancel');
        toast(res.message, 'ok');
        closeModal();
        loadRedemptions();
      }
    });
  });

  // ------------------------------------------------------------------
  // 加减分记录（可删除）
  // ------------------------------------------------------------------
  const LOG_TYPE_TEXT = { add: '加分', deduct: '扣分', redeem: '兑换', refund: '退回', system: '系统' };

  async function loadLogs() {
    try {
      const qs = new URLSearchParams({
        range: state.logRange, type: state.logType, q: state.logSearch.trim()
      });
      const d = await api.get('/api/teacher/logs?' + qs.toString());
      state.logData = d;
      renderLogs(d);
    } catch (e) {
      if (e.status === 401) return logout();
      toast(e.message, 'err');
    }
  }

  function renderLogs(d) {
    $('logStats').innerHTML = `
      <div class="stat accent">
        <div class="k">加分记录</div>
        <div class="v">${d.stats.addCount}<small>条</small></div>
        <div class="d">${d.stats.addPoints ? '合计 +' + d.stats.addPoints + ' 分' : '暂无加分'}</div>
      </div>
      <div class="stat">
        <div class="k">扣分记录</div>
        <div class="v">${d.stats.deductCount}<small>条</small></div>
        <div class="d">${d.stats.deductPoints ? '合计 −' + d.stats.deductPoints + ' 分' : '暂无扣分'}</div>
      </div>
      <div class="stat">
        <div class="k">筛选结果</div>
        <div class="v">${d.total}<small>条</small></div>
        <div class="d">最多显示最近 400 条</div>
      </div>`;

    $('logCount').textContent = `共 ${d.total} 条`;

    $('logBody').innerHTML = d.list.length ? d.list.map((l) => {
      const isPlus = l.points > 0;
      const cls = l.type === 'system' ? 'muted' : isPlus ? 'pos' : 'neg';
      const val = l.type === 'system' ? '—' : (isPlus ? '+' : '') + l.points;
      return `<tr>
        <td class="muted tiny">${fmtTime(l.createdAt)}</td>
        <td>
          <div class="name">${esc(l.studentName)}</div>
          <div class="sid">${esc(l.sid)}</div>
        </td>
        <td><span class="pill ${l.type === 'add' ? 'pill-ok' : ''}">${LOG_TYPE_TEXT[l.type] || l.type}</span></td>
        <td class="num-cell ${cls}">${val}</td>
        <td class="hide-sm">${esc(l.reason)}<div class="sid">${esc(l.category || '')}</div></td>
        <td class="hide-sm muted">${esc(l.operator || '—')}</td>
        <td>
          <div class="row-actions">
            ${l.deletable
              ? `<button class="btn btn-danger btn-sm" data-del-log="${l.id}"
                   data-del-name="${esc(l.studentName)}" data-del-reason="${esc(l.reason || '')}"
                   data-del-points="${l.points}" data-del-when="${esc(fmtTime(l.createdAt))}">删除</button>`
              : '<span class="tiny muted">—</span>'}
          </div>
        </td>
      </tr>`;
    }).join('') : '<tr><td colspan="7" class="empty">没有匹配的记录</td></tr>';
  }

  $('logRange').addEventListener('change', (e) => { state.logRange = e.target.value; loadLogs(); });
  $('logType').addEventListener('change', (e) => { state.logType = e.target.value; loadLogs(); });
  $('logSearch').addEventListener('input', (e) => {
    state.logSearch = e.target.value;
    clearTimeout(state._logTimer);
    state._logTimer = setTimeout(loadLogs, 260);
  });

  /** 删除一条加减分记录（确认后回退积分） */
  function deleteLog(id, info) {
    openModal({
      title: '删除积分记录',
      danger: true,
      body: `<div style="line-height:1.9">
        学生：<b>${esc(info.name)}</b><br>
        记录：<b>${esc(info.reason)}</b>
        （<span class="${info.points > 0 ? 'pos' : 'neg'}">${info.points > 0 ? '+' : ''}${info.points} 分</span>${info.when ? ' · ' + esc(info.when) : ''}）<br>
        <br>
        删除后系统会自动${info.points > 0 ? '扣回' : '补回'}该记录产生的 <b>${Math.abs(info.points)}</b> 分，
        并留下一条「记录删除」的系统记录，便于追溯。
      </div>`,
      confirmText: '确认删除',
      onConfirm: async () => {
        const res = await api.del('/api/teacher/log/' + id);
        toast(res.message, 'ok');
        closeModal();
        refreshAfterLogChange();
      }
    });
  }

  function refreshAfterLogChange() {
    if (state.view === 'logs') loadLogs();
    else if (state.view === 'overview') loadOverview();
    else if (state.view === 'students') loadStudents();
    else if (state.view === 'accounts') loadAccounts();
    if (state.detail && $('drawer').classList.contains('open')) {
      api.get('/api/teacher/student/' + state.detail.student.id)
        .then((d) => { state.detail = d; renderDetail(); })
        .catch(() => {});
    }
  }

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-del-log]');
    if (!btn) return;
    e.preventDefault();
    deleteLog(btn.dataset.delLog, {
      name: btn.dataset.delName || '',
      reason: btn.dataset.delReason || '',
      points: Number(btn.dataset.delPoints) || 0,
      when: btn.dataset.delWhen || ''
    });
  });

  // ------------------------------------------------------------------
  // 奖励目录
  // ------------------------------------------------------------------
  async function loadCatalog() {
    try {
      state.catalog = await api.get('/api/teacher/catalog');
      renderCatalog();
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  // ------------------------------------------------------------------
  // 积分说明（加分项 / 扣分说明）
  // ------------------------------------------------------------------
  async function loadGuide() {
    try {
      const d = await api.get('/api/teacher/guide');
      if ($('guideTitleAdd')) $('guideTitleAdd').value = (d.add && d.add.title) || '加分项说明';
      if ($('guideTextAdd')) $('guideTextAdd').value = (d.add && d.add.text) || '';
      if ($('guideTitleDeduct')) $('guideTitleDeduct').value = (d.deduct && d.deduct.title) || '扣分说明';
      if ($('guideTextDeduct')) $('guideTextDeduct').value = (d.deduct && d.deduct.text) || '';
      loadBulletin();
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  async function saveGuide() {
    const btn = $('guideSave');
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    try {
      await api.post('/api/teacher/guide', {
        add: { title: $('guideTitleAdd').value.trim(), text: $('guideTextAdd').value },
        deduct: { title: $('guideTitleDeduct').value.trim(), text: $('guideTextDeduct').value }
      });
      toast('说明已更新，积分墙刷新即见', 'ok');
      loadGuide();
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '保存说明'; }
    }
  }

  // ------------------------------------------------------------------
  // 公告栏（积分墙右侧「兑换动态」下方）
  // ------------------------------------------------------------------
  async function loadBulletin() {
    try {
      const b = await api.get('/api/board');
      if ($('bulletinText')) $('bulletinText').value = (b.meta && b.meta.bulletin) || '';
    } catch (e) { /* 公告读不到不影响其它内容 */ }
  }

  async function saveBulletin() {
    const btn = $('bulletinSave');
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    try {
      await api.post('/api/teacher/bulletin', { text: $('bulletinText').value });
      toast('公告已保存，积分墙刷新即见', 'ok');
    } catch (e) { toast(e.message, 'err'); }
    finally { if (btn) { btn.disabled = false; btn.textContent = '保存公告'; } }
  }
  if ($('bulletinSave')) $('bulletinSave').addEventListener('click', saveBulletin);

  // ------------------------------------------------------------------
  // 每日竞猜（后台出题 / 结算）
  // ------------------------------------------------------------------
  let quizImage = '';

  const localDate = () => {
    const d = new Date(), p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  };
  function quizDate() {
    const v = ($('quizDate') && $('quizDate').value) || '';
    return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : localDate();
  }

  let quizQid = 'q1';
  let quizMeta = null;   // 当前题的已加载状态（判断改答案是否走重新结算）

  async function loadQuizAdmin() {
    try {
      const d = await api.get('/api/teacher/quiz?date=' + encodeURIComponent(quizDate()) + '&qid=' + quizQid);
      const qs = d.questions || [];
      const q = qs.find((x) => x.key === quizQid) || null;
      quizImage = (q && q.image) || '';
      quizMeta = { hasQ: !!q, settled: !!(q && q.settled), answer: (q && q.answer) || 'A', participants: (q && q.participants) || 0, image: (q && q.image) || '' };
      $('quizDateTag').textContent = d.date;
      $('quizAnswer').value = (q && q.answer) || 'A';
      const cfg = d.config || {};
      $('quizCost').value = cfg.cost != null ? cfg.cost : 3;
      $('quizPool').value = cfg.poolStart != null ? cfg.poolStart : 6;
      $('quizMaxShare').value = cfg.maxShare != null ? cfg.maxShare : 6;
      $('quizHour').value = cfg.settleHour != null ? cfg.settleHour : 18;
      $('quizPreview').innerHTML = (q && q.image)
        ? `<img src="${q.image}" style="max-width:100%;border-radius:10px;border:1px solid #e5e7eb">`
        : '<span class="tiny muted">该题还没有图片</span>';

      // 选中题号高亮
      document.querySelectorAll('#quizQidSeg .seg-item').forEach((b) => {
        b.classList.toggle('active', b.dataset.qid === quizQid);
      });

      const bets = (q && q.bets) || [];
      const sumTxt = qs.length
        ? qs.map((x) => `${x.label} 奖池 <b>${x.pool}</b> 分 · ${x.participants} 人${x.settled ? '（已结算）' : ''}`).join('<br>')
        : '今日未出题';
      $('quizBetCount').innerHTML = sumTxt;
      $('quizBets').innerHTML = bets.length
        ? bets.map((b, i) => `<div style="padding:5px 0;border-bottom:1px dashed #eef2f7">
            ${i + 1}. <b>${esc(b.student)}</b> 选 ${esc(b.choice)}${b.paid ? ' · 分得 ' + b.paid + ' 分' : ''}</div>`).join('')
        : '该题还没有学生参与';
      $('quizPoolNow').innerHTML = q
        ? `当前${q.label}奖池：<b>${q.pool}</b> 分${q.carryIn ? `（含滚入 ${q.carryIn}）` : ''}${q.poolAdj ? ` · 已调整 ${q.poolAdj > 0 ? '+' : ''}${q.poolAdj}` : ''}${q.settled ? ' · 已结算' : ''}`
        : `今日未出${qidLabel(quizQid)} · 待滚入 ${(d.carry && d.carry[quizQid]) || 0} 分`;

      $('quizChangeAns').disabled = !q;
      $('quizSettle').disabled = !q || q.settled;
      $('quizDelete').disabled = !q || q.settled;
      $('quizPoolAdd').disabled = !q || q.settled;
      $('quizPoolSub').disabled = !q || q.settled;
    } catch (e) { toast(e.message, 'err'); }
  }

  function qidLabel(qid) { return qid === 'q2' ? '第二题' : '第一题'; }

  document.querySelectorAll('#quizQidSeg .seg-item').forEach((b) => {
    b.addEventListener('click', () => {
      quizQid = b.dataset.qid || 'q1';
      loadQuizAdmin();
    });
  });

  async function adjustQuizPool(sign) {
    const raw = Number(($('quizPoolDelta') && $('quizPoolDelta').value) || 0);
    if (!Number.isFinite(raw) || raw === 0) return toast('请填写调整分值', 'err');
    const delta = Math.abs(raw) * sign;
    try {
      const r = await api.post('/api/teacher/quiz/pool', { date: quizDate(), qid: quizQid, delta });
      toast(`${qidLabel(quizQid)}奖池：${r.before} → ${r.after} 分`, 'ok');
      loadQuizAdmin();
    } catch (e) { toast(e.message, 'err'); }
  }

  if ($('quizPoolAdd')) $('quizPoolAdd').addEventListener('click', () => adjustQuizPool(1));
  if ($('quizPoolSub')) $('quizPoolSub').addEventListener('click', () => adjustQuizPool(-1));

  /** 压缩到宽 ≤1280 的 JPEG dataURL，避免上传过大 */
  function compressImage(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onerror = () => reject(new Error('读取图片失败'));
      fr.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('图片解析失败'));
        img.onload = () => {
          const scale = Math.min(1, 1280 / (img.width || 1280));
          const w = Math.round(img.width * scale), h = Math.round(img.height * scale);
          const cv = document.createElement('canvas');
          cv.width = w; cv.height = h;
          cv.getContext('2d').drawImage(img, 0, 0, w, h);
          resolve(cv.toDataURL('image/jpeg', 0.82));
        };
        img.src = fr.result;
      };
      fr.readAsDataURL(file);
    });
  }

  if ($('quizFile')) {
    $('quizFile').addEventListener('change', async (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      try {
        quizImage = await compressImage(f);
        $('quizPreview').innerHTML = `<img src="${quizImage}" style="max-width:100%;border-radius:10px;border:1px solid #e5e7eb">`;
        toast('图片已准备好，点「保存题目」上传', 'ok');
      } catch (err) { toast(err.message, 'err'); }
    });
  }

  async function saveQuizAdmin() {
    if (!quizImage) return toast('请先选择题目图片', 'err');
    const curAns = ($('quizAnswer') && $('quizAnswer').value) || 'A';
    const imgChanged = quizImage !== ((quizMeta && quizMeta.image) || '');
    if (quizMeta && quizMeta.hasQ && curAns !== quizMeta.answer && !imgChanged && (quizMeta.settled || quizMeta.participants > 0)) {
      if (!window.confirm('确认把' + qidLabel(quizQid) + '的答案由 ' + quizMeta.answer + ' 改为 ' + curAns + '？\n' + (quizMeta.settled ? '该题已结算：会先撤回旧加分，再按新答案重新结算。' : '该题已有同学作答：新答案将用于之后的结算。'))) return;
      try {
        const r = await api.post('/api/teacher/quiz/answer', { date: quizDate(), qid: quizQid, answer: curAns });
        toast(r.message || ('答案已改为 ' + curAns), 'ok');
        loadQuizAdmin();
        loadStudents();
      } catch (e) { toast(e.message, 'err'); }
      return;
    }
    const btn = $('quizSave');
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    try {
      await api.post('/api/teacher/quiz', {
        date: quizDate(), qid: quizQid, image: quizImage, answer: $('quizAnswer').value,
        cost: $('quizCost').value, poolStart: $('quizPool').value,
        maxShare: $('quizMaxShare').value, settleHour: $('quizHour').value
      });
      toast('已保存' + qidLabel(quizQid) + '，学生可在擂台页参与答题', 'ok');
      loadQuizAdmin();
    } catch (e) { toast(e.message, 'err'); }
    finally { if (btn) { btn.disabled = false; btn.textContent = '保存题目'; } }
  }

  async function settleQuizAdmin() {
    if (!window.confirm('立即揭晓并结算 ' + quizDate() + ' 的' + qidLabel(quizQid) + '？结算后该题不能再改。')) return;
    try {
      const r = await api.post('/api/teacher/quiz/settle', { date: quizDate(), qid: quizQid });
      toast(r.already ? '该题已经结算过'
        : (qidLabel(quizQid) + '已揭晓：答案 ' + r.answer + '，答对 ' + r.winners + ' 人，每人 ' + r.share + ' 分' + (r.leftover ? '，余 ' + r.leftover + ' 分滚入下期' : '')), 'ok');
      loadQuizAdmin();
    } catch (e) { toast(e.message, 'err'); }
  }

  async function changeQuizAnswer() {
    const cur = ($('quizAnswer') && $('quizAnswer').value) || 'A';
    const ans = (window.prompt('修改' + qidLabel(quizQid) + '的正确答案（A / B / C / D）\n当前：' + cur + '\n已结算的题会先撤回旧加分，再按新答案重新结算。', cur) || '').trim().toUpperCase();
    if (!ans) return;
    if (['A', 'B', 'C', 'D'].indexOf(ans) < 0) return toast('答案只能是 A / B / C / D', 'err');
    if (ans === cur) return toast('答案没有变化', 'err');
    if (!window.confirm('确认把' + quizDate() + ' ' + qidLabel(quizQid) + '的答案改为 ' + ans + '？\n若该题已结算，将撤回旧加分并按新答案重新结算。')) return;
    try {
      const r = await api.post('/api/teacher/quiz/answer', { date: quizDate(), qid: quizQid, answer: ans });
      toast(r.message || ('答案已改为 ' + ans), 'ok');
      loadQuizAdmin();
      loadStudents();
    } catch (e) { toast(e.message, 'err'); }
  }

  if ($('quizChangeAns')) $('quizChangeAns').addEventListener('click', changeQuizAnswer);

  async function deleteQuizAdmin() {
    if (!window.confirm('删除 ' + quizDate() + ' 的' + qidLabel(quizQid) + '？已有学生答题时不能删除。')) return;
    try {
      await api.del('/api/teacher/quiz?date=' + encodeURIComponent(quizDate()) + '&qid=' + quizQid);
      quizImage = '';
      toast('题目已删除', 'ok');
      loadQuizAdmin();
    } catch (e) { toast(e.message, 'err'); }
  }

  if ($('quizSave')) $('quizSave').addEventListener('click', saveQuizAdmin);
  if ($('quizSettle')) $('quizSettle').addEventListener('click', settleQuizAdmin);
  if ($('quizDelete')) $('quizDelete').addEventListener('click', deleteQuizAdmin);
  if ($('quizDate')) {
    $('quizDate').value = localDate();
    $('quizDate').addEventListener('change', loadQuizAdmin);
  }

  // ------------------------------------------------------------------
  // 积分夺宝
  // ------------------------------------------------------------------
  let treasPrizeImage = '';

  function treRate(v) {
    const n = Number(v) || 0;
    return (n >= 10 ? n.toFixed(1) : n.toFixed(2)).replace(/\.?0+$/, '') + '%';
  }

  async function loadTreasureAdmin() {
    try {
      const d = await api.get('/api/teacher/treasure');
      const c = d.config || {};
      const r = d.round || {};
      treasPrizeImage = c.prizeImage || '';

      $('trePrizeName').value = c.prizeName || '';
      $('trePrizeDesc').value = c.prizeDesc || '';
      $('treCost').value = c.cost != null ? c.cost : 30;
      $('trePrizePoints').value = c.prizePoints != null ? c.prizePoints : 0;
      $('treStages').value = (c.stages || []).map((x) => x.to + ':' + x.rate).join('\n');
      $('trePity').value = c.pity != null ? c.pity : 300;
      $('treEnabled').checked = c.enabled !== false;
      $('trePrizePreview').innerHTML = treasPrizeImage
        ? `<img src="${esc(treasPrizeImage)}" style="max-width:100%;max-height:150px;border-radius:10px;border:1px solid #e5e7eb">`
        : '<span class="tiny muted">还没有大奖图片</span>';

      $('treasureRoundTag').textContent = '第 ' + (r.no || 1) + ' 期';
      $('treasureStat').textContent = (r.draws || 0) + ' 抽 · 消耗 ' + (r.spent || 0) + ' 分';

      const board = d.board || [];
      const topSpent = board.reduce((a, x) => a + Number(x.spent || 0), 0);
      $('treasureSummary').innerHTML = [
        `本期已抽 <b>${r.draws || 0}</b> 次，累计消耗 <b>${r.spent || 0}</b> 分`,
        `当前中奖概率 <b>${treRate(r.rate)}</b>，下一抽 ${treRate(r.nextRate)}`,
        `共享保底：已累计 <b>${r.pity || 0}</b> / ${c.pity || 0} 抽，再抽 ${r.pityLeft || 0} 抽必出大奖`,
        `概率分段：${(c.stages || []).map((x, i, a) => (x.to === 0 ? '之后 ' : '≤' + x.to + ' 抽 ') + treRate(x.rate)).join(' · ')}`,
        `理论期望约 ${r.expected || 0} 抽出一份大奖（仅供参考）`,
        d.lastWin && d.lastWin.winner ? `上期得主：<b>${esc(d.lastWin.winner)}</b>（${esc(d.lastWin.prize || '')}）` : ''
      ].filter(Boolean).join('<br>');

      $('treasureBoardAdmin').innerHTML = board.length
        ? '<div class="tiny muted" style="margin-bottom:6px">贡献榜（本期大奖抽出前累计消耗，共 ' + topSpent + ' 分）</div>' +
          board.map((x) => `<div style="display:flex;align-items:center;gap:8px;padding:5px 0;border-bottom:1px dashed #eef2f7">
            <b style="width:20px;color:${x.rank <= 3 ? '#d97706' : '#94a3b8'}">${x.rank}</b>
            <span style="flex:1">${esc(x.name)}</span>
            <span class="tiny muted">${x.draws} 抽</span>
            <b style="color:#7c3aed">${x.spent} 分</b></div>`).join('')
        : '<span class="tiny muted">本期还没有人参与</span>';

      const entries = d.entries || [];
      $('treasureEntries').innerHTML = entries.length
        ? entries.slice(0, 20).map((e) => `<div style="padding:4px 0;border-bottom:1px dashed #eef2f7">
            ${esc(e.student)} · ${e.cost} 分 · 概率 ${treRate(e.rate)}${e.hit ? ' · <b style="color:#b45309">中奖</b>' : ''}</div>`).join('')
        : '还没有抽取记录';

      const hist = d.history || [];
      $('treasureHistory').innerHTML = hist.length
        ? hist.map((h) => `<div style="padding:5px 0;border-bottom:1px dashed #eef2f7">
            第 ${h.roundNo} 期 · ${esc(h.prize || '')} · ${h.winner ? '<b>' + esc(h.winner) + '</b>' : (h.voided ? '已作废' : '未抽出')}
            <span class="tiny muted">（${h.draws || 0} 抽 / ${h.spent || 0} 分）</span></div>`).join('')
        : '还没有开出过大奖';
    } catch (e) { toast(e.message, 'err'); }
  }

  if ($('trePrizeFile')) {
    $('trePrizeFile').addEventListener('change', async (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      try {
        treasPrizeImage = await compressImage(f);
        $('trePrizePreview').innerHTML = `<img src="${treasPrizeImage}" style="max-width:100%;max-height:150px;border-radius:10px;border:1px solid #e5e7eb">`;
        toast('图片已准备好，点「保存设置」上传', 'ok');
      } catch (err) { toast(err.message, 'err'); }
    });
  }

  if ($('treasureSave')) {
    $('treasureSave').addEventListener('click', async () => {
      const btn = $('treasureSave');
      const name = ($('trePrizeName').value || '').trim();
      if (!name) return toast('请填写大奖名称', 'err');
      btn.disabled = true; btn.textContent = '保存中…';
      try {
        await api.post('/api/teacher/treasure', {
          prizeName: name,
          prizeDesc: $('trePrizeDesc').value,
          prizeImage: treasPrizeImage,
          cost: $('treCost').value,
          prizePoints: $('trePrizePoints').value,
          stages: $('treStages').value,
          pity: $('trePity').value,
          enabled: $('treEnabled').checked
        });
        toast('夺宝设置已保存，学生刷新即可生效', 'ok');
        loadTreasureAdmin();
      } catch (e) { toast(e.message, 'err'); }
      finally { btn.disabled = false; btn.textContent = '保存设置'; }
    });
  }

  if ($('treasureRefresh')) $('treasureRefresh').addEventListener('click', loadTreasureAdmin);

  if ($('treasureReset')) {
    $('treasureReset').addEventListener('click', async () => {
      if (!window.confirm('作废本期累计并开启新一期？贡献榜会清零（历史保留），已扣的积分不会退回。')) return;
      try {
        await api.post('/api/teacher/treasure/reset', {});
        toast('已开启新一期', 'ok');
        loadTreasureAdmin();
      } catch (e) { toast(e.message, 'err'); }
    });
  }

  async function addCatalogItem() {
    const name = $('newName').value.trim();
    const cost = Number($('newCost').value);
    if (!name) { toast('请填写奖励名称', 'err'); return; }
    if (!Number.isFinite(cost) || cost <= 0) { toast('积分值需大于 0', 'err'); return; }
    try {
      await api.post('/api/teacher/catalog', {
        name,
        cost: Math.round(cost),
        icon: $('newIcon').value.trim() || '🎁',
        limitType: $('newLimitType').value,
        limitCount: Number($('newLimitCount').value) || 0,
        note: $('newNote').value.trim(),
      });
      toast('已新增奖项', 'ok');
      ['newName', 'newIcon', 'newNote'].forEach((id) => { const el = $(id); if (el) el.value = ''; });
      $('newCost').value = '100';
      $('newLimitCount').value = '0';
      loadCatalog();
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  const addBtn = $('catalogAddBtn');
  if (addBtn) addBtn.addEventListener('click', addCatalogItem);
  const addJump = $('catalogAddJump');
  if (addJump) addJump.addEventListener('click', () => { const el = $('newName'); if (el) el.focus(); });

  const guideSaveBtn = $('guideSave');
  if (guideSaveBtn) guideSaveBtn.addEventListener('click', saveGuide);

  function limitText(r) {
    if (!r.limitCount) return '不限次数';
    const t = r.limitType === 'day' ? '每日' : r.limitType === 'week' ? '每周' : '每月';
    return t + ' ' + r.limitCount + ' 次';
  }

  function renderCatalog() {
    $('catalogBody').innerHTML = state.catalog.map((r) => `
      <tr data-cat="${r.id}">
        <td>
          <div class="name">${esc(r.icon || '🎁')} ${esc(r.name)}</div>
          <div class="sid">${esc(r.id)}</div>
        </td>
        <td><input class="input" style="width:88px;padding:7px 9px" type="number" min="0" data-cost value="${r.cost}"></td>
        <td class="hide-sm">
          <div style="display:flex;gap:6px;align-items:center">
            <select class="select" style="width:82px;padding:7px 8px" data-limittype>
              <option value="" ${!r.limitType ? 'selected' : ''}>不限</option>
              <option value="day" ${r.limitType === 'day' ? 'selected' : ''}>每日</option>
              <option value="week" ${r.limitType === 'week' ? 'selected' : ''}>每周</option>
              <option value="month" ${r.limitType === 'month' ? 'selected' : ''}>每月</option>
            </select>
            <input class="input" style="width:62px;padding:7px 8px" type="number" min="0" value="${r.limitCount || 0}" data-limitcount>
          </div>
        </td>
        <td class="hide-sm tiny muted" style="max-width:240px">${esc(r.note || '')}</td>
        <td>
          <label class="tiny" style="display:flex;gap:6px;align-items:center;cursor:pointer">
            <input type="checkbox" data-enabled ${r.enabled ? 'checked' : ''}> 开放
          </label>
        </td>
        <td>
          <div class="row-actions">
            <button class="btn btn-soft btn-sm" data-save="${r.id}">保存</button>
            <button class="btn btn-ghost btn-sm" data-del="${r.id}">删除</button>
          </div>
        </td>
      </tr>`).join('');
  }

  $('catalogBody').addEventListener('click', async (e) => {
    const del = e.target.closest('[data-del]');
    if (del) {
      const id = del.dataset.del;
      const r = state.catalog.find((x) => x.id === id);
      openModal({
        title: '删除奖项',
        body: `确定删除「<b>${esc(r ? r.name : id)}</b>」？<br><span class="tiny muted">已有兑换记录的奖项只会被停用（保留历史）；无记录的会直接删除。</span>`,
        danger: true, confirmText: '删除',
        onConfirm: async () => {
          const res = await api.del('/api/teacher/catalog/' + id);
          toast(res.message || (res.disabled ? '已停用' : '已删除'), 'ok');
          closeModal();
          loadCatalog();
        },
      });
      return;
    }
    const btn = e.target.closest('[data-save]');
    if (!btn) return;
    const tr = btn.closest('tr');
    const id = btn.dataset.save;
    const body = {
      cost: Number(tr.querySelector('[data-cost]').value),
      limitType: tr.querySelector('[data-limittype]').value || null,
      limitCount: Number(tr.querySelector('[data-limitcount]').value) || 0,
      enabled: tr.querySelector('[data-enabled]').checked
    };
    try {
      await api.put('/api/teacher/catalog/' + id, body);
      toast('已保存并同步到学生端', 'ok');
      loadCatalog();
    } catch (ex) {
      toast(ex.message, 'err');
    }
  });

  // ------------------------------------------------------------------
  // 账号管理
  // ------------------------------------------------------------------
  function syncBoardSettings() {
    const on = !(state.overview && state.overview.meta && state.overview.meta.quickEnter === false);
    const meta = (state.overview && state.overview.meta) || {};
    const nameInput = document.getElementById('classNameInput');
    if (nameInput) {
      const name = meta.className || '';
      if (document.activeElement !== nameInput) nameInput.value = name;
      const pv = document.getElementById('classNamePreview');
      if (pv) pv.textContent = name || '班级';
    }
    const domainInput = document.getElementById('domainInput');
    if (domainInput && document.activeElement !== domainInput) domainInput.value = meta.domain || '';
    const t = document.getElementById('quickEnterToggle');
    if (!t) return;
    t.checked = on;
    $('quickEnterState').textContent = on ? '点击姓名免密进入' : '需密码登录';
    $('quickEnterState').className = 'pill ' + (on ? 'pill-primary' : 'pill-warn');
  }

  // 修改系统名称（积分墙标题随之变化）
  const classNameSaveBtn = document.getElementById('classNameSave');
  if (classNameSaveBtn) {
    classNameSaveBtn.addEventListener('click', async () => {
      const val = ($('classNameInput').value || '').trim();
      if (!val) return toast('名称不能为空', 'err');
      const pv = document.getElementById('classNamePreview');
      if (pv) pv.textContent = val;
      try {
        const res = await api.post('/api/teacher/settings', {
          className: val,
          domain: (document.getElementById('domainInput').value || '').trim()
        });
        toast(res.message, 'ok');
        if (state.overview && state.overview.meta) {
          state.overview.meta.className = res.className;
          state.overview.meta.domain = res.domain;
        }
        syncBoardSettings();
        loadOverview();
      } catch (err) {
        toast(err.message, 'err');
        syncBoardSettings();
      }
    });
  }

  // ------------------------------------------------------------------
  // 积分墙免密开关
  // ------------------------------------------------------------------
  document.getElementById('quickEnterToggle').addEventListener('change', async (e) => {
    const want = e.target.checked;
    try {
      const res = await api.post('/api/teacher/settings', { quickEnter: want });
      toast(res.message, 'ok');
      if (state.overview && state.overview.meta) state.overview.meta.quickEnter = res.quickEnter;
      syncBoardSettings();
    } catch (err) {
      toast(err.message, 'err');
      e.target.checked = !want;
    }
  });

  async function loadAccounts() {
    try {
      const list = await api.get('/api/teacher/students');
      $('accountBody').innerHTML = list.map((s) => `
        <tr>
          <td class="name">${esc(s.name)}</td>
          <td class="mono">${esc(s.sid)}</td>
          <td class="hide-sm muted">${esc(s.combo || '—')}</td>
          <td class="hide-sm"><span class="score-chip">${s.total}</span></td>
          <td>
            <div class="row-actions">
              <button class="btn btn-ghost btn-sm" data-open-account="${s.id}">明细</button>
              <button class="btn btn-ghost btn-sm" data-rename="${s.id}" data-name="${esc(s.name)}">改名</button>
              <button class="btn btn-ghost btn-sm" data-reset="${s.id}" data-name="${esc(s.name)}">重置密码</button>
            </div>
          </td>
        </tr>`).join('');
      syncBoardSettings();
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  $('accountBody').addEventListener('click', (e) => {
    const open = e.target.closest('[data-open-account]');
    if (open) return openDetail(open.dataset.openAccount);

    const rn = e.target.closest('[data-rename]');
    if (rn) {
      openModal({
        title: '修改学生姓名',
        body: `<div class="field"><label>姓名</label>
                 <input class="input" id="renameInput" value="${esc(rn.dataset.name)}" maxlength="12" autocomplete="off"></div>
               <p class="tiny muted" style="margin-top:10px">只改显示的名字，学号、密码、积分和历史记录都保持不变。</p>`,
        confirmText: '保存',
        onConfirm: async () => {
          const name = document.getElementById('renameInput').value.trim();
          if (!name) return toast('姓名不能为空', 'err');
          const res = await api.post('/api/teacher/student/' + rn.dataset.rename + '/name', { name });
          toast(res.message, 'ok');
          closeModal();
          loadAccounts();
          loadStudents();
        }
      });
      return;
    }

    const rst = e.target.closest('[data-reset]');
    if (!rst) return;
    openModal({
      title: '重置登录密码',
      body: `<div class="field"><label>为 ${rst.dataset.name} 设置新密码</label>
             <input class="input" id="newPw" value="${crypto.randomUUID()}" autocomplete="off"></div>
             <p class="tiny muted" style="margin-top:10px">学生使用学号 + 该密码登录学生端。</p>`,
      confirmText: '确认重置',
      onConfirm: async () => {
        const pw = document.getElementById('newPw').value.trim();
        const res = await api.post('/api/teacher/student/' + rst.dataset.reset + '/password', { password: pw });
        toast(res.message, 'ok');
        closeModal();
      }
    });
  });

  function addStudentDialog() {
    openModal({
      title: '新增学生',
      body: `<div style="display:flex;flex-direction:column;gap:12px">
        <div class="field"><label>姓名</label><input class="input" id="nsName" placeholder="如 张三"></div>
        <div class="field"><label>学号（同时作为登录账号）</label><input class="input" id="nsSid" placeholder="如 2026027"></div>
        <div class="field"><label>选科组合（可选）</label><input class="input" id="nsCombo" placeholder="如 物化地 / 历政地"></div>
        <div class="field"><label>初始积分</label><input class="input" type="number" id="nsPoints" min="0" max="10000" value="100"></div>
        <div class="field"><label>初始密码</label><input class="input" id="nsPw" value="${crypto.randomUUID()}"></div>
      </div>`,
      confirmText: '创建账号',
      onConfirm: async () => {
        const res = await api.post('/api/teacher/students', {
          name: document.getElementById('nsName').value.trim(),
          sid: document.getElementById('nsSid').value.trim(),
          combo: document.getElementById('nsCombo').value.trim(),
          className: state.overview ? state.overview.meta.className : '',
          initPoints: document.getElementById('nsPoints').value,
          password: document.getElementById('nsPw').value.trim()
        });
        toast(res.message + (res.warn ? '（' + res.warn + '）' : ''), res.warn ? 'err' : 'ok');
        closeModal();
        loadAccounts();
        loadStudents();
      }
    });
  }

  /* 批量添加学生：粘贴姓名 → 统一班级 / 初始积分 / 初始密码，学号自动顺延 */
  function batchAddDialog() {
    const defCls = (state.overview && state.overview.meta && state.overview.meta.className) || '';
    openModal({
      title: '⇪ 批量添加学生',
      confirmText: '开始添加',
      body: `<div style="display:flex;flex-direction:column;gap:12px">
        <div class="field"><label>学生姓名（每行一个，也可用逗号 / 顿号分隔）</label>
          <textarea class="input" id="nbNames" rows="6" placeholder="张三&#10;李四&#10;王五"></textarea></div>
        <div class="field"><label>班级</label>
          <input class="input" id="nbClass" value="${esc(defCls)}" placeholder="如 易而知 / 高三(2)班"></div>
        <div class="field"><label>初始积分</label>
          <input class="input" type="number" id="nbPoints" min="0" max="10000" value="100"></div>
        <div class="field"><label>初始密码</label>
          <input class="input" id="nbPwd" value="${crypto.randomUUID()}"></div>
        <div class="tiny muted" style="line-height:1.8">
          · 学号按现有最大号顺延自动生成（如 2026028、2026029…），同时作为登录账号<br>
          · 初始积分填 100 即与积分中心底分一致；填其他值时会自动写入一条「初始积分」手工记录<br>
          · 名单里已存在的同名学生会自动跳过
        </div>
      </div>`,
      onConfirm: async () => {
        const names = ($('nbNames').value || '').split(/[\n,，、;；\s]+/).map((x) => x.trim()).filter(Boolean);
        if (!names.length) throw new Error('请填写学生姓名');
        const cls = ($('nbClass').value || '').trim();
        if (!cls) throw new Error('班级不能为空');
        const pts = Number($('nbPoints').value);
        if (!Number.isFinite(pts) || pts < 0 || pts > 10000) throw new Error('初始积分需在 0 ~ 10000 之间');
        const btn = document.querySelector('#modalFoot .btn-primary');
        if (btn) { btn.disabled = true; btn.textContent = '添加中…'; }
        try {
          const r = await api.post('/api/teacher/students/batch', {
            names, className: cls, initPoints: pts, password: ($('nbPwd').value || '').trim() || crypto.randomUUID()
          });
          toast(r.message || '已添加', r.warnings && r.warnings.length ? 'err' : 'ok');
          if (r.warnings && r.warnings.length) {
            console.warn('[批量添加]', r.warnings);
          }
          closeModal();
          await loadStudents();
          try { loadAccounts(); } catch (e) { /* 账号页未打开 */ }
        } finally {
          if (btn) { btn.disabled = false; btn.textContent = '开始添加'; }
        }
      }
    });
  }

  $('addStudentBtn').addEventListener('click', addStudentDialog);
  $('addStudentBtn2').addEventListener('click', addStudentDialog);
  if ($('addStudentBatchBtn')) $('addStudentBatchBtn').addEventListener('click', batchAddDialog);
  if ($('addStudentBatchBtn2')) $('addStudentBatchBtn2').addEventListener('click', batchAddDialog);

  // ------------------------------------------------------------------
  // 顶部操作
  // ------------------------------------------------------------------
  $('exportBtn').addEventListener('click', () => {
    window.location.href = '/api/teacher/export';
  });

  $('resetAllBtn').addEventListener('click', () => {
    openModal({
      title: '重置全班基础分',
      body: `将把全班学生的基础分恢复为 <b>100 分</b>，累计获得的奖励分保持不变。<br>
             这是一次<b>手动</b>操作：系统已取消每月自动重置，积分会一直累计，不会自己清零。`,
      confirmText: '确认重置',
      onConfirm: async () => {
        const res = await api.post('/api/teacher/reset-base', {});
        toast(res.message, 'ok');
        closeModal();
        loadOverview();
      }
    });
  });

  $('logoutBtn').addEventListener('click', logout);
  $('logoutTopBtn').addEventListener('click', () => {
    openModal({
      title: '退出后台',
      body: '确认退出积分管理后台？退出后需重新输入管理口令才能进入。',
      confirmText: '退出后台',
      danger: true,
      onConfirm: async () => { await logout(); }
    });
  });

  // ------------------------------------------------------------------
  // 多端同步状态
  // ------------------------------------------------------------------
  let syncState = 'connecting';
  let onlineCount = 0;

  function renderSyncChip() {
    const chip = $('syncChip');
    if (!chip) return;
    chip.classList.remove('on', 'warn');
    if (syncState === 'online') {
      chip.classList.add('on');
      $('syncText').textContent = '实时同步中';
    } else if (syncState === 'offline') {
      chip.classList.add('warn');
      $('syncText').textContent = '连接中断，重连中';
    } else if (syncState === 'polling') {
      $('syncText').textContent = '定时同步';
    } else {
      $('syncText').textContent = '正在连接…';
    }
    $('syncOnline').textContent = onlineCount ? onlineCount + ' 端在线' : '— 端在线';
  }

  async function refreshClients() {
    try {
      const d = await api.get('/api/teacher/clients');
      state.clients = d;
      onlineCount = d.online;
      renderSyncChip();
      return d;
    } catch (e) {
      return null;
    }
  }

  function deviceIcon(role) {
    if (role === 'teacher') return '💻';
    if (role === 'student') return '🎒';
    if (role === 'student-access') return '🖥';
    return '👀';
  }

  async function showClients() {
    const d = await refreshClients();
    if (!d) { toast('读取在线设备失败，请稍后重试', 'err'); return; }
    const rows = d.devices.map((x) => `
      <div class="dev-item ${x.current ? 'self' : ''}">
        <div class="dev-ico">${deviceIcon(x.role)}</div>
        <div class="dev-main">
          <div class="t">${esc(x.who)}</div>
          <div class="s">${esc(x.device)} · ${esc(x.ip)} · ${fmtTime(x.since)}连接</div>
        </div>
        ${x.current ? '<span class="dev-tag">本机</span>' : ''}
      </div>`).join('');
    openModal({
      title: `多端在线（${d.online} 台设备）`,
      body: `<p style="font-size:12.5px;color:var(--muted);line-height:1.7;margin-bottom:12px">
        同一账号可以在电脑、平板、手机上同时登录；任何一端加减分、兑换或改设置，其他端会在 1 秒内自动刷新。
        数据版本 v${d.rev}${d.updatedAt ? ' · 最后更新 ' + fmtTime(d.updatedAt) : ''}</p>
        <div class="dev-list">${rows || '<div class="empty">暂无在线设备</div>'}</div>`,
      cancelText: null,
      confirmText: '关闭',
      onConfirm: async () => { closeModal(); }
    });
  }

  $('syncChip').addEventListener('click', showClients);

  // ------------------------------------------------------------------
  // 实时刷新
  // ------------------------------------------------------------------
  let timer = null;
  subscribe((msg) => {
    if (msg.type === 'online') { refreshClients(); return; }
    if (msg.type === 'redeem' || msg.type === 'adjust' || msg.type === 'cancel' || msg.type === 'student' || msg.type === 'log-delete' || msg.type === 'sync') {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (state.view === 'overview') loadOverview();
        else if (state.view === 'students') loadStudents();
        else if (state.view === 'redemptions') loadRedemptions();
        else if (state.view === 'logs') loadLogs();
        else if (state.view === 'accounts') loadAccounts();
        if (state.detail && document.getElementById('drawer').classList.contains('open')) {
          api.get('/api/teacher/student/' + state.detail.student.id)
            .then((d) => { state.detail = d; renderDetail(); })
            .catch(() => {});
        }
      }, 400);
    }
  }, (st) => {
    syncState = st;
    renderSyncChip();
    if (st === 'online') refreshClients();
  });

  setInterval(() => {
    if (state.view === 'overview') loadOverview();
  }, 45000);

  setInterval(refreshClients, 60000);

  // ------------------------------------------------------------------
  // 初始化
  // ------------------------------------------------------------------
  bindStudentClicks('studentBody');
  bindStudentClicks('rankList');

  (async () => {
    const me = await App.guard('teacher');
    if (!me) return;
    state.me = me;
    $('teacherName').textContent = me.name;
    $('topTeacherName').textContent = me.name;
    $('teacherMeta').textContent = [me.title || '教师', me.className].filter(Boolean).join(' · ');
    renderSyncChip();
    refreshClients();
    await loadOverview();
    syncBoardSettings();
    const url = new URLSearchParams(location.search);
    if (url.get('view')) switchView(url.get('view'));
  })();
})();
