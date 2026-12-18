'use strict';
/**
 * 首次启动时初始化数据库
 * 使用三个虚构测试学生。
 * 正式使用可在教师端「账号管理」中增删学生，或直接编辑 data/db.json
 */

const crypto = require('crypto');

const SALT = crypto.randomBytes(16).toString('hex');
const hash = (pw) => crypto.scryptSync(String(pw), SALT, 32).toString('hex');

const CLASS_NAME = '测试班';
const DEFAULT_PASSWORD = require('../lib/local-secrets')('student');

/** 虚构测试教师，密码使用本地随机生成的 teacher 口令。 */
const TEACHERS = ['测试教师'];

/** 学生端统一账号（全班共用一个入口，进入后点姓名选择自己的商城） */
const STUDENT_ACCESS = { username: '20271010', password: DEFAULT_PASSWORD };

/**
 * 名单：姓名 + 选科（语文、数学、外语为必考，后三科为选考；样例人员选科未填全）
 * 学号按名单顺序生成 2026001 ~ 2026026
 */
const ROSTER = [
  { name: '测试学生甲', subjects: ['语文','数学','英语','物理','化学','生物'], combo: '物化生', lang: '英语' },
  { name: '测试学生乙', subjects: ['语文','数学','英语','物理','化学','生物'], combo: '物化生', lang: '英语' },
  { name: '测试学生丙', subjects: ['语文','数学','英语','历史','政治','地理'], combo: '历政地', lang: '英语' }
];

const ADD_PRESETS = [
  { id: 'a_all_day', name: '全天无违纪', points: 10, cat: '日常表现', exemptCap: false },
  { id: 'a_homework', name: '作业按时保质完成', points: 10, cat: '学习常规', exemptCap: false },
  { id: 'a_class', name: '课堂纪律与笔记达标', points: 10, cat: '课堂表现', exemptCap: false },
  { id: 'a_interact', name: '课堂主动举手/小组互动', points: 10, cat: '课堂表现', exemptCap: false },
  { id: 'a_answer', name: '主动找老师答疑（1 次）', points: 5, cat: '答疑沟通', exemptCap: true, dailyCap: 20 },
  { id: 'a_mentor', name: '与导师深度沟通（1 次）', points: 10, cat: '答疑沟通', exemptCap: true, weeklyTimes: 2 },
  { id: 'a_parent', name: '家长反馈在家自律进步', points: 50, cat: '家校共育', exemptCap: false },
  { id: 'a_help', name: '帮助同学答疑互助（1 次）', points: 5, cat: '互助表现', exemptCap: false, dailyCap: 10 },
  { id: 'a_labor', name: '参与班级劳动/活动组织', points: 5, cat: '班级贡献', exemptCap: false },
  { id: 'a_labor10', name: '班级劳动表现突出', points: 10, cat: '班级贡献', exemptCap: false },
  { id: 'a_exam', name: '考试/测试明显进步', points: 20, cat: '学业进步', exemptCap: false },
  { id: 'a_extra', name: '额外拓展学习任务', points: 10, cat: '拓展学习', exemptCap: false },
  { id: 'a_dorm', name: '宿舍内务优秀受表扬', points: 10, cat: '宿舍表现', exemptCap: false },
  { id: 'a_rescue', name: '补救任务完成（恢复积分）', points: 10, cat: '补救任务', exemptCap: true },
  { id: 'a_cleanroom', name: '主动打扫教室卫生及整理班级课桌桌面', points: 10, cat: '班级贡献', exemptCap: false }
];

