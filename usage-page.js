/* =====================================================================
   usage-page.js —— 「账号使用情况」管理页（物理端 / 导师端共用）
   =====================================================================
   仅管理员可见。页面自身完全自包含：自带样式、自带弹窗、自带心跳。
   宿主页面（两个 HTML）只需做两件事：
     1) <script src="/usage-page.js"></script>
     2) 登录后调用 startUsageHeartbeat()；管理员导航点击时调用 renderUsageStats(main)

   统计口径与后端 usagecore.js 保持一致，页面上「口径说明」可折叠查看。
   ===================================================================== */
(function () {
  'use strict';

  /* ---------------------------------------------------------------- 适配器 */
  // 允许宿主注入自己的 toast / esc，未注入时使用自带实现，保证独立可用
  function notify(msg, type) {
    try {
      if (window.USAGE_ADAPTER && window.USAGE_ADAPTER.toast) {
        window.USAGE_ADAPTER.toast(msg, type || 'info');
        return;
      }
    } catch (e) {}
    try {
      let el = document.getElementById('us-toast');
      if (!el) {
        el = document.createElement('div');
        el.id = 'us-toast';
        el.style.cssText = 'position:fixed;left:50%;bottom:32px;transform:translateX(-50%);z-index:99999;padding:10px 18px;border-radius:10px;background:#1f2937;color:#fff;font-size:13px;box-shadow:0 8px 24px rgba(0,0,0,.25);opacity:0;transition:opacity .25s';
        document.body.appendChild(el);
      }
      el.textContent = msg;
      el.style.opacity = '1';
      clearTimeout(el._t);
      el._t = setTimeout(() => { el.style.opacity = '0'; }, 2200);
    } catch (e) {}
  }
  function esc(s) {
    try {
      if (window.USAGE_ADAPTER && window.USAGE_ADAPTER.esc) return window.USAGE_ADAPTER.esc(s);
    } catch (e) {}
    return String(s == null ? '' : s).replace(/[&<>"']/g, c =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  /* ---------------------------------------------------------------- 格式化 */
  function fmtTime(ts) {
    if (!ts) return '—';
    const d = new Date(ts);
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function fmtDateShort(s) {
    return String(s || '').slice(5);   // MM-DD
  }
  function fmtDuration(ms) {
    const v = Number(ms) || 0;
    if (v <= 0) return '0 分钟';
    const h = Math.floor(v / 3600000), m = Math.floor((v % 3600000) / 60000);
    if (h > 0) return `${h} 小时 ${m} 分`;
    if (m > 0) return `${m} 分钟`;
    return `${Math.floor(v / 1000)} 秒`;
  }
  function fmtKB(b) {
    const v = Number(b) || 0;
    if (Math.abs(v) >= 1024 * 1024) return (v / 1024 / 1024).toFixed(2) + ' MB';
    return (v / 1024).toFixed(1) + ' KB';
  }
  function fmtNum(n) { return (Number(n) || 0).toLocaleString('zh-CN'); }

  const ROLE_CN = { admin: '管理员', subject: '学科教师', mentor: '导师', family: '家长', discipline: '学风建设', unknown: '未知' };

  /* ---------------------------------------------------------------- 样式 */
  const CSS_ID = 'usage-page-style';
  function ensureStyle() {
    if (document.getElementById(CSS_ID)) return;
    const st = document.createElement('style');
    st.id = CSS_ID;
    st.textContent = `
.us-wrap{padding:0}
.us-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-bottom:14px}
.us-card{background:var(--card,#fff);border:1px solid var(--border,#e6e9f2);border-radius:var(--radius,12px);padding:12px 14px;box-shadow:var(--shadow-sm,0 1px 2px rgba(16,24,40,.05))}
.us-card .k{font-size:12px;color:var(--text-3,#9ca3af);margin-bottom:6px}
.us-card .v{font-size:20px;font-weight:700;color:var(--text,#1f2937);line-height:1.2}
.us-card .s{font-size:11px;color:var(--text-3,#9ca3af);margin-top:4px}
.us-bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;background:var(--card,#fff);border:1px solid var(--border,#e6e9f2);border-radius:var(--radius,12px);padding:10px 12px;margin-bottom:12px}
.us-bar label{font-size:12px;color:var(--text-2,#6b7280);margin-right:2px}
.us-inp,.us-sel{height:32px;border:1px solid var(--border,#e6e9f2);border-radius:8px;padding:0 8px;font-size:13px;background:var(--card,#fff);color:var(--text,#1f2937);outline:none}
.us-inp:focus,.us-sel:focus{border-color:var(--primary,#2e5bff)}
.us-btn{height:32px;padding:0 12px;border-radius:8px;border:1px solid var(--border,#e6e9f2);background:var(--card,#fff);color:var(--text,#1f2937);font-size:13px;cursor:pointer;display:inline-flex;align-items:center;gap:4px}
.us-btn:hover{border-color:var(--primary,#2e5bff);color:var(--primary,#2e5bff)}
.us-btn.primary{background:var(--primary,#2e5bff);color:#fff;border-color:var(--primary,#2e5bff)}
.us-btn.primary:hover{filter:brightness(1.05);color:#fff}
.us-btn:disabled{opacity:.5;cursor:not-allowed}
.us-tblwrap{background:var(--card,#fff);border:1px solid var(--border,#e6e9f2);border-radius:var(--radius,12px);overflow:auto}
.us-tbl{width:100%;border-collapse:collapse;font-size:13px;white-space:nowrap}
.us-tbl th{position:sticky;top:0;background:#fafbfd;z-index:2;text-align:left;padding:9px 10px;font-weight:600;color:var(--text-2,#6b7280);border-bottom:1px solid var(--border,#e6e9f2);cursor:pointer;user-select:none;font-size:12px}
.us-tbl th:hover{color:var(--primary,#2e5bff)}
.us-tbl th .ar{opacity:.45;font-size:10px}
.us-tbl th.act{color:var(--primary,#2e5bff)}
.us-tbl th.act .ar{opacity:1}
.us-tbl td{padding:8px 10px;border-bottom:1px solid var(--border-light,#f2f4fa);color:var(--text,#1f2937)}
.us-tbl tr:hover td{background:#fafbfd}
.us-tbl td.num{text-align:right;font-variant-numeric:tabular-nums}
.us-nm{font-weight:600}
.us-sub{font-size:11px;color:var(--text-3,#9ca3af)}
.us-tag{display:inline-block;padding:1px 7px;border-radius:20px;font-size:11px;font-weight:600}
.us-tag.r-admin{background:#fdeaea;color:#dc2626}
.us-tag.r-subject{background:#e8edff;color:#2e5bff}
.us-tag.r-mentor{background:#f0e8ff;color:#7c3aed}
.us-tag.r-family{background:#e7f6ec;color:#16a34a}
.us-tag.r-discipline{background:#fdf3e3;color:#d97706}
.us-dot{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:5px;vertical-align:middle}
.us-dot.on{background:#16a34a;box-shadow:0 0 0 3px rgba(22,163,74,.15)}
.us-dot.off{background:#d1d5db}
.us-link{color:var(--primary,#2e5bff);cursor:pointer;text-decoration:none;border:none;background:none;padding:0;font-size:13px}
.us-link:hover{text-decoration:underline}
.us-foot{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:10px 12px;border-top:1px solid var(--border,#e6e9f2);flex-wrap:wrap;font-size:12px;color:var(--text-2,#6b7280)}
.us-mask{position:fixed;inset:0;background:rgba(15,23,42,.5);z-index:9998;display:flex;align-items:flex-start;justify-content:center;padding:28px 16px;overflow:auto}
.us-modal{background:var(--card,#fff);border-radius:var(--radius,12px);width:min(1080px,100%);box-shadow:var(--shadow-lg,0 8px 30px rgba(16,24,40,.12))}
.us-mhead{display:flex;align-items:center;gap:10px;padding:14px 16px;border-bottom:1px solid var(--border,#e6e9f2)}
.us-mhead .t{font-size:15px;font-weight:700;flex:1}
.us-mbody{padding:14px 16px;max-height:calc(100vh - 190px);overflow:auto}
.us-close{border:none;background:none;font-size:20px;line-height:1;cursor:pointer;color:var(--text-3,#9ca3af)}
.us-close:hover{color:var(--danger,#dc2626)}
.us-sec{font-size:13px;font-weight:700;margin:16px 0 8px;color:var(--text,#1f2937)}
.us-chart{background:var(--card,#fff);border:1px solid var(--border,#e6e9f2);border-radius:var(--radius,12px);padding:12px 14px 10px}
.us-c-top{font-size:11px;color:var(--text-3,#9ca3af);margin-bottom:8px;display:flex;justify-content:space-between}
.us-c-body{display:flex;align-items:flex-end;gap:2px;height:120px;border-bottom:1px solid var(--border-light,#f2f4fa)}
.us-c-col{flex:1 1 0;min-width:2px;height:100%;display:flex;align-items:flex-end;cursor:default}
.us-c-fill{width:100%;background:var(--primary,#2e5bff);border-radius:3px 3px 0 0;opacity:.85;min-height:0}
.us-c-col:hover .us-c-fill{opacity:1}
.us-c-x{display:flex;gap:2px;margin-top:5px}
.us-c-x span{flex:1 1 0;min-width:2px;text-align:center;font-size:10px;color:var(--text-3,#9ca3af);overflow:hidden}
.us-c-y{font-size:10px;color:var(--text-3,#9ca3af)}
.us-empty{padding:40px 0;text-align:center;color:var(--text-3,#9ca3af);font-size:13px}
.us-load{padding:40px 0;text-align:center;color:var(--text-3,#9ca3af);font-size:13px}
.us-tip{background:var(--primary-light,#e8edff);border:1px solid var(--border,#e6e9f2);border-radius:var(--radius,12px);padding:10px 12px;font-size:12px;color:var(--text-2,#6b7280);margin-bottom:12px;line-height:1.8}
.us-tip b{color:var(--text,#1f2937)}
details.us-det{margin-bottom:12px}
details.us-det>summary{cursor:pointer;font-size:13px;color:var(--primary,#2e5bff);padding:6px 0;user-select:none}
.us-kv{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px}
.us-kv .i{background:#fafbfd;border:1px solid var(--border-light,#f2f4fa);border-radius:8px;padding:8px 10px}
.us-kv .i .k{font-size:11px;color:var(--text-3,#9ca3af)}
.us-kv .i .v{font-size:15px;font-weight:700;margin-top:2px}
.us-spin{display:inline-block;width:12px;height:12px;border:2px solid var(--border,#e6e9f2);border-top-color:var(--primary,#2e5bff);border-radius:50%;animation:us-spin .7s linear infinite;vertical-align:-2px;margin-right:6px}
@keyframes us-spin{to{transform:rotate(360deg)}}
`;
    document.head.appendChild(st);
  }

  /* ---------------------------------------------------------------- 列定义 */
  const COLS = [
    { k: 'id', t: '账号', cls: '', f: r => `<div class="us-nm">${esc(r.label)}</div><div class="us-sub">${esc(r.id)}</div>`, sortable: true },
    { k: 'role', t: '角色', cls: '', f: r => `<span class="us-tag r-${esc(r.role)}">${esc(ROLE_CN[r.role] || r.role)}</span>`, sortable: true },
    { k: 'online', t: '状态', cls: '', f: r => `<span class="us-dot ${r.online ? 'on' : 'off'}"></span>${r.online ? '在线' : '离线'}`, sortable: true },
    { k: 'firstLogin', t: '首次登录', cls: '', f: r => `<span style="font-size:12px">${fmtTime(r.firstLogin)}</span>`, sortable: true },
    { k: 'lastLogin', t: '最近登录', cls: '', f: r => `<span style="font-size:12px">${fmtTime(r.lastLogin)}</span>`, sortable: true },
    { k: 'logins', t: '登录次数', cls: 'num', f: r => fmtNum(r.logins), sortable: true },
    { k: 'fails', t: '登录失败', cls: 'num', f: r => `<span style="color:${r.fails > 0 ? '#dc2626' : 'inherit'}">${fmtNum(r.fails)}</span>`, sortable: true },
    { k: 'activeDays', t: '活跃天数', cls: 'num', f: r => fmtNum(r.activeDays), sortable: true },
    { k: 'onlineMs', t: '累计在线', cls: 'num', f: r => fmtDuration(r.onlineMs), sortable: true },
    { k: 'submits', t: '提交条数', cls: 'num', f: r => fmtNum(r.submits), sortable: true },
    { k: 'inputChars', t: '输入字数', cls: 'num', f: r => fmtNum(r.inputChars), sortable: true },
    { k: 'records', t: '记录数', cls: 'num', f: r => fmtNum(r.records), sortable: true },
    { k: 'bytes', t: '存储净增', cls: 'num', f: r => (r.bytes >= 0 ? '+' : '') + fmtKB(r.bytes), sortable: true },
    { k: 'storageBytes', t: '当前占用', cls: 'num', f: r => fmtKB(r.storageBytes), sortable: true },
    { k: 'aiCalls', t: 'AI调用', cls: 'num', f: r => fmtNum(r.aiCalls), sortable: true },
    { k: 'mails', t: '站内信', cls: 'num', f: r => fmtNum(r.mails), sortable: true },
    { k: '_op', t: '操作', cls: '', f: r => `<button class="us-link" data-detail="${esc(r.id)}">明细</button>`, sortable: false }
  ];
  const TREND_METRICS = [
    { k: 'logins', t: '登录次数' },
    { k: 'onlineMs', t: '在线时长' },
    { k: 'submits', t: '提交条数' },
    { k: 'inputChars', t: '输入字数' },
    { k: 'records', t: '记录数' }
  ];

  /* ---------------------------------------------------------------- 状态 */
  const S = {
    range: '30d', from: '', to: '', role: '', q: '',
    sort: 'logins', order: 'desc', page: 1, size: 20,
    metric: 'logins',
    data: null, loading: false
  };

  function query(params) {
    const p = new URLSearchParams();
    Object.keys(params).forEach(k => {
      const v = params[k];
      if (v !== '' && v !== null && v !== undefined) p.set(k, v);
    });
    return p.toString();
  }
  async function api(path) {
    const r = await fetch(path, { cache: 'no-store' });
    if (r.status === 401) { notify('登录已失效，请重新登录', 'error'); return null; }
    if (r.status === 403) { notify('仅管理员可查看账号使用情况', 'error'); return null; }
    const j = await r.json().catch(() => null);
    if (!j) { notify('服务端返回异常', 'error'); return null; }
    if (!j.ok) { notify(j.error || '请求失败', 'error'); return null; }
    return j;
  }

  /* ---------------------------------------------------------------- 趋势图 */
  // 用 DOM 柱状图而非 SVG：宽度自适应宿主容器，不会像 SVG 那样被拉伸变形
  function chartHtml(trend, metric) {
    if (!Array.isArray(trend) || !trend.length) {
      return '<div class="us-empty">所选时间范围内暂无数据</div>';
    }
    const isDur = metric === 'onlineMs';
    const vals = trend.map(d => Number(d[metric]) || 0);
    const max = Math.max.apply(null, vals.concat([1]));
    const n = trend.length;
    let cols = '', labs = '';
    const step = Math.max(1, Math.ceil(n / 10));
    for (let i = 0; i < n; i++) {
      const v = vals[i];
      const h = v > 0 ? Math.max(3, Math.round(100 * v / max)) : 0;
      const tip = `${esc(trend[i].date)}：${isDur ? fmtDuration(v) : fmtNum(v)}`;
      cols += `<div class="us-c-col" title="${tip}"><div class="us-c-fill" style="height:${h}%"></div></div>`;
      labs += `<span>${(i % step === 0 || i === n - 1) ? esc(fmtDateShort(trend[i].date)) : ''}</span>`;
    }
    const mt = TREND_METRICS.filter(m => m.k === metric)[0];
    return `<div class="us-chart">
      <div class="us-c-top">
        <span>共 ${n} 天 · 有数据的峰值 ${isDur ? fmtDuration(max) : fmtNum(max)}</span>
        <span class="us-c-y">${esc(mt ? mt.t : metric)}</span>
      </div>
      <div class="us-c-body">${cols}</div>
      <div class="us-c-x">${labs}</div>
    </div>`;
  }

  /* ---------------------------------------------------------------- 主页面 */
  function renderUsageStats(host) {
    ensureStyle();
    const main = typeof host === 'string' ? document.getElementById(host) : host;
    if (!main) return;
    main.innerHTML = `<div class="us-wrap" id="us-root">
      <div class="us-load"><span class="us-spin"></span>正在加载账号使用情况…</div>
    </div>`;
    const root = main.querySelector('#us-root');
    draw();
    load();

    function draw() {
      const d = S.data;
      root.innerHTML = `
        ${toolbarHtml()}
        ${d ? cardsHtml(d.summary) : ''}
        ${chartBlockHtml(d)}
        <div class="us-tblwrap">${tableHtml(d)}</div>
        ${tipHtml()}
      `;
      bind();
    }

    function toolbarHtml() {
      const showCustom = S.range === 'custom';
      return `<div class="us-bar">
        <label>时间范围</label>
        <select class="us-sel" id="us-range">
          <option value="today"${S.range === 'today' ? ' selected' : ''}>今日</option>
          <option value="week"${S.range === 'week' ? ' selected' : ''}>本周</option>
          <option value="month"${S.range === 'month' ? ' selected' : ''}>本月</option>
          <option value="7d"${S.range === '7d' ? ' selected' : ''}>近 7 天</option>
          <option value="30d"${S.range === '30d' ? ' selected' : ''}>近 30 天</option>
          <option value="all"${S.range === 'all' ? ' selected' : ''}>全部时间</option>
          <option value="custom"${S.range === 'custom' ? ' selected' : ''}>自定义…</option>
        </select>
        <span id="us-custom" style="display:${showCustom ? 'inline-flex' : 'none'};gap:6px;align-items:center">
          <input class="us-inp" type="date" id="us-from" value="${esc(S.from)}">
          <span style="color:var(--text-3)">至</span>
          <input class="us-inp" type="date" id="us-to" value="${esc(S.to)}">
        </span>
        <label style="margin-left:6px">角色</label>
        <select class="us-sel" id="us-role">
          <option value="">全部</option>
          ${Object.keys(ROLE_CN).map(r => `<option value="${r}"${S.role === r ? ' selected' : ''}>${ROLE_CN[r]}</option>`).join('')}
        </select>
        <input class="us-inp" id="us-q" placeholder="账号 ID 或姓名" value="${esc(S.q)}" style="width:160px">
        <button class="us-btn primary" id="us-apply">查询</button>
        <button class="us-btn" id="us-reset">重置</button>
        <span style="flex:1"></span>
        <label>每页</label>
        <select class="us-sel" id="us-size">
          ${[10, 20, 50, 100].map(n => `<option value="${n}"${S.size === n ? ' selected' : ''}>${n}</option>`).join('')}
        </select>
        <button class="us-btn" id="us-refresh">🔄 刷新</button>
        <button class="us-btn" id="us-export">⬇ 导出 CSV</button>
        <button class="us-btn" id="us-audit">🛡 操作留痕</button>
      </div>`;
    }

    function cardsHtml(s) {
      if (!s) return '';
      const items = [
        { k: '账号总数', v: fmtNum(s.accounts), s: `当前在线 ${s.onlineNow}` },
        { k: '登录总次数', v: fmtNum(s.logins), s: `失败 ${fmtNum(s.fails)} 次` },
        { k: '累计在线时长', v: fmtDuration(s.onlineMs), s: `活跃 ${fmtNum(s.activeDays)} 天` },
        { k: '提交条数', v: fmtNum(s.submits), s: `平均 ${s.accounts ? (s.submits / s.accounts).toFixed(1) : 0} 条/账号` },
        { k: '输入字数', v: fmtNum(s.inputChars), s: '含站内信与 AI 提问' },
        { k: '记录数', v: fmtNum(s.records), s: '新增/修改条目' },
        { k: '存储净增', v: (s.bytes >= 0 ? '+' : '') + fmtKB(s.bytes), s: '区间内写入净增量' },
        { k: '数据总占用', v: fmtKB(s.storageBytes), s: `数据文件 ${fmtKB(s.dataFileBytes)}` }
      ];
      return `<div class="us-cards">${items.map(i =>
        `<div class="us-card"><div class="k">${i.k}</div><div class="v">${i.v}</div><div class="s">${esc(i.s)}</div></div>`
      ).join('')}</div>`;
    }

    function chartBlockHtml(d) {
      const metricSel = TREND_METRICS.map(m =>
        `<option value="${m.k}"${S.metric === m.k ? ' selected' : ''}>${m.t}</option>`).join('');
      return `<div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">
        <div class="us-sec" style="margin:0">📈 使用趋势</div>
        <span class="us-sub">${d ? `（${esc(d.range.label)}）` : ''}</span>
        <span style="flex:1"></span>
        <label class="us-sub">指标</label>
        <select class="us-sel" id="us-metric">${metricSel}</select>
      </div>
      ${d ? chartHtml(d.trend, S.metric) : '<div class="us-load"><span class="us-spin"></span>加载中…</div>'}`;
    }

    function tableHtml(d) {
      if (!d) return '<div class="us-load"><span class="us-spin"></span>加载中…</div>';
      if (!d.rows.length) return '<div class="us-empty">没有符合条件的账号</div>';
      const th = COLS.map(c => {
        const act = c.sortable && S.sort === c.k;
        const ar = act ? (S.order === 'asc' ? '▲' : '▼') : '⇅';
        return `<th class="${act ? 'act' : ''}" data-sort="${c.sortable ? c.k : ''}">${c.t}${c.sortable ? ` <span class="ar">${ar}</span>` : ''}</th>`;
      }).join('');
      const tb = d.rows.map(r =>
        `<tr>${COLS.map(c => `<td class="${c.cls || ''}">${c.f(r)}</td>`).join('')}</tr>`
      ).join('');
      return `<table class="us-tbl"><thead><tr>${th}</tr></thead><tbody>${tb}</tbody></table>
        <div class="us-foot">
          <div>共 ${fmtNum(d.total)} 个账号 · 第 ${d.page}/${d.totalPages} 页 · 耗时 ${d.costMs} ms</div>
          <div style="display:flex;gap:6px;align-items:center">
            <button class="us-btn" data-page="1" ${d.page <= 1 ? 'disabled' : ''}>首页</button>
            <button class="us-btn" data-page="${d.page - 1}" ${d.page <= 1 ? 'disabled' : ''}>上一页</button>
            <span style="padding:0 6px">${d.page} / ${d.totalPages}</span>
            <button class="us-btn" data-page="${d.page + 1}" ${d.page >= d.totalPages ? 'disabled' : ''}>下一页</button>
            <button class="us-btn" data-page="${d.totalPages}" ${d.page >= d.totalPages ? 'disabled' : ''}>末页</button>
          </div>
        </div>`;
    }

    function tipHtml() {
      return `<details class="us-det">
        <summary>📖 统计口径说明（点击展开）</summary>
        <div class="us-tip" style="margin-top:6px">
          <b>登录次数</b>：账号在所选区间内登录成功的次数（登录失败单独统计）。<br>
          <b>首次 / 最近登录</b>：服务端签发会话的时间（东八区）。<br>
          <b>累计在线时长</b>：页面每 60 秒向服务端发送一次心跳，服务端累加两次心跳间隔；单次间隔上限 150 秒，会话超过 10 分钟无心跳即判定结束。
          该指标表示「页面打开且联网存活的时长」，不是后台驻留时长。<br>
          <b>活跃天数</b>：区间内产生登录或提交的日期数量。<br>
          <b>提交条数</b>：成功写入数据的接口调用次数，含学科/导师/公共数据保存、站内信发送、AI 提问与 AI 代操作。<br>
          <b>输入字数</b>：每次写库时，与上一版本相比「新增或发生变化」的文本字段字符数合计；站内信与 AI 提问按实际输入字数计入。<br>
          <b>记录数</b>：每次写库时「新增或修改」的条目数（数组按位置比对、对象按键比对，容器内不再重复计数）。<br>
          <b>存储净增</b>：写库前后目标数据文件的体积差值，删除数据时可能为负。<br>
          <b>当前占用</b>：学科教师＝本学科数据文件；管理员＝公共＋消息＋导师数据；导师＝其名下（teacher 字段归属）的记录；家长/德育只读账号不计。<br>
          <b>敏感信息</b>：本页不展示任何密码；登录来源 IP 统一脱敏为前两段，会话令牌不予展示。
        </div>
      </details>`;
    }

    function bind() {
      const $ = id => root.querySelector('#' + id);
      const rng = $('us-range');
      if (rng) rng.addEventListener('change', () => {
        S.range = rng.value;
        draw();
      });
      const role = $('us-role');
      if (role) role.addEventListener('change', () => { S.role = role.value; S.page = 1; load(); });
      const size = $('us-size');
      if (size) size.addEventListener('change', () => { S.size = parseInt(size.value, 10) || 20; S.page = 1; load(); });
      const met = $('us-metric');
      if (met) met.addEventListener('change', () => { S.metric = met.value; draw(); });
      const apply = $('us-apply');
      if (apply) apply.addEventListener('click', () => {
        S.q = ($('us-q').value || '').trim();
        if (S.range === 'custom') { S.from = $('us-from').value; S.to = $('us-to').value; }
        S.page = 1; load();
      });
      const qi = $('us-q');
      if (qi) qi.addEventListener('keydown', e => { if (e.key === 'Enter') apply && apply.click(); });
      const reset = $('us-reset');
      if (reset) reset.addEventListener('click', () => {
        S.range = '30d'; S.from = ''; S.to = ''; S.role = ''; S.q = ''; S.sort = 'logins'; S.order = 'desc'; S.page = 1;
        load();
      });
      const refresh = $('us-refresh');
      if (refresh) refresh.addEventListener('click', () => load());
      const exp = $('us-export');
      if (exp) exp.addEventListener('click', () => {
        const q = query({ range: S.range, from: S.range === 'custom' ? S.from : '', to: S.range === 'custom' ? S.to : '', role: S.role, q: S.q, sort: S.sort, order: S.order });
        window.location.href = '/api/admin/usage/export?' + q;
        notify('已开始导出', 'success');
      });
      const aud = $('us-audit');
      if (aud) aud.addEventListener('click', () => openAuditLog());
      // 表头排序
      root.querySelectorAll('th[data-sort]').forEach(th => {
        const k = th.getAttribute('data-sort');
        if (!k) return;
        th.addEventListener('click', () => {
          if (S.sort === k) S.order = S.order === 'asc' ? 'desc' : 'asc';
          else { S.sort = k; S.order = 'desc'; }
          S.page = 1; load();
        });
      });
      // 分页
      root.querySelectorAll('button[data-page]').forEach(b => {
        b.addEventListener('click', () => {
          const p = parseInt(b.getAttribute('data-page'), 10);
          if (!p || p === S.page) return;
          S.page = p; load();
        });
      });
      // 下钻
      root.querySelectorAll('button[data-detail]').forEach(b => {
        b.addEventListener('click', () => openDetail(b.getAttribute('data-detail')));
      });
    }

    async function load() {
      if (S.loading) return;
      S.loading = true;
      const q = query({
        range: S.range, from: S.range === 'custom' ? S.from : '', to: S.range === 'custom' ? S.to : '',
        role: S.role, q: S.q, sort: S.sort, order: S.order, page: S.page, size: S.size
      });
      const j = await api('/api/admin/usage/overview?' + q);
      S.loading = false;
      if (j) { S.data = j; draw(); }
      else if (!S.data) {
        root.innerHTML = '<div class="us-empty">数据加载失败，请确认已以管理员身份登录</div>';
      }
    }

    /* ---------------------------------------------------- 明细弹窗 */
    async function openDetail(account) {
      const q = query({
        account: account, range: S.range,
        from: S.range === 'custom' ? S.from : '', to: S.range === 'custom' ? S.to : '',
        page: 1, size: 50
      });
      const j = await api('/api/admin/usage/detail?' + q);
      if (!j) return;
      const det = { j: j, evPage: 1 };
      const mask = document.createElement('div');
      mask.className = 'us-mask';
      const close = () => { mask.remove(); document.removeEventListener('keydown', onKey); };
      const onKey = e => { if (e.key === 'Escape') close(); };
      document.addEventListener('keydown', onKey);
      mask.addEventListener('click', e => { if (e.target === mask) close(); });
      document.body.appendChild(mask);

      function bodyHtml() {
        const a = j.account || {};
        const st = j.stat || {};
        const kv = [
          { k: '角色', v: esc(ROLE_CN[a.role] || a.role) },
          { k: '首次登录', v: fmtTime(a.firstLogin) },
          { k: '最近登录', v: fmtTime(a.lastLogin) },
          { k: '最近来源 IP', v: esc(a.lastIp || '—') },
          { k: '登录次数', v: fmtNum(st.logins) + ' 次' },
          { k: '登录失败', v: fmtNum(st.fails) + ' 次' },
          { k: '活跃天数', v: fmtNum(st.activeDays) + ' 天' },
          { k: '累计在线', v: fmtDuration(st.onlineMs) },
          { k: '提交条数', v: fmtNum(st.submits) },
          { k: '输入字数', v: fmtNum(st.inputChars) },
          { k: '记录数', v: fmtNum(st.records) },
          { k: '存储净增', v: (st.bytes >= 0 ? '+' : '') + fmtKB(st.bytes) },
          { k: '当前占用', v: fmtKB(a.storageBytes) },
          { k: 'AI 调用', v: fmtNum(st.aiCalls) + ' 次' },
          { k: '站内信', v: fmtNum(st.mails) + ' 封' }
        ];
        const typeCn = {
          LOGIN: '登录', LOGIN_FAIL: '登录失败', SAVE: '数据保存', MAIL: '站内信',
          AI: 'AI 对话', AI_ACT: 'AI 代操作', ADMIN_ADD_STUDENTS: '批量添加学生', ADMIN_REMOVE_STUDENTS: '批量删除学生'
        };
        const evRows = (j.events && j.events.list || []).map(e => `
          <tr>
            <td style="font-size:12px">${fmtTime(e.t)}</td>
            <td><span class="us-tag r-subject">${esc(typeCn[e.type] || e.type)}</span></td>
            <td>${esc(e.detail || '')}</td>
            <td class="num">${e.chars ? fmtNum(e.chars) : '—'}</td>
            <td class="num">${e.records ? fmtNum(e.records) : '—'}</td>
            <td class="num">${e.bytes ? ((e.bytes >= 0 ? '+' : '') + fmtKB(e.bytes)) : '—'}</td>
          </tr>`).join('');
        const sesRows = (j.sessions && j.sessions.list || []).map(s => `
          <tr>
            <td style="font-size:12px">${fmtTime(s.start)}</td>
            <td style="font-size:12px">${fmtTime(s.end)}</td>
            <td>${fmtDuration(s.onlineMs)}</td>
            <td class="num">${fmtNum(s.beats)}</td>
            <td class="num">${fmtNum(s.submits)}</td>
            <td>${s.reason === 'logout' ? '主动退出' : (s.reason === 'idle' ? '超时离线' : esc(s.reason))}</td>
          </tr>`).join('');
        const typePie = Object.keys(j.byType || {}).length
          ? Object.entries(j.byType).map(([t, n]) => `<span class="us-tag r-subject" style="margin-right:6px">${esc(typeCn[t] || t)} ${n}</span>`).join('')
          : '<span class="us-sub">无</span>';
        return `
          <div class="us-kv">${kv.map(i => `<div class="i"><div class="k">${i.k}</div><div class="v">${i.v}</div></div>`).join('')}</div>
          <div class="us-sec">📈 按天明细（${esc(j.range.label)}）</div>
          ${chartHtml(j.daily, 'logins')}
          <div class="us-sec">🧩 操作构成</div>
          <div>${typePie}</div>
          <div class="us-sec">🧾 使用明细流水（最近 ${(j.events && j.events.list || []).length} 条，共 ${(j.events || {}).total || 0} 条）</div>
          <div style="overflow:auto;border:1px solid var(--border,#e6e9f2);border-radius:8px">
            <table class="us-tbl"><thead><tr>
              <th>时间</th><th>类型</th><th>说明</th><th style="text-align:right">字数</th><th style="text-align:right">记录</th><th style="text-align:right">存储</th>
            </tr></thead><tbody>${evRows || '<tr><td colspan="6" style="text-align:center;color:var(--text-3)">暂无记录</td></tr>'}</tbody></table>
          </div>
          <div class="us-sec">🕒 历史会话（最近 ${(j.sessions && j.sessions.list || []).length} 次）</div>
          <div style="overflow:auto;border:1px solid var(--border,#e6e9f2);border-radius:8px">
            <table class="us-tbl"><thead><tr>
              <th>开始</th><th>结束</th><th>在线时长</th><th style="text-align:right">心跳</th><th style="text-align:right">提交</th><th>结束方式</th>
            </tr></thead><tbody>${sesRows || '<tr><td colspan="6" style="text-align:center;color:var(--text-3)">暂无记录</td></tr>'}</tbody></table>
          </div>`;
      }
      mask.innerHTML = `
        <div class="us-modal">
          <div class="us-mhead">
            <div class="t">👤 ${esc(j.account && j.account.label)} <span class="us-sub">账号 ${esc(account)}</span></div>
            <button class="us-btn" id="us-d-export">⬇ 导出该账号</button>
            <button class="us-close" id="us-d-close">×</button>
          </div>
          <div class="us-mbody">${bodyHtml()}</div>
        </div>`;
      mask.querySelector('#us-d-close').addEventListener('click', close);
      mask.querySelector('#us-d-export').addEventListener('click', () => {
        window.location.href = '/api/admin/usage/export?' + query({
          range: S.range, from: S.range === 'custom' ? S.from : '', to: S.range === 'custom' ? S.to : '',
          q: account, sort: 'logins', order: 'desc'
        });
      });
      void det;
    }

    /* ---------------------------------------------------- 管理员操作留痕 */
    async function openAuditLog() {
      const j = await api('/api/admin/usage/adminlog?page=1&size=100');
      if (!j) return;
      const opCn = {
        VIEW_USAGE: '查看账号统计', VIEW_USAGE_DETAIL: '查看账号明细', EXPORT_USAGE: '导出统计',
        ADD_STUDENTS: '批量添加学生', REMOVE_STUDENTS: '批量删除学生'
      };
      const rows = (j.log.list || []).map(l => `
        <tr>
          <td style="font-size:12px">${fmtTime(l.t)}</td>
          <td>${esc(l.account)}</td>
          <td><span class="us-tag r-admin">${esc(opCn[l.op] || l.op)}</span></td>
          <td>${esc(l.detail || '')}</td>
        </tr>`).join('');
      const mask = document.createElement('div');
      mask.className = 'us-mask';
      mask.innerHTML = `
        <div class="us-modal" style="width:min(760px,100%)">
          <div class="us-mhead">
            <div class="t">🛡 管理员操作留痕 <span class="us-sub">共 ${j.log.total} 条</span></div>
            <button class="us-close" id="us-a-close">×</button>
          </div>
          <div class="us-mbody">
            <div class="us-tip">管理员对「账号使用情况」的每次查看、下钻与导出，以及批量增删学生等高危操作，都会自动留痕（含操作人、时间、操作内容），最多保留 2000 条。</div>
            <table class="us-tbl"><thead><tr><th>时间</th><th>操作人</th><th>操作</th><th>详情</th></tr></thead>
            <tbody>${rows || '<tr><td colspan="4" style="text-align:center;color:var(--text-3)">暂无记录</td></tr>'}</tbody></table>
          </div>
        </div>`;
      document.body.appendChild(mask);
      const close = () => mask.remove();
      mask.querySelector('#us-a-close').addEventListener('click', close);
      mask.addEventListener('click', e => { if (e.target === mask) close(); });
    }
  }

  /* ---------------------------------------------------------------- 心跳 */
  let _hbTimer = null;
  function startUsageHeartbeat() {
    if (_hbTimer) return;
    const tick = () => {
      if (document.hidden) return;
      fetch('/api/usage/heartbeat', { cache: 'no-store' }).catch(() => { /* 离线时静默 */ });
    };
    setTimeout(tick, 3000);                       // 登录后先补一拍
    _hbTimer = setInterval(tick, 60000);          // 之后每分钟一次
    document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
  }
  function stopUsageHeartbeat() {
    if (_hbTimer) { clearInterval(_hbTimer); _hbTimer = null; }
  }

  window.renderUsageStats = renderUsageStats;
  window.startUsageHeartbeat = startUsageHeartbeat;
  window.stopUsageHeartbeat = stopUsageHeartbeat;
})();
