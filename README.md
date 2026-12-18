# 教学管理系统 · Web 重构基线

保留教学管理、导师管理、积分中心、积分兑换四个网页模块，运行于三个零第三方后端依赖的 Node.js 服务。此仓库是从原项目整理出的可运行重构基线，已完成首轮安全修复；并非已完成全系统重写或生产安全审计。

## 快速启动

安装 Node.js 22 或以上，在项目根目录运行：

```sh
node scripts/seed-demo.cjs
node scripts/start.cjs
```

| 页面 | 地址 | 登录方式 |
| --- | --- | --- |
| 教学管理 / 导师管理 | http://127.0.0.1:8765 | admin 或测试导师 |
| 积分中心 | http://127.0.0.1:8787 | center 口令 |
| 积分兑换后台 | http://127.0.0.1:3000/adminlogin.html | exchange 口令 |
| 学生积分墙 | http://127.0.0.1:3000 | 学生账号 2026001–2026003 |

首次初始化生成 `.local-secrets.json`：admin 为教学管理员密码，teacher 为测试导师/测试教师密码，student 为测试学生密码，center/exchange 为对应后台口令。口令不写入源码，不提交 Git。不要公开该文件。初始化只创建缺失数据，不覆盖已有数据。Ctrl+C 停止统一启动的服务。

仅保留三个虚构测试学生及一个测试导师。积分兑换数据首次启动自动生成。学科账号须由管理员设置密码后使用；已关闭日期动态密码和陌生导师自动注册。

## 开发与验证

```sh
node scripts/check.cjs
node --test tests/web.test.cjs
```

也可使用 `npm run check`、`npm test`、`npm start`。后端无需 npm install。检查涵盖 JavaScript 和 HTML 内嵌脚本语法；集成测试在临时副本、动态端口中启动三个服务，验证登录、权限边界、跨域拦截、畸形路径、登录限流、联通及样例数据。不会操作桌面原项目。

## 目录

- `server.js`、两份中文 HTML：教学 / 导师业务，待进一步模块化。
- `积分中心/`：积分采集和规则计算，入口 `points-server.js`。
- `积分兑换系统/`：学生积分墙、兑换后台及原有网页互动模块。
- `lib/`：本地口令和公共 HTTP 请求防护。
- `scripts/`：统一启动、非覆盖式样例初始化、语法检查。
- `tests/`：真实服务集成测试。
- `docs/REFACTOR.md`：已完成变更、已知限制及后续验收标准。

## 配置

默认三个服务仅绑定 `127.0.0.1`。端口分别由 `TEACHING_PORT`、`POINTS_PORT`、`PORT` 指定；联通地址由 `POINTS_BASE_URL`、`EXCHANGE_BASE_URL` 指定，改端口时应同步设置。端口占用会失败退出，避免后台悄悄换端口造成数据源错误。

可使用 `JX_ADMIN_PASSWORD`、`JX_TEACHER_PASSWORD`、`JX_STUDENT_PASSWORD`、`JX_CENTER_PASSWORD`、`JX_EXCHANGE_PASSWORD`、`JX_FAMILY_PASSWORD`、`JX_DISCIPLINE_PASSWORD`、`JX_RESET_PASSWORD` 覆盖对应启动口令，至少 12 字符。已有数据中的单独账号密码、后台改过的口令仍以各自存储为准；环境变量不是全账户密码重置工具。

## 导入范围

桌面原目录未修改。新项目不包含真实教学 JSON、学生照片、导出表格、历史备份、AI 密钥、日志、截图、上传图片、修复脚本、远程维护通道、防火墙脚本、微信或 APK 部署材料。网页内的 Android 浏览器识别不属于 APK 功能，保留兼容移动浏览器。原有 JSON 文件存储和网页业务流程暂保留，便于逐模块重构。
