/* 学风擂台展示页：只读 /api/arena；「结算 / 设置」先验证口令，进入后可随机分组、结算、改提示与分值
 * 比拼口径：当周违纪次数 + 宿舍卫生违纪次数，少者胜；两人都没违纪为双赢各 +3；其他次数相同为平局 */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]);
  const line = (cnt, dorm) => '违纪 ' + (Number(cnt) || 0) + ' 次 · 宿舍 ' + (Number(dorm) || 0) + ' 次';
  const state = { data: null, code: '', excluded: new Set(), tab: 'study', quiz: null, qzChoice: '' };

  function card(p, done) {
    const lead = done ? p.winner : p.lead;
    const both = lead === 'both';
    const aOn = lead === 'a' || both;
    const bOn = lead === 'b' || both;
    const tag = done
      ? (both ? '<span class="ar-tag both">🤝 双赢 +3</span>'
        : (p.winner ? '<span class="ar-tag">👑 +5 分</span>' : '<span class="ar-tag draw">平局</span>'))
      : (both ? '<span class="ar-tag both">双方暂无违纪</span>'
        : (p.lead ? '<span class="ar-tag">违纪更少</span>' : '<span class="ar-tag draw">暂时持平</span>'));
    const mark = (on) => (both ? '🤝 ' : (on ? '👑 ' : ''));
    return `<div class="ar-pair">
      <div class="ar-side ${aOn ? 'lead' : ''}">
        <div class="ar-nm">${mark(aOn)}${esc(p.a)}</div>
        <div class="ar-pt">${line(p.countA, p.dormA)}</div>
      </div>
      <div class="ar-mid">${p.extra ? '<span class="ar-tag extra">加赛</span>' : ''}<div class="ar-vs">VS</div><div>${tag}</div></div>
      <div class="ar-side b ${bOn ? 'lead' : ''}">
        <div class="ar-nm">${esc(p.b)}${bOn ? (both ? ' 🤝' : ' 👑') : ''}</div>
        <div class="ar-pt">${line(p.countB, p.dormB)}</div>
      </div>
    </div>`;
  }

  function msg(text, ok) {
    const el = $('admMsg');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'ar-msg ' + (ok ? 'ok' : 'err');
  }

  async function post(path, body) {
    const r = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    let j = null;
    try { j = await r.json(); } catch (e) { throw new Error('服务端返回异常（HTTP ' + r.status + '）'); }
    if (!j.ok) throw new Error(j.error || ('操作失败（HTTP ' + r.status + '）'));
    return j.data;
  }

  async function load() {
    try {
      const r = await fetch('/api/arena', { cache: 'no-store' });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || '读取失败');
      const d = j.data || {};
      state.data = d;
      $('arRule').textContent = d.rule || '';
      if (state.tab === 'study') {
        $('arSub').textContent = '每周随机匹配 · 违纪少者胜 · 胜者 +' + (d.points || 5) +
          ' 分 / 双赢各 +' + (d.bothPoints || 3) + ' 分';
      }

      const w = d.week || {};
      $('arWeek').textContent = (w.from ? w.from + ' ~ ' + w.to : '—') +
        (w.live ? ' · 进行中' : ' · 违纪数据暂不可用');
      const pairs = w.pairs || [];
      $('arPairs').innerHTML = pairs.length
        ? pairs.map((p) => card(p, false)).join('')
        : '<div class="ar-empty">本周暂无对阵</div>';
      $('arBye').textContent = w.extra
        ? '加赛：' + w.extra + ' 再随机对阵一位同学（本周共 ' + pairs.length + ' 场）'
        : '';
      if (!w.live) $('arBye').textContent += '（读不到导师数据，实时违纪次数暂不可用，对阵不受影响）';

      const last = d.last;
      $('arLast').textContent = last ? last.from + ' ~ ' + last.to + ' · 已结算' : '暂无';
      const rs = (last && last.results) || [];
      $('arResults').innerHTML = rs.length
        ? rs.map((p) => card(p, true)).join('')
        : '<div class="ar-empty">本周比赛结束后，下周这里会显示胜者与加分结果</div>';
    } catch (e) {
      $('arPairs').innerHTML = '<div class="ar-empty">擂台数据读取失败：' + esc(e.message) + '</div>';
    }
  }

  /* ---------- 口令验证进入后的管理面板 ---------- */
  const mask = $('admMask');

  function renderStudents() {
    const box = $('admStudents');
    if (!box) return;
    const all = (state.data && state.data.students) || [];
    box.innerHTML = all.length
      ? all.map((n) => `<button type="button" class="ar-chip ${state.excluded.has(n) ? 'off' : ''}" data-name="${esc(n)}">${esc(n)}</button>`).join('')
      : '<span class="ar-hint">暂无学生名单</span>';
  }

  function fillPanel(cfg) {
    const d = state.data || {};
    const c = cfg || d.config || {};
    $('admRule').value = c.rule || d.rule || '';
    $('admWin').value = c.winPoints != null ? c.winPoints : (d.points != null ? d.points : 5);
    $('admBoth').value = c.bothPoints != null ? c.bothPoints : (d.bothPoints != null ? d.bothPoints : 3);
    state.excluded = new Set(c.excluded || []);
    renderStudents();
  }
  function openAdmin() {
    state.code = '';
    $('admCode').value = '';
    $('admLogin').hidden = false;
    $('admPanel').hidden = true;
    msg('', true);
    if (mask) mask.hidden = false;
    setTimeout(() => { try { $('admCode').focus(); } catch (e) { /* ignore */ } }, 30);
  }
  function closeAdmin() {
    state.code = '';
    if (mask) mask.hidden = true;
  }

  $('arAdmin').addEventListener('click', openAdmin);
  $('admClose').addEventListener('click', closeAdmin);
  if (mask) mask.addEventListener('click', (e) => { if (e.target === mask) closeAdmin(); });

  $('admVerify').addEventListener('click', async () => {
    const code = $('admCode').value.trim();
    if (!code) return msg('请输入管理口令');
    try {
      const d = await post('/api/arena/verify', { code });
      state.code = code;
      fillPanel(d && d.config);
      $('admLogin').hidden = true;
      $('admPanel').hidden = false;
      msg('验证通过：可以随机分组、结算或修改设置', true);
    } catch (e) { msg(e.message); }
  });
  $('admCode').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); $('admVerify').click(); }
  });

  $('admShuffle').addEventListener('click', async () => {
    if (!state.code) return msg('请先验证口令');
    if (!window.confirm('重新随机分组会打乱本周全部对阵，确认？')) return;
    try {
      const d = await post('/api/arena/shuffle', { code: state.code, week: 'current' });
      msg('已重新分组：' + d.pairs + ' 组' + (d.bye ? '，' + d.bye + ' 本周轮空' : ''), true);
      await load();
    } catch (e) { msg(e.message); }
  });

  $('admStudents').addEventListener('click', (e) => {
    const b = e.target.closest('[data-name]');
    if (!b) return;
    const n = b.dataset.name;
    if (state.excluded.has(n)) state.excluded.delete(n);
    else state.excluded.add(n);
    b.classList.toggle('off', state.excluded.has(n));
  });

  $('admSaveList').addEventListener('click', async () => {
    if (!state.code) return msg('请先验证口令');
    try {
      await post('/api/arena/config', { code: state.code, excluded: Array.from(state.excluded) });
      msg('参与名单已保存，点「重新分组」后生效', true);
      await load();
    } catch (e) { msg(e.message); }
  });

  $('admSave').addEventListener('click', async () => {
    if (!state.code) return msg('请先验证口令');
    try {
      await post('/api/arena/config', {
        code: state.code,
        rule: $('admRule').value,
        winPoints: $('admWin').value,
        bothPoints: $('admBoth').value
      });
      msg('设置已保存，学生页已同步', true);
      await load();
    } catch (e) { msg(e.message); }
  });

  $('admSettle').addEventListener('click', async () => {
    if (!state.code) return msg('请先验证口令');
    const week = $('admWeek').value;
    const applyPoints = $('admApply').checked;
    if (week === 'current' && !window.confirm('提前结算本周比赛？结算后本周不会再自动结算。')) return;
    if (applyPoints && !window.confirm('将按结果给胜者加分，确认执行？')) return;
    try {
      const d = await post('/api/arena/settle', {
        code: state.code, week, applyPoints,
        winPoints: $('admWin').value,
        bothPoints: $('admBoth').value
      });
      if (d && d.already) {
        msg('该周已经结算过了（' + String(d.settledAt || '').slice(0, 10) + '），未重复加分', true);
      } else {
        msg('结算完成：' + (d && d.week) +
          (d && d.applyPoints ? '，已给 ' + d.applied + ' 人加分' : '，仅出结果未加分'), true);
      }
      await load();
    } catch (e) { msg(e.message); }
  });

  /* ---------- 每日竞猜 ---------- */
  function qzMsg(text, ok) {
    const el = $('qzTip');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'qz-tip ' + (ok ? 'ok' : 'err');
  }

  /** 学生姓名 chips：点一下即切换（免去输入） */
  function renderQzPicks() {
    const box = $('qzPicks');
    if (!box) return;
    const names = (state.data && state.data.students) || [];
    const cur = (($('qzName') && $('qzName').value) || '').trim();
    box.innerHTML = names.length
      ? names.map((n) => `<button type="button" class="qz-pick ${n === cur ? 'on' : ''}" data-name="${esc(n)}">${esc(n)}</button>`).join('')
      : '<span class="qz-tip">学生名单加载中…</span>';
    const tip = $('qzPickTip');
    if (tip) tip.textContent = cur ? '已选 ' + cur : '';
  }

  if ($('qzPicks')) {
    $('qzPicks').addEventListener('click', (e) => {
      const b = e.target.closest('[data-name]');
      if (!b) return;
      $('qzName').value = b.dataset.name;
      state.qzChoice = '';                       // 换人即清空待选选项，避免沿用上一位同学的选择
      renderQzPicks();
      loadQuiz().catch(() => {});
    });
  }
  if ($('qzName')) $('qzName').addEventListener('input', renderQzPicks);

  /** 往期题目与答题情况（可展开看原题图片与本人选择） */
  async function loadQuizHistory() {
    const box = $('qzHist');
    if (!box) return;
    const name = (($('qzName') && $('qzName').value) || '').trim();
    try {
      const r = await fetch('/api/quiz/history?limit=10' + (name ? '&name=' + encodeURIComponent(name) : ''), { cache: 'no-store' });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || '读取失败');
      const list = (j.data && j.data.list) || [];
      $('qzHistTag').textContent = list.length ? ('最近 ' + list.length + ' 期') : '暂无历史';
      box.innerHTML = list.length
        ? list.map((x) => {
          const img = x.image
            ? `<img src="${esc(x.image)}" alt="第 ${esc(x.date)} 题">`
            : '<div class="qz-tip">该期没有保存题目图片</div>';
          const winners = (x.winnerNames && x.winnerNames.length) ? esc(x.winnerNames.join('、')) : '无人答对';
          const mine = x.me
            ? `<div class="me">我（${esc(name)}）：选 ${esc(x.me.choice)} · ${x.me.hit ? '答对 +' + x.me.paid + ' 分' : '未答对'}</div>`
            : '';
          return `<div class="qz-hist-item">
            <div class="qz-hist-row">
              <b>${esc(String(x.date).slice(5))}</b>
              <span class="meta">${esc(x.label)} · 答案 ${esc(x.answer)} · ${x.participants} 人参与 · ${x.winners} 人答对 · ${x.legacy ? '共 +' + x.pool + ' 分（旧规则）' : '每人 +' + x.share}</span>
              <span class="go">展开 ›</span>
            </div>
            <div class="qz-hist-body" hidden>
              ${img}
              <div>${x.legacy ? '旧规则结算 · 答对共得 <b>' + x.pool + '</b> 分' : '奖池 <b>' + x.pool + '</b> 分 · 每人分得 <b>' + x.share + '</b> 分' + (x.carryOut ? ' · 结余 ' + x.carryOut + ' 分滚入下一题' : '')}</div>
              <div>答对：${winners}</div>
              ${mine}
            </div>
          </div>`;
        }).join('')
        : '<span class="qz-tip">还没有已揭晓的题目</span>';
      box.querySelectorAll('.qz-hist-row').forEach((row) => {
        row.addEventListener('click', () => {
          const body = row.parentElement.querySelector('.qz-hist-body');
          if (!body) return;
          body.hidden = !body.hidden;
          const go = row.querySelector('.go');
          if (go) go.textContent = body.hidden ? '展开 ›' : '收起 ⌃';
        });
      });
    } catch (e) {
      box.innerHTML = '<span class="qz-tip">历史读取失败：' + esc(e.message) + '</span>';
    }
  }

  /** 单题卡片 */
  function qzCard(q, d, name) {
    const canBet = !q.settled && !d.myQid && !!name;
    const mine = q.mine;
    const head = `<div class="ar-card-h"><h2>${esc(q.label)}</h2>` +
      `<span class="qz-qtag ${q.settled ? 'done' : ''}">${q.settled ? '已揭晓 · 答案 ' + esc(q.answer) : (q.participants + ' 人参与')}</span></div>`;
    const img = q.image
      ? `<div class="qz-img-wrap"><img src="${esc(q.image)}" alt="${esc(q.label)}"></div>`
      : '<div class="qz-tip">该题暂无图片</div>';
    const pool = `<div class="qz-pool"><span class="lb">💰 奖池</span><b>${q.pool}</b><span class="u">分</span>` +
      `<span class="sub">${q.settled
        ? ((q.winners || []).length ? '答对 ' + q.winners.length + ' 人 · 每人 ' + q.share + ' 分' : '无人答对，滚入下期')
        : '投入 ' + d.cost + ' 分参与'}</span></div>`;

    let body = '';
    if (q.settled) {
      const ws = q.winners || [];
      body += `<div class="qz-winners">${ws.length
        ? ws.map((w) => `<span class="qz-win">${esc(w.student)} ${esc(w.choice)} +${w.paid} 分</span>`).join('')
        : '<span class="qz-tip">无人答对，奖池滚入下期</span>'}</div>`;
      if (mine) {
        body += `<div class="qz-tip">${mine.choice === q.answer
          ? '你答对了 ' + esc(mine.choice) + '，分得 ' + mine.paid + ' 分'
          : '你选的是 ' + esc(mine.choice) + '，未答对'}</div>`;
      }
    } else {
      const opts = ['A', 'B', 'C', 'D'].map((k) => {
        const on = state.qzPick && state.qzPick.qid === q.key && state.qzPick.choice === k;
        return `<button type="button" class="qz-opt ${on ? 'on' : ''}" data-qopt="${q.key}" data-choice="${k}" ${canBet ? '' : 'disabled'}><b>${k}</b></button>`;
      }).join('');
      body += `<div class="qz-opts">${opts}</div>`;
      const picked = state.qzPick && state.qzPick.qid === q.key;
      // 已答题的学生：只显示「已答题」，不暴露选了哪个选项
      const btnText = mine ? '已答题' : (d.myQid ? '已答题（另一题）' : '参与 −' + d.cost + ' 分');
      body += `<button class="ar-btn primary qz-qbtn" data-qbet="${q.key}" ${canBet && picked ? '' : 'disabled'}>${btnText}</button>`;
    }
    return `<div class="ar-card qz-qcard" data-qcard="${q.key}">${head}${img}${pool}${body}</div>`;
  }

  async function loadQuiz() {
    try {
      const name = (($('qzName') && $('qzName').value) || '').trim();
      const r = await fetch('/api/quiz' + (name ? '?name=' + encodeURIComponent(name) : ''), { cache: 'no-store' });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || '读取失败');
      const d = j.data || {};
      state.quiz = d;

      const dl = $('qzNames');
      if (dl) dl.innerHTML = ((state.data && state.data.students) || []).map((n) => `<option value="${esc(n)}">`).join('');
      renderQzPicks();

      $('qzRule').textContent = '每天最多两题，每人只能选一题作答：奖池初始 ' + d.poolStart + ' 分，投入 ' + d.cost +
        ' 分参与；每天 ' + d.settleHour + ':00 揭晓，答对者平分该题奖池（向下取整）' +
        (d.maxShare > 0 ? '，每人最高 ' + d.maxShare + ' 分' : '') + '；无人答对或有余数滚入该题下一期。';

      $('qzStatus').textContent = !d.hasQuiz ? '今日暂无题目'
        : (d.questions.length + ' 题 · 共 ' + d.participants + ' 人参与');

      const grid = $('qzGrid');
      if (!d.hasQuiz) {
        grid.innerHTML = '<div class="ar-card"><div class="ar-empty">今日暂无题目，等老师出题后再来。</div></div>';
      } else {
        grid.innerHTML = d.questions.map((q) => qzCard(q, d, name)).join('');
      }

      const myQ = (d.questions || []).find((q) => q.mine);
      if (!d.hasQuiz) qzMsg('今日暂无题目，等老师出题后再来。', false);
      else if (myQ) qzMsg(name + ' 今天已答题；点其他姓名可继续给别的同学参与。', true);
      else if (!name) qzMsg('点姓名 → 选一题 → 选选项 → 点「参与」，两题里只能选一题。', false);
      else qzMsg('在下面两题中选一题作答：先点选项，再点该题下方「参与」。', false);

      $('qzSwitch').hidden = !name;

      const rank = d.rank || [];
      $('qzRankTag').textContent = rank.length ? ('共 ' + rank.length + ' 人参与') : '暂无记录';
      $('qzRank').innerHTML = rank.length
        ? '<div class="qz-rank-row h"><span class="r">#</span><span>学生</span><span class="c">胜 / 参</span><span class="p">得分</span></div>' +
          rank.map((x) => `<div class="qz-rank-row ${x.rank <= 3 ? 'top' : ''}">` +
            `<span class="r">${x.rank}</span><span>${esc(x.name)}</span>` +
            `<span class="c">${Number(x.wins) || 0} 胜 <i>${Number(x.count) || 0} 参</i></span>` +
            `<span class="p">+${Number(x.points) || 0}</span></div>`).join('')
        : '<span class="qz-tip">还没有人参与过答题</span>';

      loadQuizHistory().catch(() => {});
    } catch (e) {
      qzMsg('竞猜读取失败：' + e.message);
    }
  }

  // 选项 / 参与按钮（两题各自独立）
  $('qzGrid').addEventListener('click', (e) => {
    const opt = e.target.closest('[data-qopt]');
    if (opt) {
      if (opt.disabled) return;
      state.qzPick = { qid: opt.dataset.qopt, choice: opt.dataset.choice };
      document.querySelectorAll('#qzGrid .qz-opt').forEach((x) => {
        const same = x.dataset.qopt === state.qzPick.qid && x.dataset.choice === state.qzPick.choice;
        x.classList.toggle('on', same);
      });
      document.querySelectorAll('#qzGrid [data-qbet]').forEach((b) => {
        b.disabled = b.dataset.qbet !== state.qzPick.qid;
      });
      qzMsg('已选' + (state.qzPick.qid === 'q2' ? '第二题' : '第一题') + ' ' +
        state.qzPick.choice + '，点该题下方「参与」提交。', true);
      return;
    }
    const btn = e.target.closest('[data-qbet]');
    if (btn && !btn.disabled) submitQuizBet(btn.dataset.qbet);
  });

  async function submitQuizBet(qid) {
    const name = ($('qzName').value || '').trim();
    if (!name) return qzMsg('请先输入或选择学生姓名');
    if (!state.qzPick || state.qzPick.qid !== qid || !state.qzPick.choice) return qzMsg('请先选一个选项 A/B/C/D');
    const d = state.quiz || {};
    const label = qid === 'q2' ? '第二题' : '第一题';
    if (!window.confirm(`确认给「${name}」投入 ${d.cost || 3} 分，作答${label}（选 ${state.qzPick.choice}）？`)) return;
    try {
      await post('/api/quiz/bet', { name, choice: state.qzPick.choice, qid });
      qzMsg(`参与成功：${name} 作答${label}（选 ${state.qzPick.choice}），已投入 ${d.cost || 3} 分；` +
        `${d.settleHour || 18}:00 揭晓。`, true);
      state.qzPick = null;
      $('qzSwitch').hidden = false;
      await loadQuiz();
    } catch (e) { qzMsg(e.message); }
  }

  // 一个学生竞猜完，一键清空姓名与选择，换下一位
  $('qzSwitch').addEventListener('click', () => {
    $('qzName').value = '';
    state.qzPick = null;
    $('qzSwitch').hidden = true;
    renderQzPicks();
    loadQuiz().catch(() => {});
    try { $('qzName').focus(); } catch (e) { /* ignore */ }
  });

  $('qzName').addEventListener('change', () => { state.qzPick = null; loadQuiz().catch(() => {}); });

  /* ---------- 任务挑战（悬赏挑战） ---------- */
  let qtData = null;

  function qtMsg(text, ok) {
    const el = $('qtTip');
    if (!el) return;
    el.textContent = text || '';
    el.style.color = ok ? '#047857' : '';
  }

  function renderQtPicks() {
    const box = $('qtPicks');
    if (!box) return;
    const names = (state.data && state.data.students) || [];
    const cur = (($('qtName') && $('qtName').value) || '').trim();
    box.innerHTML = names.length
      ? names.map((n) => `<button type="button" class="qz-pick ${n === cur ? 'on' : ''}" data-qtname="${esc(n)}">${esc(n)}</button>`).join('')
      : '<span class="qz-tip">学生名单加载中…</span>';
    const tip = $('qtPickTip');
    if (tip) tip.textContent = cur ? '已选 ' + cur : '';
  }

  async function loadQuest() {
    const name = (($('qtName') && $('qtName').value) || '').trim();
    try {
      const r = await fetch('/api/quest' + (name ? '?name=' + encodeURIComponent(name) : ''), { cache: 'no-store' });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || '读取失败');
      const d = j.data || {};
      qtData = d;

      const dl = $('qtNames');
      if (dl) dl.innerHTML = ((state.data && state.data.students) || []).map((n) => `<option value="${esc(n)}">`).join('');
      renderQtPicks();

      const gate = d.gate || {};
      const gateTxt = (gate.maxPoints > 0 ? '（积分不高于 ' + gate.maxPoints + ' 分可参与' + (gate.allowBelow100 ? '，低于 100 分破格允许' : '') + '）' : '');
      $('qtRule').textContent = d.enabled === false ? '任务挑战暂未开放。' : (d.rule + gateTxt);
      $('qtStatus').textContent = d.enabled === false ? '暂未开放' : ((d.items || []).length + ' 个悬赏 · 投入 ' + (d.stakes || []).join('/') + ' 分');

      const items = d.items || [];
      $('qtCount').textContent = items.length ? (items.length + ' 项') : '暂无悬赏';
      $('qtList').innerHTML = items.length
        ? items.map((it) => {
          const acts = it.pending
            ? '<span class="wait">待老师判定</span>'
            : (d.stakes || [3, 5]).map((s) => {
              const afford = gate.score == null || s <= gate.score;
              const dis = d.enabled === false || !gate.ok || !afford;
              return `<button type="button" data-qt="${esc(it.id)}" data-stake="${s}" ${dis ? 'disabled' : ''}>投入 ${s} 分</button>`;
            }).join('');
          return `<div class="qt-item">
            <div class="ic">${esc(it.icon || '🎯')}</div>
            <div class="info"><div class="t">${esc(it.title)}</div><div class="d">${esc(it.note || '')}</div></div>
            <div class="acts">${acts}</div>
          </div>`;
        }).join('')
        : '<span class="qz-tip">老师还没有设置悬赏项目</span>';

      const mine = d.mine || [];
      const label = { pending: '待判定', win: '成功', lose: '失败' };
      $('qtMineTag').textContent = mine.length ? (mine.length + ' 条记录') : '暂无记录';
      $('qtMine').innerHTML = mine.length
        ? mine.map((r) => {
          const st = r.status === 'win'
            ? `<span class="st win">${r.mult} 倍 +${r.award} 分</span>`
            : `<span class="st ${r.status}">${label[r.status] || r.status}</span>`;
          return `<div class="qt-mrow"><span>${esc(r.icon || '🎯')}</span><span>${esc(r.itemTitle)}</span>` +
            `<span style="color:#94a3b8">投入 ${r.stake} 分</span>${st}</div>`;
        }).join('')
        : '<span class="qz-tip">还没有发起过挑战</span>';

      const bd = d.board || [];
      $('qtBoardTag').textContent = bd.length ? ('共 ' + bd.length + ' 人参与') : '暂无记录';
      $('qtBoard').innerHTML = bd.length
        ? '<div class="qz-rank-row h"><span class="r">#</span><span>学生</span><span class="c">成功 / 挑战</span><span class="p">得分</span></div>' +
          bd.map((x) => `<div class="qz-rank-row ${x.rank <= 3 ? 'top' : ''}">` +
            `<span class="r">${x.rank}</span><span>${esc(x.name)}${x.golds ? ' 🏆' : ''}</span>` +
            `<span class="c">${x.wins} 胜 <i>${x.attempts} 次</i></span>` +
            `<span class="p">+${x.points}</span></div>`).join('')
        : '<span class="qz-tip">还没有人完成挑战</span>';

      if (d.enabled === false) qtMsg('任务挑战暂未开放，等老师开启。', false);
      else if (!name) qtMsg('点姓名 → 选一个悬赏 → 选投入分值即可发起挑战。', false);
      else if (!gate.ok) qtMsg(name + '：' + gate.reason + '，暂不能参与。', false);
      else if (gate.score != null) qtMsg(name + ' 当前 ' + gate.score + ' 分' + (gate.maxPoints > 0 ? '（上限 ' + gate.maxPoints + ' 分）' : '') + '，可参与挑战。', true);
      else {
        const pend = mine.filter((r) => r.status === 'pending').length;
        qtMsg(pend ? (name + ' 有 ' + pend + ' 个挑战待老师判定。') : ('已选 ' + name + '，挑一个悬赏开始挑战吧。'), true);
      }
    } catch (e) {
      qtMsg('任务挑战读取失败：' + e.message, false);
    }
  }

  if ($('qtPicks')) {
    $('qtPicks').addEventListener('click', (e) => {
      const b = e.target.closest('[data-qtname]');
      if (!b) return;
      $('qtName').value = b.dataset.qtname;
      renderQtPicks();
      loadQuest().catch(() => {});
    });
  }
  if ($('qtName')) $('qtName').addEventListener('input', renderQtPicks);
  if ($('qtName')) $('qtName').addEventListener('change', () => loadQuest().catch(() => {}));

  if ($('qtList')) {
    $('qtList').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-qt]');
      if (!b || b.disabled) return;
      const name = ($('qtName').value || '').trim();
      if (!name) return qtMsg('请先输入或选择学生姓名', false);
      const stake = Number(b.dataset.stake) || 0;
      const title = (b.closest('.qt-item').querySelector('.t') || {}).textContent || '悬赏';
      if (!window.confirm(`确认给「${name}」投入 ${stake} 分挑战「${title}」？\n判定失败不加分、投入不退。`)) return;
      b.disabled = true;
      try {
        await post('/api/quest/submit', { name, itemId: b.dataset.qt, stake });
        qtMsg(`已提交：${name} 投入 ${stake} 分挑战「${title}」，等老师判定。`, true);
        await loadQuest();
      } catch (err) {
        qtMsg(err.message, false);
        b.disabled = false;
      }
    });
  }

  /* ---------- tab / 刷新 ---------- */
  document.querySelectorAll('.ar-tab').forEach((b) => {
    b.addEventListener('click', () => {
      const tab = b.dataset.tab;
      state.tab = tab;
      document.querySelectorAll('.ar-tab').forEach((x) => x.classList.toggle('on', x === b));
      ['study', 'quiz', 'quest', 'other'].forEach((k) => {
        const el = $('tab' + k.charAt(0).toUpperCase() + k.slice(1));
        if (el) el.hidden = tab !== k;
      });
      // 顶部标题跟随当前标签，避免一直显示「学风擂台」
      const T = {
        study: ['学风擂台', '每周随机匹配 · 违纪少者胜 · 胜者 +' +
          ((state.data && state.data.points) || 5) + ' 分 / 双赢各 +' +
          ((state.data && state.data.bothPoints) || 3) + ' 分'],
        quiz: ['每日竞猜', '每天最多两题 · 每人选一题 · 投入 ' + ((state.quiz && state.quiz.cost) || 3) +
          ' 分 · 答对平分奖池 · ' + ((state.quiz && state.quiz.settleHour) || 18) + ':00 揭晓'],
        quest: ['任务挑战', '悬赏挑战 · 成功翻倍 · 有机会金色传说 3/5 倍'],
        other: ['其他擂台', '学业 / 宿舍 / 纪律擂台搭建中']
      };
      const t = T[tab] || T.study;
      $('arTitle').textContent = t[0];
      $('arSub').textContent = t[1];
      if (tab === 'quiz') loadQuiz();
      if (tab === 'quest') loadQuest();
    });
  });
  $('arRefresh').addEventListener('click', () => {
    load();
    if (!$('tabQuiz').hidden) loadQuiz();
  });
  load();
  loadQuiz();
  setInterval(load, 60 * 1000); // 擂台比分每分钟自动刷新
  setInterval(() => { if ($('tabQuiz') && !$('tabQuiz').hidden) loadQuiz(); }, 60 * 1000);
})();