const DEDUCT_PRESETS = [
  { id: 'd_late', name: '迟到/睡觉/吃东西/闲聊', points: -10, cat: '课堂违纪' },
  { id: 'd_absent', name: '旷课、无故缺课', points: -30, cat: '出勤违纪' },
  { id: 'd_homework', name: '单科作业未完成', points: -10, cat: '作业违纪' },
  { id: 'd_plagiarism', name: '抄袭作业（额外追加）', points: -10, cat: '作业违纪' },
  { id: 'd_leave', name: '无故离开教学区域', points: -30, cat: '出勤违纪' },
  { id: 'd_dorm', name: '宿舍内务被通报批评', points: -20, cat: '宿舍违纪' },
  { id: 'd_clean', name: '卫生检查不合格', points: -10, cat: '卫生违纪' },
  { id: 'd_note', name: '课堂笔记未按要求完成', points: -10, cat: '学习常规' },
  { id: 'd_recite', name: '规定背诵任务未完成', points: -30, cat: '学习常规' },
  { id: 'd_task', name: '个人任务清单未完成', points: -30, cat: '学习常规' },
  { id: 'd_conflict', name: '扰乱宿舍秩序/同学冲突', points: -20, cat: '宿舍违纪' },
  { id: 'd_damage', name: '损坏公物（另需照价赔偿）', points: -20, cat: '公物违纪' },
  { id: 'd_lie', name: '撒谎、隐瞒违纪事实', points: -20, cat: '诚信违纪' },
  { id: 'd_unsubmitted', name: '未交作业', points: -10, cat: '作业违纪' },
  { id: 'd_smoke', name: '抽烟', points: -150, cat: '严重违纪' },
  { id: 'd_phone', name: '玩手机', points: -300, cat: '严重违纪' },
  { id: 'd_love', name: '谈恋爱', points: -300, cat: '严重违纪' },
  { id: 'd_fight', name: '打架斗殴', points: -300, cat: '严重违纪' }
];

const CATALOG = [
  {
    id: 'rw_tissue', name: "抽纸一包", cost: 30, icon: '🧻',
        note: "教室/宿舍通用，随时可用", limitType: 'week', limitCount: 1
  },
  {
    id: 'rw_pen', name: "中性笔一套（2 笔 + 2 芯）", cost: 30, icon: '🖊️',
        note: "0.5mm 黑色，可自选品牌", limitType: 'week', limitCount: 1
  },
  {
    id: 'rw_sticky', name: "便利贴 / 索引贴一套", cost: 60, icon: '📌',
        note: "错题标注、书页标记用", limitType: 'week', limitCount: 1
  },
  {
    id: 'rw_snack', name: "小零食一份（面包/饼干/坚果）", cost: 80, icon: '🍞',
        note: "晚自习加餐，老师统一采购", limitType: 'week', limitCount: 2
  },
  {
    id: 'rw_drink', name: "饮料一瓶（牛奶/咖啡/果汁）", cost: 50, icon: '🥤',
        note: "任选，不含功能饮料", limitType: 'week', limitCount: 2
  },
  {
    id: 'rw_cleaning', name: "免一次值日", cost: 100, icon: '🧹',
        note: "免除当天卫生值日，需提前一天报备", limitType: 'week', limitCount: 1
  },
  {
    id: 'rw_smallclass', name: "自习室 / 小教室优先选座", cost: 100, icon: '🏫',
        note: "需提前和老师预约时段，用完自行整理桌椅", limitType: 'week', limitCount: 1
  },
  {
    id: 'rw_noodle', name: "泡面 / 关东煮一份", cost: 100, icon: '🍜',
        note: "晚自习后加餐，老师统一采购", limitType: 'week', limitCount: 2
  },
  {
    id: 'rw_milktea', name: "奶茶一杯", cost: 120, icon: '🧋',
        note: "12 元以内，老师统一采购，不允许点校外外卖", limitType: 'week', limitCount: 1
  },
  {
    id: 'rw_tablet', name: "平板使用 2 小时", cost: 150, icon: '📲',
        note: "查资料/看网课，仅限规定时段，损坏照价赔偿", limitType: 'week', limitCount: 1
  },
  {
    id: 'rw_phone', name: "手机 1 小时使用权", cost: 150, icon: '📱',
        note: "仅限休息时段使用，教学时间禁用", limitType: 'week', limitCount: 1
  },
  {
    id: 'rw_morning', name: "免一次早读（多睡 40 分钟）", cost: 150, icon: '🌅',
        note: "每周最多 1 次，不可连续两天使用", limitType: 'week', limitCount: 1, noConsecutive: true
  },
  {
    id: 'rw_evening', name: "晚修平板使用权（1 次晚修）", cost: 200, icon: '🌙',
        note: "晚修时段查资料/看网课，需提前登记，结束当场交回", limitType: 'month', limitCount: 2
  },
  {
    id: 'rw_grocery', name: "校外代购一次（25 元额度）", cost: 250, icon: '🛒',
        note: "指定物品清单，老师统一代购，不可点外卖", limitType: 'month', limitCount: 1
  },
  {
    id: 'rw_kfc', name: "麦当劳 / 肯德基套餐一份", cost: 300, icon: '🍔',
        note: "30 元以内一份，每月最多 1 次", limitType: 'month', limitCount: 1
  },
  {
    id: 'rw_desklamp', name: "学习台灯一盏（护眼款）", cost: 300, icon: '💡',
        note: "宿舍书桌用，学校统一采购，损坏照价赔偿", limitType: 'month', limitCount: 1
  },
  {
    id: 'rw_weekend', name: "周末免一次周测（下午半天假）", cost: 400, icon: '🏖️',
        note: "每月最多 1 次，需家长知情同意", limitType: 'month', limitCount: 1
  },
  {
    id: 'rw_book', name: "心仪书籍一本（50 元以内）", cost: 500, icon: '📚',
        note: "自行选书，需老师审核内容适宜", limitType: 'month', limitCount: 1
  },
  {
    id: 'rw_boss', name: "王校大奖", cost: 500, icon: '🏆',
        note: "校长特别奖：定制奖状 + 与王校合影/共进午餐 + 50 元书卡，每学期 1 人", limitType: 'month', limitCount: 1
  },
  {
    id: 'rw_kit', name: "高三助学礼包（错题本+荧光笔+耳塞+眼罩+计时器）", cost: 700, icon: '🎁',
        note: "每学期 1 次，开学/期中统一发放", limitType: 'month', limitCount: 1
  }
];;

function dateKey(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function buildSeed() {
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);

  const teachers = TEACHERS.map((name, i) => ({
    id: 't_' + String(i + 1).padStart(2, '0'),
    name,
    username: name,
    passwordHash: hash(require('../lib/local-secrets')('teacher')),
    salt: SALT,
    title: '教师',
    className: CLASS_NAME
  }));

  const students = ROSTER.map((r, i) => {
    const sid = '2026' + String(i + 1).padStart(3, '0');
    return {
      id: 's_' + String(i + 1).padStart(3, '0'),
      sid,
      name: r.name,
      username: sid,
      passwordHash: hash(DEFAULT_PASSWORD),
      salt: SALT,
      className: CLASS_NAME,
      subjects: r.subjects,
      combo: r.combo,
      lang: r.lang,
      base: 100,
      bonus: 0,
      frozen: false,
      createdAt: now.toISOString()
    };
  });

  return {
    meta: {
      version: 2,
      createdAt: now.toISOString(),
      periodMonth: dateKey(now).slice(0, 7),
      disciplineSettledDay: dateKey(yesterday),
      domain: '127.0.0.1',
      school: '',
      className: CLASS_NAME,
      quickEnter: false,
      studentAccess: {
        username: STUDENT_ACCESS.username,
        passwordHash: hash(STUDENT_ACCESS.password),
        salt: SALT
      },
      notice: '积分仅限本人使用，不可转让；对记录有异议请在 24 小时内向班主任提出复核。'
    },
    config: {
      dailyBonusCap: 40,
      discipline: {
        enabled: true,
        points: 10,
        skipSunday: true,
        streak: { enabled: true, every: 7, firstBonus: 30, bonus: 50, cap: 50 }
      },
      addPresets: ADD_PRESETS,
      deductPresets: DEDUCT_PRESETS,
      rules: {
        minScore: 0,
        baseReset: 'never',
        baseScore: 100
      }
    },
    teachers,
    students,
    catalog: CATALOG.map((c) => ({ ...c, enabled: true })),
    logs: [],
    redemptions: []
  };
}

/** 升级用的最新预设 / 兑换项：旧数据库按 id 增量补齐，不覆盖老师已改过的积分与开关 */
const UPGRADE = {
  addPresets: ADD_PRESETS,
  deductPresets: DEDUCT_PRESETS,
  catalog: CATALOG.map((c) => ({ ...c, enabled: true }))
};

module.exports = { buildSeed, DEFAULT_PASSWORD, UPGRADE };
