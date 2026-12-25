# mpimage · 画境（Magpie 生图，前后端分离）

`mpimage` 是 **MagPie Image** 的简写——项目名；产品中文名仍叫「画境」，界面、安装包与数据目录里的「画境 / huajing」保持不变。

自由创作工作台（新版通栏网格 + 参数胶囊 + 详情视图）+ 捏脸工作台 + 生成画廊。客户端已移除资产批量页面与入口（后端 `/api/projects` 等接口保留给画廊等项目引用使用）。后端是纯 API（Fastify + TypeScript），前端是 Vite 承载的原生 ES Module，两者独立运行、独立部署。

## 目录结构

```text
mpimage/
├── server/                    后端：Fastify API，按 api / app / services / utils 分层
│   ├── src/
│   │   ├── main.ts            入口：只负责启动
│   │   ├── api/               HTTP 路由（每个文件一个业务域）
│   │   │   ├── images.ts      POST /api/images
│   │   │   ├── uploads.ts     POST /api/reference-images（角色面部参考图）
│   │   │   ├── files.ts       GET  /api/files/*
│   │   │   ├── meta.ts        GET  /api/config、/api/health
│   │   │   ├── prompts.ts     POST /api/prompts/optimize（AI 优化提示词）
│   │   │   ├── auth.ts        登录、当前用户、首次引导
│   │   │   ├── admin.ts       账号管理、生成统计
│   │   │   ├── projects.ts    项目增删改查（按账号隔离）
│   │   │   ├── styles.ts      风格库读写（按账号隔离）
│   │   │   ├── history.ts     当前账号的生成记录
│   │   │   ├── face.ts        捏脸卡片目录读取与管理
│   │   │   ├── update.ts      GET /api/update/status（本机请求免登录）
│   │   │   └── upstream.ts    上游、自定义供应商与模型改名（管理员）
│   │   ├── app/
│   │   │   ├── main.ts        应用装配：插件、依赖、钩子、错误处理、监听
│   │   │   ├── platform/      基础设施
│   │   │   │   ├── config.ts      环境变量与画面比例定义（唯一来源）
│   │   │   │   ├── paths.ts       项目根与相对路径解析
│   │   │   │   ├── logging.ts     按天落盘的日志流
│   │   │   │   ├── static.ts      前端构建产物托管与老地址跳转
│   │   │   │   ├── errors.ts      统一错误码
│   │   │   │   ├── session.ts     会话表
│   │   │   │   ├── audit.ts       审计日志
│   │   │   │   ├── serial-gate.ts 生图闸门（并发数可配置）
│   │   │   │   └── traffic-scope.ts 统计口径
│   │   │   ├── control/       控制面
│   │   │   │   ├── settings-store.ts    运行期设置落盘 settings.json
│   │   │   │   ├── model-catalog.ts     上游对话模型清单
│   │   │   │   ├── image-model-catalog.ts 上游生图模型清单
│   │   │   │   ├── client-models.ts     客户端可见模型 + 改名 + 自定义供应商
│   │   │   │   ├── quota-store.ts       每日额度
│   │   │   │   ├── concurrency-store.ts 生图并发上限
│   │   │   │   └── rate-limiter.ts      请求限流
│   │   │   └── products/      业务能力
│   │   │       ├── images/    magpie / imaging / reference-images / image-title
│   │   │       ├── face/      捏脸卡片目录存储、校验、备份与恢复
│   │   │       ├── prompts/   prompt-optimizer / rulebook / constraints / chat-completion / image-analysis
│   │   │       ├── styles/    style-library
│   │   │       └── projects/  project-store
│   │   ├── services/          持久化与外部集成：user-store / usage-store / feedback-store / traffic-store / storage / update-checker
│   │   └── utils/             filename / password / url
│   ├── assets/face/           捏脸种子目录、发型扩展源与内置眼型参考图（随服务端打包）
│   ├── package.json
│   └── .env.example
├── web/                       前端：只在浏览器里跑的客户端
│   ├── batch.html             客户端主页面（自由创作新工作台）
│   ├── face.html              捏脸工作台（复用客户端登录态）
│   ├── login.html             登录页（登录 / 申请账号 / 首次初始化）
│   ├── src/
│   │   ├── face-app/          捏脸卡片、预设、提示词与带入自由创作
│   │   ├── ui/                共享设计层：tokens.css（令牌 + 暗色）/ base.css / components.css
│   │   ├── lib/               api.js / config.js / dom.js / guard.js / history-panel.js / prompt-tools.css
│   │   │   ├── asset-groups.js 角色/场景分组（同一主体的不同状态/区域）
│   │   │   ├── style-transfer.js 风格库 JSON 导出与导入合并
│   │   │   ├── overlay.js     弹层公共行为：ESC / 焦点陷阱 / 焦点归还 / 滚动锁
│   │   │   ├── ratio.js       画面比例唯一来源（服务端配置 + 内置兜底）
│   │   │   ├── format.js      文件名、画幅等纯函数
│   │   │   └── history-panel.css  生成记录面板样式（多页面共用）
│   │   ├── batch/             工作台样式按职责拆成 11 个 CSS（batch.css 只列 @import）+ batch.js
│   │   └── login/             登录页 CSS + JS（令牌取自 ui/）
│   ├── vite.config.ts
│   └── package.json
├── desktop/                   Electron：服务控制台 + 主服务进程
│   ├── main.mjs               窗口、菜单 / 托盘、控制台状态推送、优雅退出
│   ├── panel.html / panel-preload.cjs    服务控制台（单页：服务状态与启停、账号、上游、限流、反馈、统计）
│   ├── face-cards.html / face-cards-preload.cjs  捏脸卡片目录编辑器
│   ├── server.mjs             启停 server/dist/main.js（ELECTRON_RUN_AS_NODE=1），8787 探测与接管
│   ├── updater.mjs            检查更新、解析直链后按链路自适应单流/并发下载
│   ├── logs.html / logs-preload.cjs    运行日志窗口（读本地 logs/*.log）
│   ├── update.html / update-preload.cjs  下载进度窗口（进度 / 速度 / 取消 / 安装）
│   ├── config.mjs             读写 <数据目录>/config.env，把配置注入子进程
│   └── paths.mjs              安装目录 / 数据目录 / 日志目录
├── scripts/dev.mjs            一条命令同时起前后端
├── users.json                 账号库
├── projects.json              项目库（每个项目带 ownerId，按账号隔离）
├── usage.json                 生图统计与生成记录
├── styles/                    风格库目录（每个账号一份 <userId>.json）
├── logs/                      后端运行日志（按天 YYYY-MM-DD.log）
├── data/                      运行数据（traffic.json 流量、rate-limit.json 限流、quotas.json 额度、concurrency.json 并发上限、feedback.json 意见反馈、settings.json 上游地址、sessions.json 会话、face-cards.json 捏脸目录、face-submissions.json 社区审核）
└── generated/                 生成的图片（按资产类型分文件夹）
    ├── 角色/                   角色资产图，文件名为资产名
    ├── 场景/                   场景资产图
    ├── 道具/                   道具资产图
    ├── 自由创作/                批量页的自由创作
    └── 单张创作/                历史遗留目录（单张页已并入自由创作）
```

## 启动

### 桌面端（Windows 应用，推荐给非开发者）

```powershell
npm install            # 首次：装 electron / electron-builder
npm run desktop:dev    # 开发模式直接跑起来
npm run desktop:build  # 出安装包 + 便携版，产物在 release/
```

产物名固定为 `huajing-setup-<版本>.exe`（安装包）与 `huajing-portable-<版本>.exe`（免安装），
不再依赖事后手动改名。

- **形态**：Electron 外壳，**主窗口就是服务控制台**（`desktop/panel.html`，本地页面）。
  控制台是**单页**的，不再分页签：顶栏是服务状态与启停 / 重启，第二行直接是客户端地址与
  「复制地址 / 在浏览器打开」；下面是账号（通栏，待审核收在表头下的一条提示条里）、
  上游与限流（各占半列）、反馈与统计（各占半列）；最底部一行是运行日志、检查更新、
  数据与日志目录、复制管理密钥。
  **生图客户端不在桌面端里跑**——一律在浏览器打开 `http://<本机或局域网IP>:8787/batch.html`
- **启停不依赖网页登录**：主进程用 `desktop/server.mjs` 自己拉起
  `server/dist/main.js`（`ELECTRON_RUN_AS_NODE=1`），控制台与菜单 / 托盘都能启停；
  菜单第一项只读显示「状态：运行中 / 已停止」，已在运行时「启动服务」自动置灰
- **控制台调管理接口不需要登录**：主进程每次启动生成一个随机 `DESKTOP_TOKEN` 注入给本机服务，
  控制台的请求由主进程代发并带上它（服务端只认回环地址 + 这个令牌，令牌不出主进程），
  所以账号、限流、上游这些后台功能在控制台里直接可用
- **菜单 / 托盘**：服务状态（只读）、启动服务、停止服务、重启服务、显示主窗口、
  在浏览器打开客户端、复制局域网地址、打开数据目录、运行日志…、打开日志目录、
  复制管理密钥、检查更新…、退出。关窗只收进托盘、服务继续跑，托盘「退出」才停服务
- **不依赖用户装 Node**：主服务由 Electron 自带的 Node 启动；打包产物里
  `resources/app-server/` 放着 `server/dist`、`server/node_modules`（仅运行期依赖）与 `web/dist`
- **数据目录（绝不写安装目录）**：
  - 安装版：`%APPDATA%\huajing\`（`config.env`、`users.json`、`usage.json`、
    `projects.json`、`styles/`、`generated/`、`data/`、`logs/`、`updates/`）
  - 便携版：exe 同目录的 `huajing-data\`，可随 U 盘搬走
- **首次使用**：数据目录为空时控制台会提示「账号库还是空的，先去浏览器完成初始化」
  并弹出管理密钥对话框（也已复制到剪贴板）。点「在浏览器打开客户端」进入登录页的「初始化画境」，
  粘贴密钥创建第一个管理员。之后菜单里的「复制管理密钥」随时可以再取
  （密钥保存在 `config.env` 的 `ADMIN_SETUP_KEY`，建好管理员后服务端会忽略它）
- **配置**：改 `config.env`（`PORT`、`HOST`、`LAN_HOST`、`LAN_NAME`、`MAGPIE_BASE_URL`、
  `SESSION_SECRET`、`IMAGE_CONCURRENCY` 等）后重启应用生效；桌面端不读 `server/.env`。
  `LAN_HOST` 是控制台「固定地址」保存的位置，留空表示自动挑选网卡地址；
  `LAN_NAME` 是 `huajing.local` 用的名字，默认 `huajing`。
  上游地址、限流、并发这些运行期设置在**控制台的「上游」「限流与并发」卡里**改，不必动 `config.env`
- **端口自动避让**：启动前先探测 `config.env` 的 `PORT`（默认 8787）——如果是本应用的服务在跑，
  直接接管，不再拉起第二份；如果被别的程序占用，自动往后找空闲端口（最多试 20 个）继续启动，
  控制台地址、局域网链接、mDNS 与防火墙检查都会同步用新端口，控制台顶栏会注明原端口被占用
- **退出是优雅的**：先 `POST /api/shutdown`（请求头 `x-shutdown-token`，每次启动随机生成、
  只注入给主服务），等服务把流量数据补写、日志流关掉、端口释放；超时未退才 `taskkill` 兜底
- **检查更新**：菜单「检查更新…」向本机 `/api/update/status?force=1` 拿版本信息，
  发现新版本时给三个按钮「下载安装包 / 前往发布页 / 稍后」；检查本身不再弹阻塞式对话框，
  状态、进度、错误统一显示在更新窗口里，关掉窗口不会中断下载
- **下载进度窗口**：下载会开一个独立小窗（「画境 · 更新下载」），显示进度条、百分比、
  已下载 / 总大小（真实字节数）、平滑后的速度、剩余时间、连接数与当前镜像，可以随时「取消」；
  主窗口任务栏与托盘提示同步显示比例，下载完窗口切到「立即安装 / 打开所在文件夹」。
  下载途中关窗只是收起来，不会丢进度；出错时窗口里直接给「重试 / 前往发布页」
- **取消后可续传**：取消或失败时保留 `.part` 分片与 `.meta` 记录，下次点下载从已完成的字节处
  继续（服务端支持 `Range` 时用分段请求，并校验 `Content-Range` 起点），不会从 0 重下
- **同版本安装包复用**：`<数据目录>/updates/` 里已有同版本且字节数正确的安装包时直接复用，
  不重复下载；下载完成后按总字节数校验，尺寸对不上会判为失败并允许重试
- **下载提速与代理**：先 `HEAD` 解析出 GitHub 的签名直链再下载（省掉重复 302），
  再用 1MB 探测吞吐——快链路保持单流，慢链路才切 4 段并发（并发在满速链路上反而更慢，所以不写死）。
  下载走 Electron 的 `net.fetch`，**自动沿用 Windows 系统代理与 PAC**（主进程自带的 Node fetch 不认系统代理，
  直连 GitHub 会直接失败）。安装包落在 `<数据目录>/updates/`，先写 `.part` 再改名
- **自动更新**：启动约 45 秒后静默检查一次、之后每 6 小时一次；有新版本就在后台下载（不弹窗口，任务栏与托盘显示进度），
  下载完成后等**系统无输入满 10 分钟且没有在途生图**时用 `/S` 静默安装，装完自动重开画境。
  便携版只自动下载、不自动安装；安装失败会冷却 12 小时再试，避免反复重启
- **下载相关配置**（`config.env`）：`UPDATE_DOWNLOAD_CONNECTIONS` 默认 `auto`（`1` 强制单流、`2/4/6` 强制并发），
  `UPDATE_DOWNLOAD_MIRROR` 默认空（填了才把该地址作为下载镜像前缀，第三方镜像有被篡改风险，谨慎使用）；
  自动更新默认开启，设 `AUTO_UPDATE=off` 关闭，`AUTO_INSTALL_IDLE_MINUTES` 调整空闲安装的等待分钟数（默认 10）
- 生成的 exe 未做代码签名，首次运行可能被 SmartScreen/杀软提示，属正常现象

#### 打不开安装包构建时（本机环境相关）

`electron-builder` 打包 Windows 目标时要下载 `winCodeSign` / `nsis` /
`nsis-resources` 三个二进制。如果遇到下面两种情况，会卡在打包而不是代码问题：

1. 无法访问 GitHub releases（国内网络常见）→ 设置镜像：
   `ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`
2. `winCodeSign` 解压报 `Cannot create symbolic link`（没开 Windows 开发者模式 /
   非管理员）→ 它只影响压缩包里的 macOS dylib 符号链接。做法：先用 7-Zip 把
   `%LOCALAPPDATA%\electron-builder\Cache\winCodeSign\*.7z` 解到
   `Cache\winCodeSign\winCodeSign-2.6.0\`（缺少的两个 `.dylib` 建成空文件即可），
   再配合本地镜像目录（把 `nsis-3.0.4.1.7z`、`nsis-resources-3.4.1.7z` 一并放好）
   用 `ELECTRON_BUILDER_BINARIES_MIRROR=http://127.0.0.1:<端口>/` 打包。

只想先拿到可直接运行的目录（不生成安装包）时用 `npm run desktop:pack`，
产物在 `release/win-unpacked/`。

调试时设 `HUAJING_DATA_DIR=<目录>` 可以把数据根指到别处，避免动到真实的账号与图片；
`HUAJING_DESKTOP_SMOKE=<毫秒>` 让应用启动后自动走一遍退出流程（可配
`HUAJING_DESKTOP_SMOKE_ACTION=start|stop|restart` 顺带验证服务控制）。

### 后台管理（在桌面控制台里）

网页端没有后台页了：`/admin.html` 已下线，后台管理只存在于**桌面控制台窗口**。
控制台是本地页面，通过主进程代发请求调用 `/api/admin/*`，凭据是每次启动随机生成的
`DESKTOP_TOKEN`（只注入给本机服务，服务端只认回环地址 + 该令牌，令牌不出主进程），
所以打开就能用，不需要再登录一次。

- **单页布局**：五张卡片铺在 12 列栅格里——账号与上游各占半列，限流与反馈各占半列，
  统计独占整行。所有主卡片统一高度，内容在自己的区域里滚动，展开趋势图、待审核列表
  或反馈详情都只在该卡内部展开，不会把同一行另一张卡拉高；窗口窄到 880px 以下自动堆成一列
- **账号**：待审核申请与账号管理。申请来自客户端登录页，带用户名、显示名、申请时间；
  点「通过」后账号**立刻可登录**（`pending` 置否），点「拒绝」删掉该条记录。
  待审数量显示在账号卡表头下方那条提示条上（「待审核 2 · alice、bob」，点开才展开列表），
  为 0 时整条隐藏。账号管理可新建账号、改显示名 / 密码、停用 / 启用、删除
- **运行配置**：请求限流的开关 + 窗口秒数 + 每窗口最大请求数（超额 429）与生图并发上限
  （正整数即上限，`0` 表示不限制），
  改完**即时生效**，分别落盘到 `data/rate-limit.json`、`data/concurrency.json`；
  下面是上游 Magpie 地址（默认 `http://127.0.0.1:3425`）与「测试连通」——
  后者探一次该地址的 `/v1/models`，有 HTTP 响应就算可达（401 也算）。上游地址保存写进
  `data/settings.json`（桌面端为 `<数据目录>\data\settings.json`），**不用重启**
  （生图与配置接口每次请求现取）。只接受 http/https、不能带账号密码，
  非法地址返回 400 `UPSTREAM_INVALID`；这里保存的值优先于 `MAGPIE_BASE_URL` 环境变量
- **提示词优化模型**：改成了真正的**下拉列表**，打开控制台就自动从当前上游的 `/v1/models`
  拉一次可用模型（走服务端 60 秒缓存，不强制刷新）；点「获取模型」才强制重新拉取。
  能力只按上游显式声明的 `vision` 字段标注（`true` 标「支持看图」、`false` 标「仅文本」），
  **上游没声明就不标**，不按模型名猜。第一项是「跟随环境变量默认」（带上当前生效模型），
  最后一项是「自定义模型 ID…」可手填；已保存的模型不在列表里会补一条「已保存」保持选中。
  选了被上游标为「仅文本」的模型时，状态行会提示改图会退化成纯文本优化
- **反馈**：未处理数量角标、全部 / 未处理 / 已处理筛选；点开看完整内容，
  操作列在「标记已处理 / 标记未处理」之间切换，处理结果同步到客户端的状态列表
- **数据**：累计生成、参与账号、占用空间的统计卡，服务流量（总请求、流量、运行时间、
  限流状态，`data/traffic.json` 重启不丢），生图趋势（今天 / 七天 / 一个月 / 三个月 /
  六个月切换，悬停某个时间点看明细；切回本组时按当前宽度重画一次，隐藏期间不会按兜底宽度定格），
  以及按账号细分、最近生成记录两张长表——它们默认折叠，summary 上写着条数，点开才展开。
  「累计请求」只统计**客户端业务接口**（生图、优化、历史、项目、上传、反馈、登录/改资料），
  管理端查询、健康探测、登录态轮询、版本检查都不计入，所以点刷新不会再让数字上涨；
  限流拒绝的请求仍按一次请求计一次，并单独累计 `rejected`。统计卡上标着该口径的生效时间，
  切换口径前的历史累计原样保留（当时含后台探测流量）


运行日志按天写入 `logs/YYYY-MM-DD.log`，用桌面端菜单的「运行日志…」直接看，或「打开日志目录」取文件。
文件里每行是一条 JSON：默认有每次请求的 `method / url / statusCode / responseTime`、
启动与配置、限流与并发调整、错误堆栈；业务动作另有带 `audit` 字段的审计行，
写明**谁（userId / username / displayName）在什么时候（at）做了什么、结果如何、消耗多少**：

| audit | 什么时候写 | 关键字段 |
| --- | --- | --- |
| `image.generate.start` | 通过额度检查、真正开始生图 | jobId、source、ratio、参考图数、提示词长度与前 160 字 |
| `image.generate` | 生图成功 | model、durationMs、imageId、relativePath、bytes、width/height、tokens（输入/输出/总计/来源） |
| `image.generate.rejected` | 今日额度用完被拦下 | usedToday、pending、dailyLimit、ratio、提示词摘要 |
| `image.generate`（失败） | 上游报错、超时 | errorCode、errorMessage、durationMs、提示词摘要 |
| `prompt.optimize` | AI 优化提示词完成/失败 | mode、输入/输出长度与摘要、参考图数、保留/补回约束数、tokens、durationMs |
| `prompt.revise` | AI 改写提示词完成/失败 | 改写要求摘要、送图张数、输出长度与摘要、tokens、durationMs |

按 `audit` 搜这份日志就能拉出全部业务动作；每个账号的生图明细另存在 `usage.json`，
管理端统计读的就是它。

### 手动启动

```powershell
npm run install:all   # 首次：装根目录、web/、server/ 的依赖
npm run dev           # 开发模式，热重载
```

- 前端：http://127.0.0.1:5173
- 后端：http://127.0.0.1:8787

生产构建（前端产物由后端直接托管）：

```powershell
npm run build          # 构建前端
npm run build:server   # 编译后端
npm start              # 直接启动主服务
```

启动器会读取 `server/.env`（若存在），其中的 `PORT`、`MAGPIE_BASE_URL` 等配置优先于默认值。
桌面端不读 `server/.env`，改 `<数据目录>/config.env`。

旧的 `启动后端.bat` / `停止服务.bat` 已移除；启动、停止、重启在桌面端菜单里做。

## 捏脸工作台

捏脸入口在客户端创作侧栏的「捏脸」，地址是 `/face.html`，旧地址 `/face` 会跳到新页面。
页面沿用当前客户端登录态，角色方案和本地参考图按账号隔离保存。

- **卡片目录由服务端提供**：客户端通过 `GET /api/face/catalog` 读取，不再读前端静态 JSON。
  默认种子有 595 张特征卡片、56 个维度、14 套预设和 358 张参考图。
- **发型扩展 V1.1**：在原发型数据库上新增 108 张卡片和 10 个分类，包括现代男发、女性短发、
  特殊卷发形态、2A–4C 卷曲程度、特色编发、马尾盘发细分、发际线与鬓角、整体轮廓、
  发型状态和历史时期发型。C14 的卷曲形态与卷曲程度拆成两个可组合维度。
- **脸型矢量参考图**：16 张整体脸型使用同一套矢量骨相图，包含正面轮廓、颧骨与下颌标记和
  右上角 3/4 小视图；SVG 源稿保留在 `references/face/face_shape/svg/`，客户端读取导出的 WebP。
  16 张为：标准鹅蛋、窄长鹅蛋、长鹅蛋、圆脸、短宽、方圆、方脸、短方、长方、心形、瓜子、
  倒三角、菱形、梨形、梯形、窄长直线，拉开颧部宽度、下颌角清楚程度和下巴形状三个变量。
  另有 16 张眼型参考图和 7 张眼尾走向图。眼尾图统一取中性眼型底图做局部形变，
  只改变眼尾高度、内眼角锐度和外眼角长度，7 张的人物、皮肤和虹膜保持一致。
  眼睑结构 9 张、眼睛大小 5 张、眼距 3 张、眼位 2 张、眉眼关系 5 张，共 24 张，
  都以同一张中性眼型参考图为底生成，保证同一位模特、同一光位，只改变对应结构；
  眼距和眼位用正面双眼构图，其余用单眼微距。
  虹膜与瞳色 16 张、睫毛 8 张、卧蚕与眼下 7 张、眼神表现 12 张，共 43 张，
  虹膜和睫毛沿用同一只眼睛的中性底图，只改变瞳色、毛流和眼下状态；眼神表现用正面双眼，
  异色瞳也用双眼构图，保证左右瞳色同时可见。眼部 90 张已全部完成。
  原图在 `outputs/eye-tests/raw/`，导出的 720×900 WebP 按分类放在 `references/eyes/` 下。
- **眉、鼻、唇参考图**：眉毛 10 张、鼻型 15 张、嘴唇 15 张，全部用同一张正面或 3/4 底模，
  保持同一位模特、同一肤色和同一光位，完全素颜、不叠妆容。眉毛取眉眼特写，鼻型取 3/4 侧脸
  以看清鼻梁和鼻尖，嘴唇取正面唇部特写。原图在 `outputs/face-tests/raw/`，
  导出的 720×900 WebP 按分类放在 `references/face/` 下。
- **发型参考图**：统一用白色哑光石膏胸像（无五官、带肩膀）佩戴发型，浅暖灰棚拍背景，
  竖幅 4:5。这样发型本身不被模特脸或服装干扰，同一套卡片之间可直接对比。
  已完成原有发型主结构全部 104 张：头发长度 12、发缝分区 7、刘海 15、剪裁层次 15、
  披发与卷度 15、扎发与盘发 16、编发 12、古风发髻 12。头发长度按发尾落点分别用胸像
  和完整人台取景，中长发以下能看到发尾停在躯干的具体位置；剪裁、刘海和扎发以背面 3/4 为主，
  波波头、公主切、不对称、修脸层次用正面 3/4。发型扩展 V1.1 已完成现代男性发型 14 张、
  现代女性短发 10 张、特殊卷发形态 8 张、自然卷曲程度 9 张、特殊发型状态 7 张、
  特色编发 11 张、马尾盘发细分 10 张、发际线与鬓角 8 张、发型整体轮廓 8 张、
  历史时期发型 23 张，108 张全部完成，
  全部沿用同一套胸像规格。卷曲程度按 2A–4C 逐级加强，4B/4C 用大体积轮廓表现紧密卷；
  发际线八张用头部特写，其余用胸像。
  原图在 `outputs/hair-tests/raw/`，
  导出的 720×900 WebP 按分类放在 `references/hair/` 下。
- **发色 / 发质 / 发饰待补**：发型组还剩发色 30 张、发质 10 张、发饰 12 张没有参考图，
  继续使用统一占位图。已有
  `data/face-cards.json` 启动时会自动补齐缺失的新分类、卡片、冲突规则和参考图，
  不覆盖管理员已有改名、隐藏、自定义内容或自传参考图。
- **随机主发型**：随机生成只会从剪裁、卷度、扎发、编发、古风发髻和新增发型结构中选择一个
  主发型分类，再抽一张主卡；发长、刘海、发际线、轮廓、状态、发色、发质和发饰仍可独立组合。
- **随机生成**：按每个维度的单选/多选上限随机组合角色和强度，自动规避冲突；性别、年龄、
  角色定位、补充描述、画风与方案名称保持不变，已有选择时会先确认再替换。
- **随机性别范围**：随机按钮旁的小设置提供三档范围。“不限”不按性别筛选；“同性 + 中性”
  只从同性卡和中性卡中抽取，默认使用这一档；“仅同性”优先同性卡，某维度没有同性卡时用
  中性卡兜底，避免维度留空。范围只对男性/女性呈现生效，中性呈现固定使用中性特征；
  旧的“按已选性别优化”开关会自动迁移到对应的新档位。
- **性别适配标签**：每张卡片可标注男性、女性或中性，桌面卡片编辑器可以随时修正；
  旧目录升级时会按卡片 ID 从新种子补齐缺失标签，不覆盖管理员已有修改。
- **恢复空白**：清空当前方案的全部选择、强度、角色设定、补充描述和负向词，回到空白默认；
  方案名称和参考图保留。
- **提示词只读**：完整提示词和负向词由当前选择自动生成，只能滚动、全选和复制，不能用键盘改写。
- **服务端资产随安装包走**：`server/assets/face/` 会复制到 `server/dist/assets/face/`，
  打包时随 `server/dist` 一起进入安装包；内置参考图通过 `/face-assets/*` 提供。
- **桌面端直接编辑**：控制台「统计与维护」里的「捏脸卡片…」或应用菜单打开独立编辑窗口。
  可以改维度、卡片、提示词、预设、参考图、显隐和排序；高级 JSON 页可以改负向词、
  冲突规则、视觉风格和整份结构。
- **保存即生效**：目录写到运行数据目录的 `data/face-cards.json`，客户端下次读取或聚焦页面时更新。
  每次保存前先校验并自动保留最近 5 份备份，可以「恢复上一版」或「恢复默认」。
- **内置卡片只隐藏不删除**：避免旧方案里的卡片 ID 失效；管理员新增或复制出来的卡片可以删除，
  删除时会同步清理预设、参考图和冲突规则里的引用。
- **带入自由创作**：捏脸页只负责组合提示词，不会直接生图；点「带入自由创作」后回到批量页，
  自动切到自由创作并挂上正面提示词、负向词和参考图。
- **参考图上传属于运行数据**：管理员在编辑窗口上传的图片走 `/api/reference-images`，
  只把 `参考图/...` 相对路径写进目录，不会打进全新安装包。
- **社区提交先审后发**：客户端新增自定义卡片后自动提交审核，提交人本人立即能用，其他账号
  看不到；上传卡片参考图也走同一套审核，不会直接覆盖公共图。已有本地自定义卡片会标记
  「仅本地」，在卡片详情里手动「提交审核」。
- **审核状态可见**：客户端卡片会显示「仅本地 / 审核中 / 未通过 / 已公开」；驳回后保留本地
  内容并显示原因，可以重新提交或撤回。待审核图片存放在 `参考图-待审核/`，通过后才复制到
  `参考图/` 并写入公共目录。
- **桌面端审核页**：捏脸卡片窗口新增「待审核」页签，可以查看提交人、卡片或参考图、图片尺寸，
  修改名称、分类、提示词、性别适配和待审图片，然后驳回或通过发布。发布前如果目录还有未保存
  修改，会要求先保存或重新加载，避免审核结果覆盖目录草稿。
- **发布冲突检查**：发布新卡片时会重新检查卡片 ID、同分类同名卡片和目标参考图是否存在；
  冲突会返回明确错误，不会带着重复项写入公共目录。每个账号最多保留 20 条待审核记录。

目录接口：

```text
GET  /api/face/catalog               登录用户：可见卡片、预设和参考图映射
GET  /api/face/catalog/meta          登录用户：revision 与数量，客户端用来判断是否刷新
GET  /api/admin/face/catalog         管理员：完整目录（含隐藏项）
PUT  /api/admin/face/catalog         管理员：保存整份目录，body 带 baseRevision 防覆盖
POST /api/admin/face/catalog/reset   管理员：恢复安装包自带目录
POST /api/admin/face/catalog/restore 管理员：恢复上一份保存前备份
```

社区审核接口：

```text
POST   /api/face/submissions                  登录用户：提交新卡片或参考图
GET    /api/face/submissions/mine             登录用户：自己的提交和审核状态
POST   /api/face/submissions/:id/resubmit     登录用户：驳回后重新提交
DELETE /api/face/submissions/:id              登录用户：撤回未发布的提交
GET    /api/admin/face/submissions            管理员：审核列表（status=pending/rejected/approved/all）
PATCH  /api/admin/face/submissions/:id        管理员：修改待审卡片、目标或图片
POST   /api/admin/face/submissions/:id/approve 管理员：通过并发布到公共目录
POST   /api/admin/face/submissions/:id/reject  管理员：驳回并填写原因
```

验证命令：

```powershell
npm run test:face
npm run test:face:submissions
npm run test:face:ui
```

## 接口契约

```text
POST /api/images
  请求  { prompt, ratio, category, name, source, referencePath? }   需要登录
        referencePath 为上传接口返回的相对路径（参考图/<文件名>）；
        带它时后端走 Magpie 的 /v1/images/edits（图生图），不带则走文本生成
  成功  { id, imageUrl, model, mimeType, bytes, width, height, ratio }
  失败  { error, code }

POST /api/reference-images
  请求  { name, dataUrl }   data:image/(png|jpeg|webp);base64,...   需要登录
        单张上限 8 MiB（路由 bodyLimit 12 MiB）
  成功  { path, url, width, height, bytes }   201

POST /api/prompts/optimize
  请求  { prompt, ratio?, referenceCount?, referencePaths? }   需要登录
        ratio 为 config 里的比例 id；referenceCount 为 0–6；
        referencePaths 为本次一起送模型的参考图（参考图/<文件名>）
  成功  { prompt, model, tokens: { input, output, total }, mode,
          lockedConstraints, restoredConstraints }
        由上游对话模型把短描述扩写成完整中文提示词；output/total 缺失时为 null；
        lockedConstraints 为本次识别并保护的风格 / 设定 / 否定约束，
        restoredConstraints 为其中在模型成稿里丢失、由服务端补回的条目

POST /api/prompts/revise
  请求  { prompt, instruction, ratio?, referencePaths?, contextPaths? }   需要登录
        prompt 为当前提示词，instruction 为这次的修改要求（≤2000 字）；
        referencePaths 为参考图（参考图/<文件名>）；
        contextPaths 为已生成的结果图（存储里任意类别，如 自由创作/<文件名>）。
        两类图片合计最多 6 张。
  成功  { prompt, model, tokens, mode: "revise", imageCount,
          lockedConstraints, restoredConstraints }
        输出整条改写后的提示词；带图时先观察再改，看图失败退回多模态直送；
        用户这次点名要改的约束不再保护，其余风格与设定原样保留

GET    /api/config      画面比例、原生尺寸、提示词上限、默认值
GET  /api/health      后端与上游 Magpie 的连通状态
POST /api/shutdown    优雅退出：补写流量、关日志流后退出
                      需请求头 x-shutdown-token（桌面端每次启动注入随机值；
                      服务端未配置令牌时不注册此接口）
GET  /api/queue       生图闸门状态：{ busy, active, limit, waiting }
GET  /api/files/*     生成图片（支持 类别/文件名 与旧版 UUID 两种形式）
GET  /api/gallery/images  共享画廊图片列表（游标分页、搜索、分类/来源筛选）
GET  /api/gallery/images/:id  图片详情与完整提示词
GET  /api/gallery/images/:id/file  原始图片，所有已登录账号可访问
GET  /api/gallery/images/:id/thumbnail  独立 WebP 缩略图
GET  /api/gallery/images/:id/download  原文件下载
GET  /api/gallery/categories  分类目录与数量
GET  /api/gallery/status      索引与分类状态
GET  /api/admin/gallery/settings  管理员：分类配置、状态与统计
PUT  /api/admin/gallery/settings  管理员：保存分类模型、思考等级、阈值与批量参数
POST /api/admin/gallery/classifier/test  管理员：用最近一张图片验证分类模型
POST /api/admin/gallery/classify  管理员：整理未分类或全部重新分类
POST /api/admin/gallery/reindex  管理员：重新扫描本机生成图片目录
GET  /api/history     当前账号的生成记录（提示词、耗时、画幅、像素、图片地址、token 用量）

GET    /api/projects            项目列表（仅当前账号自己的）{ projects, activeProjectId }
GET    /api/projects/:id        项目详情（仅限本人项目）
POST   /api/projects            新建项目 { name?, fileName? }（归属当前账号）
PATCH  /api/projects/:id        更新项目 { name?, assets?, styles?, defaultStyle?, bulkParams? }
DELETE /api/projects/:id        删除项目
POST   /api/projects/:id/activate  设为当前项目

GET /api/styles   当前账号的风格库
PUT /api/styles   保存当前账号的风格库

POST /api/auth/login   登录 { username, password } → { user }
POST /api/auth/logout  登出
GET  /api/auth/me      当前登录用户
PATCH /api/auth/me    自助修改显示名 { displayName }（用户名不变；重名 409）
GET  /api/auth/status  账号库状态（登录页用）{ needsSetup, setupEnabled, registrationOpen }
POST /api/auth/setup   引导创建首个管理员（需管理密钥，且账号库为空）
POST /api/auth/register 自助申请账号 { username, displayName?, password }
                        只落一条待审核记录，账号还不能登录；
                        返回 { status: 'pending', username }，
                        待审核申请超过 30 条后返回 429（防止灌队列）

GET    /api/admin/users   账号列表            管理员
POST   /api/admin/users   新建账号            管理员
PATCH  /api/admin/users/:id  改显示名/密码/启停  管理员
DELETE /api/admin/users/:id  删除账号          管理员
GET    /api/admin/stats   生图统计            管理员
                          （accounts 按累计 token 降序，带 tokenCount/avgTokens；
                          另返回 avgTokens 与 ratioStats[]：画幅→张数/累计 token/均值）
GET    /api/admin/registrations          待审核的自助申请列表  管理员
POST   /api/admin/registrations/:id/approve  通过申请（账号立即可登录）  管理员
POST   /api/admin/registrations/:id/reject   拒绝申请（删除该记录）      管理员
GET    /api/admin/quotas  每账号每日额度与今日用量  管理员
PUT    /api/admin/users/:id/quota  设置每日额度 { dailyLimit }（0=不限额） 管理员
GET    /api/admin/concurrency  生图并发上限与在途情况  管理员
PUT    /api/admin/concurrency  运行时调整并发上限 { limit: 0 或正整数 }（0=不限制），立即生效并落盘  管理员
GET    /api/admin/upstream/models?refresh=1  从当前上游拉取可用模型列表（去重、标注显式能力）  管理员
GET    /api/quota        当前账号的今日额度状态（登录即可）
POST   /api/feedback     提交意见反馈 { category: bug|suggestion|other, content, page?, appVersion? }
                         内容 5–2000 字；同一账号 60 秒内最多 3 条，超出返回 429（登录即可）
GET    /api/feedback/mine?limit=20  本人最近反馈（按时间倒序，登录即可）
GET    /api/admin/feedback?status=all|new|resolved&limit=200  反馈列表 + counts  管理员
PATCH  /api/admin/feedback/:id  标记处理状态 { status: new|resolved }  管理员
GET    /api/admin/upstream   上游地址与来源（后台设置 / 环境变量）  管理员
PUT    /api/admin/upstream   保存上游地址 { baseUrl }，立即生效、不用重启  管理员
                              只接受 http/https、不带账号密码；非法返回 400 UPSTREAM_INVALID
POST   /api/admin/upstream/test  按传入地址探一次连通性，不保存  管理员
GET    /api/update/status   版本检查（?force=1 绕过缓存）
                            本机回环请求免登录，局域网其他设备需登录
                            返回 currentVersion / latestVersion / hasUpdate / releaseNotes /
                            pageUrl / downloadUrl / downloadName / publishedAt / checkedAt /
                            source(github|custom|none) / disabled / error
GET    /api/admin/stats/trend?range=today|7d|30d|90d|180d
                          生图趋势折线图数据  管理员
                          （today 按小时分桶，其余按天分桶，取自本地 usage.json）
```

错误码：`INVALID_PROMPT`、`PROMPT_TOO_LONG`、`RATIO_INVALID`、`FEEDBACK_INVALID`、`AUTH_REQUIRED`、`AUTH_INVALID`、`AUTH_FORBIDDEN`、`AUTH_PENDING`、`UPSTREAM_UNREACHABLE`、`UPSTREAM_TIMEOUT`、`UPSTREAM_ERROR`、`UPSTREAM_BAD_RESPONSE`、`UPSTREAM_INVALID`、`IMAGE_INVALID`、`IMAGE_UNSUPPORTED`、`CONCURRENCY_INVALID`、`RATE_LIMITED`、`QUOTA_EXCEEDED`、`INTERNAL_ERROR`。

`imageUrl` 是后端绝对地址（依据 `PUBLIC_BASE_URL` 或请求 Host 推断），因此前端部署在任何端口都能正确取图。

### 图片落盘规则

生成后自动存到本地 `generated/`，**按资产类型分文件夹，文件名用资产名**：

```text
generated/
├── 角色/苏晚棠-1086x1448.png
├── 场景/潇湘馆正厅-1672x941.png
├── 道具/青霜剑-1254x1254.png
├── 自由创作/自由创作-20261025-110448-1254x1254.png
└── 单张创作/单张-20261025-143052-1254x1254.png
```

- 文件名主体是资产名，后缀是实际像素尺寸，方便肉眼核对画幅。
- 同名资产重复生成不会互相覆盖，自动加 `-2`、`-3` 序号。
- 资产名里的 Windows 保留字符（`< > : " / \ | ? *`）会被替换成下划线，`..` 等路径片段也会被清洗，杜绝越权写入。
- 需要改存储位置就设 `STORAGE_DIR` 环境变量（见 `server/.env.example`）。

## 画面比例与输出尺寸

画幅只在后端 `server/src/config.ts` 定义一次，前端通过 `/api/config` 动态渲染，不再硬编码两遍。

| 画幅 | 上游原生输出 | 比例偏差 |
| --- | --- | ---: |
| `1:1` | 1254 × 1254 | 0.000% |
| `4:3` | 1448 × 1086 | 0.000% |
| `3:4` | 1086 × 1448 | 0.000% |
| `16:9` | 1672 × 941 | -0.053% |
| `9:16` | 941 × 1672 | 0.053% |

处理方式：

- **画幅靠提示词锁定**。服务端把「画面比例 16:9，宽银幕横向构图，宽幅画幅」这类描述追加到提示词末尾，上游会按此构图。
- **尺寸直接交付原图**。上游按画幅输出的原生尺寸已足够准确，因此不做任何缩放、裁切或补边，交付的就是上游原图。

同一提示词重复生成三次，输出尺寸完全稳定（1:1 恒为 `1254×1254`，16:9 恒为 `1672×941`），
说明尺寸由模型内部按画幅固定。接口返回的 `width` / `height` 取自图片文件头读取的真实像素，
而不是配置里的声明值。

### 分辨率档位与模型能力

分辨率不是所有模型都能执行的。当前规则由服务端 `image-resolution-capabilities.ts`
统一维护，客户端只显示该模型白名单里的档位：

| 模型 / 通道 | 可选档位 | 实际行为 |
| --- | --- | --- |
| `codex/gpt-image-2` | 仅自动 | ChatGPT 的 Codex 出图通道实测忽略 1K/2K/4K，只按画幅输出原生尺寸：1:1 约 `1254×1254`，16:9 约 `1672×941` |
| 本机 ComfyUI | 自动 / 1K / 2K | 宽高写进工作流节点；受显存限制最高 2048 长边、约 420 万像素，4K 不提供 |
| Magpie 的 GPT Image 2+ | 自动 / 1K / 2K / 4K | 由 Magpie 把档位换算成宽高；4K 受 3840 长边和约 829 万像素上限约束 |
| Gemini 3.x / Nano Banana | 自动 / 1K / 2K / 4K | 由上游 `imageSize` 执行；Lite 与 2.x 只提供 1K |
| 未知模型 / 自定义供应商 | 仅自动 | 没有验证过的档位不向用户展示 |

后端会再次校验，不依赖前端：

- 请求了模型不支持的档位，直接返回 `422 RESOLUTION_UNSUPPORTED`，不会静默改成自动；
- 生成完成后读取图片文件头的真实宽高，同时核对长边和宽高比；
- 如果上游仍回落到别的尺寸，响应里会带 `resolutionWarning`，生成记录也会写明
  “请求值 / 目标像素 / 实际像素”，图片原样保留，不做静默缩放。

前端生成完成后的状态会显示真实像素；出现差异时会明确提示“分辨率未按请求生效”。

回归测试：

```bash
npm run test:resolution
npm run test:resolution:ui
npm run test:revise:ui
```

### 背景输出

自由创作与接口都支持 `background` 字段，取值为 `opaque`、`transparent`、`auto`：

- `opaque` 强制不透明，提示词写“无缝背景”“四周留白”时也能拿到完整背景；
- `transparent` 返回带透明通道的 PNG，主体按模型判断抠出；
- `auto` 交给上游自行判断，等价于不传该字段。

只有实测执行该字段的模型才会收到它：`codex/` 前缀的 GPT Image，以及地址与本机
Magpie 网关一致的自定义供应商 GPT 模型。ComfyUI 与其它模型即使传了也会被忽略，
客户端同样不显示该选项。不传该字段时行为与旧版本完全一致。

```bash
curl -X POST http://127.0.0.1:8787/api/images \
  -H 'Content-Type: application/json' \
  -H 'Cookie: huajing_session=<token>' \
  -d '{"prompt":"一只白色茶杯，16:9","ratio":"16:9","background":"opaque"}'
```

> 老版本 README 曾记录：Codex 通道对 `size` 和提示词里的分辨率写法都不敏感。
> 这条结论现在仍适用于 Codex 通道，因此该模型只开放“自动”；不要把这条结论
> 扩展到所有 Magpie 模型。

## 账号与统计

### 首次部署

账号库为空时，登录页会显示引导界面。需要 `server/.env` 里配置管理密钥：

```ini
ADMIN_SETUP_KEY=换成你自己的长随机串
```

用它创建第一个管理员（会自动登录并进入后台）。**创建完成后这个接口就失效了**（账号库非空即拒绝），
所以管理密钥只在首次部署时有用。管理页建好管理员后，建议把 `ADMIN_SETUP_KEY` 清空。

### 登录与权限

| 角色 | 能做什么 |
| --- | --- |
| 管理员 | 生图 + 在桌面控制台里管账号（建账号、看统计、停用/删除账号） |
| 普通用户 | 只能生图 |

- 客户端可以**自助申请**账号，但注册不由申请人自己完成：
  `POST /api/auth/register` 只写入一条 `pending` 记录，登录接口对这类账号一律返回
  403 `AUTH_PENDING`（密码正确才告知「等待审核」，密码错误仍按「用户名或密码不正确」处理，
  不泄露账号状态）。管理员在**桌面控制台的「待审核」**里点「通过」之后，
  `pending` 置为 false，账号才算真正注册成功、才能登录；点「拒绝」会删除这条记录。
- 审核期间账号不出现在账号列表、额度表和统计里（它们只认已通过审核的账号）。
- 密码用 `scrypt` 加随机盐哈希存储，文件里没有明文。
- **显示名唯一**：去掉首尾空格后不区分大小写比对，待审核的申请也占名；
  自助改名、管理员改名、注册与新建账号都走同一条校验，重复时返回「这个名称已被使用，换一个试试」。
  登录用的**用户名不可改**（它是账号主键，改了会连带影响登录与历史归属）。
- 会话用 HttpOnly Cookie，有效期 7 天；会话令牌落盘到 `<dataDir>/sessions.json`，
  **重启服务、停用后再启动都不会掉登录**，只有主动退出、账号被停用/删除或超过 7 天才失效。
  `SESSION_SECRET` 只用于 Cookie 签名，留空时每次启动随机生成也不影响登录状态。
- 停用账号后该账号立即无法登录。

页面与接口双重把关：未登录访问工作台会跳转到登录页，未登录调用生图接口直接拒绝。

### 数据按账号隔离

- **项目**：每个项目记录归属账号（`ownerId`），项目列表、详情、修改、删除、激活
  全部只针对本人项目，访问他人项目一律返回 404，不泄露存在性。
- **风格库**：每个账号一份独立文件 `styles/<userId>.json`，互不可见。
- **生成记录**：`/api/history` 只返回当前账号自己的生图记录，含提示词全文、
  生成耗时、画幅、像素尺寸、文件大小与图片地址。

### 局域网访问

- 后端默认监听 `0.0.0.0:8787`，CORS 放行本机回环与私有网段（192.168 / 10 / 172.16-31）来源。
- 开发模式 Vite 监听 `0.0.0.0:5173`，前端 API 走同源相对路径，由 Vite 把 `/api`
  代理给本机后端；局域网设备直接访问 `http://<主机IP>:5173` 即可。
- 生产构建由后端直接托管前端产物，天然同源，局域网设备访问 `http://<主机IP>:8787`。
- **想让链接固定不变**：控制台地址栏下面填「固定地址」（IP 或主机名，可带端口），
  点「固定」后写进 `config.env` 的 `LAN_HOST`，以后不管网卡怎么排、换 Wi-Fi 还是插网线，
  面板和「复制地址」都用这一个链接。这只固定**链接**，IP 本身仍由路由器分配——
  要连 IP 也不变，在路由器后台把这台电脑的 MAC 绑定一个固定 IP（DHCP 保留），
  再把那个 IP 填进「固定地址」即可。用主机名（如 `my-pc` 或 `my-pc.local`）也可以，
  前提是局域网内能解析这个名字。
- **固定名称 `huajing.local`（推荐）**：桌面端会自己回应 mDNS 查询，同一 Wi-Fi 下的
  iPhone、Android 和电脑浏览器直接访问 `http://huajing.local:8787/batch.html`，
  名字不变，换 IP 或换 Wi-Fi 都不用改链接。名字由 `config.env` 的 `LAN_NAME` 决定
  （默认 `huajing`），控制台的「固定名称」一行会显示完整地址并可以复制。
  注意：Windows 自带的 `ping` / `nslookup` 不走 mDNS，查不到这个名字是正常的，
  用浏览器访问即可；手机浏览器和 Chrome/Edge 都支持 `.local`。应用只在一张网卡上应答，
  换 Wi-Fi 后会自动改绑新地址；如果路由器开了 AP 隔离，设备之间仍然互相访问不了。

### 局域网连不上时按这个顺序查

1. **地址是不是变了**：走 DHCP 时重连 Wi-Fi 可能换 IP（例如 `192.168.0.103` → `192.168.0.102`），
   同事存的旧地址会直接超时，服务端日志里连请求都不会有。以桌面控制台显示的地址为准，
   地址栏悬停可以看到全部候选地址。想一劳永逸：路由器里做 DHCP 保留，再在控制台把
   这个 IP 填进「固定地址」。
2. **服务是不是只听本机**：`config.env` 里 `HOST=127.0.0.1` 时只有本机能访问，改成 `0.0.0.0` 后重启。
3. **防火墙放没放行**：Windows 需要一条 TCP 8787 的入站规则（规则名 `Huajing Server 8787`）。
   控制台的「局域网自检」会直接报状态，缺规则时点「放行端口」提权补上。
4. **是打不开页面，还是登录不上**：页面打不开才是网络/地址问题；能打开但提示
   “用户名或密码不正确”是账号问题——局域网设备必须登录（只有回环地址才免登录），
   服务端日志里对应 `POST /api/auth/login 401`。

### 生图统计

每次生图都会记一条，落在 `usage.json`。统计记录的是**账号**，不是浏览器，
所以换设备登录同一账号，历史记录照样在。

后台能看到的：

- 累计生成张数、占用空间、参与账号数
- **生图趋势折线图**：今天（按小时）/ 七天 / 一个月 / 三个月 / 六个月（按天），
  纯前端 SVG 绘制，零依赖；数据取自本地 `usage.json`，悬停数据点可看具体数值
- **按账号细分**：每个账号生成了多少张、占了多少空间、最近生成时间、占比条
- 最近 50 条生成明细：时间、账号、资产类型、名称、画幅、像素尺寸、文件大小

### token 用量

每次生图都会记录 token 消耗，展示在生成记录里（大图下方也有一份）：

- **上游返回真实值**时记 `tokensSource: upstream`（OpenAI 系图像接口的
  `usage.input_tokens / output_tokens / total_tokens`，网关透传即可拿到）
- **上游不返回**时降级为本地估算并标注「估算」——中日韩字符按 1 字 1 token、
  其余按 4 字符 1 token 粗算，只用于判断提示词长度，**不能当计费依据**
- 图像生成的「输出 token」在上游不提供时为 null，只有提示词（输入）可计

### 本地数据文件

全部落在项目根目录（路径可用环境变量改）：

```text
users.json    账号库（用户名、密码哈希、角色、启停状态）
usage.json    生图统计与生成记录（含提示词、耗时、图片相对路径）
styles/       风格库目录（每个账号一份 <userId>.json）
generated/    图片文件
```

`usage.json` 会随生图量增长，长期使用建议定期归档。

## 生图并发闸门

打向上游的生图请求有全局上限（默认 5；正整数即上限，`0` 表示不限制），可在**桌面控制台的「限流与并发」卡**里运行时调整：
保存后立即生效，写入 `data/concurrency.json`，服务重启后沿用。批量页的「并行数」不会超过它。

- 前端默认并行 5（实测上游约 5 个并发槽）；批量页的并行选项按本批任务数生成，
  不会超过当前上限；上限为 0 时按任务数并行，调到 1 即逐张生成。
- 上限对所有标签页、所有账号合计生效，避免多端同时刷上游触发风控。
- 优先级：`data/concurrency.json`（后台设置）> `IMAGE_CONCURRENCY` 环境变量 > 默认 5。
- 每日额度按「今日已用 + 在途」判断，并行时不会超发。
- `/api/queue` 可查看 `{ busy, active, limit, waiting }`。

> 说明：客户端已于 v1.0.90 起移除资产批量页面（批量页签、导入资产 JSON、资产弹窗与批量队列均已下线），主页 atch.html 直接展示自由创作工作台。下方仅作历史接口与数据结构备查，后端接口仍保留。

## 资产批量工作台（历史说明，客户端已移除入口）

位于 `http://127.0.0.1:5173/batch.html`。

- **导入一个 JSON = 新建一个项目**。每个项目是一份独立的资产数据，互不干扰，
  可随时切换、删除。项目存在后端 `projects.json`（可用 `PROJECT_DATABASE_PATH` 改路径），
  换浏览器、换机器打开同一地址都能读到同一批项目。
- 点右上角「项目」打开项目抽屉：查看全部项目、切换、删除，或新建空项目。
- 导入顶层为 `role`、`scene`、`prop` 的资产 JSON。
- 角色解析 `【字段】: 内容`，场景和道具解析分号分隔字段。
- 角色、场景、道具分别成页，自动统计数量，支持搜索与分页。
- **同一角色 / 同一场景自动归组**：
  - 角色名按 `-`、`·`、`（…）` 等后缀或「状态 / 形态 / 阶段 / 时期」字段识别状态；
  - 场景名按同一套后缀规则或「子场景 / 区域 / 分区 / 场景类型」字段识别区域，
    例如 `皇宫-主殿`、`皇宫·偏殿`、`皇宫（外景）` 归到「皇宫」；
  - 父行汇总全部状态/区域（整组勾选、展开/收起、整组进度），展开后缩进列出；分页按组切分，
    同一主体不会被拆到两页。道具不做分组。
- **角色面部参考图**：角色表「面部参考」列可上传一张脸（PNG / JPEG / WebP，≤ 8 MB），该角色的所有状态共用，
  生成时连同图片一起发给 Magpie 的 `/v1/images/edits`，并在提示词里追加面部一致性要求。
  参考图存在图片目录的 `参考图/` 下，项目里只记相对路径；「清除」只解绑，不删除文件。
- **历史生成图与主要图片**：每条资产保留最近 20 张历史（新→旧），编辑弹窗底部列出，点「设为主要」选定主图。
  表格结果列、弹窗预览、单张下载都取主图；每次重新生成会把新图设为主图。
  打开弹窗时会按「名称 + 类型」从账号生成记录回填最多 500 条里的旧图（不同项目的同名资产可能混入，属已知限制）。
- **批量下载所选**：工具栏按钮只下载所选资产的主图，没有图的自动跳过；
  浏览器可能询问是否允许下载多个文件，文件名为 `<资产名>-主图-<尺寸>-<时间>`。
- 风格设定页提供三套互不干扰的风格库（角色/场景/道具），每套可新建、编辑、删除、设默认。
  风格属于**当前项目**，不同项目可以各用各的。
- **风格库导出 / 导入**：风格库标题右侧的两个按钮可把三套风格与各自默认项导出为
  `画境-风格库-YYYYMMDD-HHmmss.json`（`format: huajing-styles`、`version: 1`）；
  导入按名称合并（同名覆盖描述、保留本地 id，新名称追加，不删除现有风格），
  文件里的默认项能按名称对上时会一并设为默认。单文件上限 2 MB。
- 生成时以风格描述为最高优先级，拼接在资产内容之前。
- 每项资产独立保存提示词、比例、风格、状态与结果；导入数据存在浏览器 `localStorage`。
- **自由创作的提示词草稿、画面比例、上次生成结果都会随刷新保留**（存在同一份本地数据里），
  用最大化编辑器修改后同样会立即写入，不会因为刷新丢字。
- **自由创作支持参考图（可多张）**：在提示词框里**粘贴图片**或把图片**拖进提示词框**，
  按顺序追加成参考图（最多 6 张）；工具栏不新增按钮。
  参考图沿文本框上边线排开、各自倾斜，**一半在线上一半被文本框盖住**：
  - 鼠标停在这张图的热区（含图片与文本框之间的空隙）→ 它上浮放大到整张露出
  - 点图 → 全屏预览，展开/收起有「从这张图长出去、再缩回来」的动画
  - 鼠标进到某张图的**右上角**才浮现玻璃删除按钮（圆形叉），整图悬停不出现
  - 几张挨得再近，抬起状态也会黏住当前这张（包括往右上角按钮走的那段空隙），
    不会一靠近按钮就换成旁边那张；删除按钮的可点范围比看到的小圆略大一圈
  - 加图后「描述你想看见的画面」这行标题收起，给图片让位
- 生成时把**多张参考图一起直传**给上游 `/v1/images/edits`（每张一个 `image` 字段）；
  提示词留空会用一句默认描述兜底。参考图只记相对路径与地址，刷新后仍在；
  单张 ≤8 MB，仅支持 PNG / JPEG / WebP。
- **AI 优化提示词**：提示词框右上角有「AI 优化」按钮，把一句简短的中文想法扩写成完整的生图提示词，
  结果直接写回输入框，可再手动改。纯文本扩写要求写足 300 字以上（400 字左右为宜），
  分成 3–5 个短段落、每段只讲一件事（主体 → 场景 → 构图与光影 → 色彩材质与风格），
  段落之间空一行：分段能让图像模型分出主次，压成一整段则所有词同权。
  结尾一段固定带负向约束（不要水印、文字、界面元素、多余肢体、畸形手指）。
  用户自己写得很长时按它的篇幅继续展开，不会为了压字数丢掉用户写的内容。
  接口是 `POST /api/prompts/optimize`（需要登录），
  由服务端调 Magpie 的对话模型完成；模型在桌面控制台「上游」页改（`MAGPIE_TEXT_MODEL` 只是默认值），
  超时用 `PROMPT_OPTIMIZE_TIMEOUT_MS`。
  **扩写是两轮**：先以 `temperature 0.85`、`max_tokens 2000` 写首轮草稿，
  再以 `temperature 0.3`、`max_tokens 1800` 让模型对照用户原始想法做一次终审——
  补齐漏掉的人/物/场景/道具、删掉同义反复、把空泛形容词换成可画的细节、修掉光影与构图的自相矛盾。
  终审失败、超时、或结果比草稿短 40% 以上时静默保留首轮，用户不会因此拿不到提示词。
  **带参考图时会先看图，再写改图指令**：已上传的参考图（按显示顺序，最多 6 张）先单独送一次
  视觉模型做观察（主体 / 构图 / 背景 / 光线 / 色调 / 风格 / 画面文字 / 可改目标），
  再把这份观察连同用户原话交给对话模型。改图指令按「底图是哪张 → 成片是什么样 → 哪些必须不动」
  三段写，先定最终画面再定改动；用户一次提多处改动就一起写，不再硬压成 80–220 字的短指令。
  **带图扩写也会先观察**：观察摘要按图号写进提示词，多张图会分工（图1提供长相、图2提供服装、图3提供画风）；
  观察成功后首轮不再重复上传图片，省一次图片传输。
  观察结果按图片内容哈希缓存 30 分钟，同一张图反复改措辞不会重复调用视觉模型；
  任一阶段失败自动退回「图片 + 提示词一次送出」的旧路径，用户不会看到多余报错。
  优化会等参考图上传完成再发起，上传失败就提示而不是悄悄丢掉图片。
  **风格约束不会被优化掉（v1.0.16）**：服务端先按分句抽出用户原文里的风格 / 媒介 / 色彩 / 质感 /
  构图 / 必须出现的文字 / 否定约束，模型成稿回来后逐条核对；缺了的用用户原词补在末尾
  （`风格与画面约束（保持不变）：…` / `不要出现：…`）。扩写与终审也不再无条件套电影分镜模板：
  插画、动画、平面、产品、3D 各按自己的语言写，不会给插画加焦段和胶片颗粒。
  补全只发生在约束之内，约束与补充冲突时删补充、保约束。
  长文本带「加上 / 换成」不再被当成长改图指令（≥90 字或多分句按带参考图的创作处理），
  避免整段描述被压成短指令、风格词一起消失。
  纯文本请求仍按创作模式扩写；带图的文本没有「改成 / 换成 / 去掉 / 加上」这类改动词时也按创作模式处理。
  响应带 `mode`（`edit` / `expand`），前端据此提示「已按参考图改写」。
  模型读不了图时返回 `VISION_UNSUPPORTED`，提示换多模态模型，不会退化成「假装看过图」的文本扩写。
  模型输出撞上 `max_tokens` 时返回 `UPSTREAM_TRUNCATED`（502），
  而不是把半句话当成功结果写回输入框。
- **控制台的「提示词优化模型」改成下拉列表**：打开控制台就自动从上游拉取可用模型，
  并标注是否支持看图（只认上游显式声明，不按模型名猜）。想用列表外的模型时选
  「自定义模型 ID…」手填。这条与上面的改图两阶段是配套的——选到只支持文本的模型时，
  控制台会直接提示改图会退化成纯文本优化。
- **改自己的名称**：头像菜单 →「修改名称」可以改自己的**显示名**（登录用的用户名不变）。
  名称在账号库里唯一，重名会被拒绝并给出提示；最多 24 个字，改完头像首字与菜单里的名字立即更新。
- **关于画境 / 检查更新**：头像菜单 →「关于画境 v1.0.13」显示当前版本，打开时自动检查一次，
  也可点「重新检查」；拿到最新版本号后，以版本公告版式列出该版本的更新说明与发布日期
  （已是最新版本同样可见），页面不提供下载入口。启动 6 秒后还会静默查一次，有更新时头像出现红点、
  菜单项显示「有新版本 vX」；同一标签页 2 小时内不重复检查。桌面端菜单里也有「检查更新…」

#### 意见反馈

- 入口在客户端右上角头像菜单 →「意见反馈」：类型分「缺陷 / 建议 / 其他」，正文 5–2000 字，
  提交时一并带上当前页面与版本号，方便定位问题。
- 反馈落在服务端 `data/feedback.json`（桌面端为 `<数据目录>/data/feedback.json`）；
  同一账号 60 秒内最多 3 条，超出会提示「提交得有点频繁」。
- **草稿不丢**：正文、类型、联系方式按账号存本地，关掉弹窗、切页签、刷新页面再打开都还在；
  提交成功后草稿自动清空。
- **历史与回复**：弹窗里列本人最近 20 条反馈，带状态（待处理 / 已处理）与管理员回复；
  提交失败的那条留在本地，可以原样重试，不用重打一遍字。
- 管理员在后台页「用户反馈」区块查看：未处理数量角标，状态 / 类型 / 关键词可组合筛选，
  内容点击展开整条，列表在自身容器内滚动；操作列可直接写回复（也可清空回复），
  再在「标记已处理 / 标记未处理」之间切换，处理结果与回复会同步到客户端。
- 最多保留最近 2000 条，超出后丢弃最旧的；旧格式数据（没有回复字段）读入时自动兼容。

#### 本地缓存按账号隔离

同一台电脑、同一个浏览器上换账号，**不能再看到上一个人的工作区**。做法与约定：

- 快照键带账号 id：`moying.assetStudio.v2.<userId>`（资产、风格、批量参数、
  自由创作草稿 / 比例 / 上次生成图、当前页签都在里面，并额外记一份 `ownerId`）；
  未完成任务的键同理：`moying.pendingJob.v2.<userId>`（值里也带 `userId`，双重校验）。
- **启动顺序是「先认人、再渲染」**：页面先等 `/api/auth/me` 拿到当前账号，再读该账号的
  快照并渲染。以前是同步读全局快照再渲染、身份后到，所以换账号会先把上一账号的
  草稿和图片画上屏，而且之后不再覆盖 —— 这就是「换账号还是上一个账号页面」的根因。
  身份校验失败（非 401/403）时页面保持空态并提示刷新，不会把旧内容当正常状态显示。
- **旧键 `moying.assetStudio.v1` 只在能证明归属时迁移**，两条证据任一成立即认领：
  1）快照里的 `activeProjectId` 属于当前账号（`GET /api/projects/:id` 查他人项目返回 404）；
  2）快照里上次生成的图片出现在当前账号的生成记录里（按路径比对，换 IP 访问也能对上）。
  两条都不成立就**原样保留、绝不猜测**。旧版 `moying.pendingJob.v1` 同理：
  用任务查询接口证明归属后才接回，否则不接。
- **退出登录保留工作区、清未完成任务**：快照按账号各自留存，下次登录还在；
  只删除当前账号的 `pendingJob`（停掉「后台仍在生成」的假状态）。
- 风格播种（服务端没有风格时用本地风格做初始值）现在只会写当前账号自己的，
  不会再出现「B 继承 A 的风格」。

#### 客户端登录页视觉规范

登录页（`web/login.html` + `web/src/login/login.css`）的令牌来自 `web/src/ui/tokens.css`，与工作台、后台完全同源：

- **同一套暖纸色系**：`--paper #f4f0e6` / 墨绿 `--moss #425a46`，与工作台一致；
  暗色 `prefers-color-scheme: dark` 下换成深纸底，主按钮反白（`--on-moss` 深墨色文字）
- **版式**：420px 单列卡片，品牌标（衬线「境」+ 墨绿圆角块）→ 标题 → 一句说明 →
  分段胶囊切换「登录 / 申请账号」。去掉了原来标题上方的全大写英文小标签
- **表单**：40px 输入框 + 标签在上；焦点是双环（边框转墨绿 + 3px 淡光环）而不是浏览器
  outline；密码框带「显示/隐藏」按钮（内联 SVG，不用 emoji）
- **提示位**：没有错误时显示一句引导语（如「忘记密码可以联系管理员重置」），
  出错时原地变红，不新增元素、不推移按钮（实测按钮位移 0.0px）
- **申请账号**：用户名 / 显示名（可选）/ 密码 / 确认密码，前端先按服务端同一套规则校验，
  提交成功后换成「申请已提交」态并回填用户名，点「返回登录」直接进入登录态
- **对比度**：说明文字 5.55:1、字段提示与页脚 4.6:1（暗色 7.14 / 5.08），均 ≥ 4.5
- **移动端**：390px 下卡片 358px 贴顶排布，无横向溢出；触控目标 ≥ 44px

#### 客户端视觉规范

与桌面控制台、登录页共用一套思路（任务优先、精确克制）。令牌统一在 `web/src/ui/tokens.css`（两页共用，暗色只在那里改值），控件在 `web/src/ui/components.css`，工作台样式按职责拆在 `web/src/batch/*.css`：

- **视觉令牌**：保留暖纸色、墨绿与陶土橙品牌色，统一 `--surface-raised/subtle`、边框、圆角与控件高度；外壳只留一层轻边界和淡投影，内部工作区用细线与低明度差分层，不叠卡片阴影。字号只用 12/13/14/16/20/28 六档，间距为 4 的倍数
- **页面外壳不做入场淡入**：`opacity: 0` 起始的容器动画在窗口被遮挡、最小化或截图取景时会停在首帧，整页看起来是空的；微动效只留在弹层、缩略图与状态胶囊上
- **顶栏与导航**：42px 品牌标 +「画境 / 资产创作工作台」组成紧凑顶栏；六个主入口使用下划线指示当前页，资产数量保留等宽数字，窄屏可横向滚动
- **文字与控件**：正文和表格主要内容使用 12–14px，辅助信息使用 11–12px；按钮、输入框和选择器统一 40px 标准高度，焦点环、选区、光标和滚动条从调色板取色
- **批量工具栏**：第一行放搜索与选择，第二行放画幅/风格/并行参数和生成/下载操作；所有原操作保持不变，宽表只在自身容器内横向滚动
- **自由创作**：提示词表单与画面预览为并列主工作区，输入、比例、生成、进度形成明确顺序；空态使用内联 SVG，下载/最大化仍只在有图后可用
- **自由创作标题**：标题模型读取最多 6,000 字提示词，从主体与关键动作、服饰、道具、场景或时间中概括 2–8 个汉字；拒绝直接截取提示词片段、文档栏目和纯风格词。纠正轮会携带上一次不合格标题，模型关闭或不可用时使用同一规则的本地语义兜底，纯英文标题最多 16 个字符；设计稿会优先提取“单体阴影猎手角色设定图”这类明确主体，数量词仅按“数词 + 量词”剥离，避免把“四足猫”误删为“足猫”
- **弹层与风格页**：风格类型切换、列表和编辑器复用同一套表面与控件；资产弹窗、项目抽屉、提示词编辑器和生成记录统一圆角、间距、关闭按钮及滚动行为
- **提示词悬浮按钮**：只在鼠标进入输入框右上角热区（右 150px × 上 56px）时浮现，
  不再一进输入框就出现；键盘 Tab 聚焦按钮时同样显示
- **滚轮不外溢**：生成记录面板的滚动区设了 `overscroll-behavior: contain`，
  再用「原生优先」的滚轮守卫兜底：方向与速度全部交给浏览器原生滚动，
  只在**已经到顶/到底还继续往外滚**时 `preventDefault`，所以不会带动后面的页面，
  也不会和系统里的反向滚动设置打架（早前版本手动 `scrollTop += delta`，
  方向取决于自己算的增量，增量单位和浏览器对不上时就会「滚轮往下、内容往上」）；
  指针落在面板标题或搜索框上时把滚动转交给列表；列表本身不可滚时照常滚页面
- **移动端**：680px 以下隐藏重复品牌副标题，操作按钮换行，工具组按内容换行；自由创作改为单列、主生成按钮通栏，表格保留内部横向滚动，页面本身不出现横向溢出
- **暗色主题**：`prefers-color-scheme: dark` 下统一使用深纸底与三级深色表面，覆盖卡片、表单、表格、弹层和玻璃按钮；正文与辅助文字保持清晰对比，字重整体调细一档抵消黑底白字的光晕
- **生成中刷新不会丢结果**：提交时前端生成一个任务 ID 并存本地，服务端按该 ID 记录任务状态
  （`GET /api/images/jobs/:id`，仅本人可查）。刷新后页面自动接回进度条并轮询，
  生成完成即显示图片；任务过期或服务重启过则提示重新生成。
- 工具栏的**批量比例与批量风格**按资产类型分别记住，刷新页面后保持上次选择。
  标题下的说明会显示当前批量比例；点「应用到所选」会同时套用比例与风格。
- **风格库存放在后端** `styles.json`（可用 `STYLE_LIBRARY_PATH` 改路径），
  因此换浏览器、换机器打开同一地址都能读到同一份风格；`localStorage` 仅作为离线兜底。
- 批量生成默认并行 5；在工具栏把**并行数**调到 1–8（不超过后台设置的全局上限）即可改变，
  前端用同样多的 worker 分发任务，服务端闸门按当前上限放行。并行时队列面板会同时显示多张进度。
  在桌面控制台调整上限后，刷新批量页即可看到新的可选值。
- **每条资产有独立的进度条**。状态列显示该条资产自己的进度与阶段
  （正在理解画面 → 搭建构图 → 细化光影 → 完成渲染 → 接收图像 → 即将完成），
  排队中的资产显示队列位置，等待时进度条为空但可见。上游生图没有进度回调，
  这里的百分比是按阶段推进的模拟值，完成后会跳到 100%。

## 生成画廊与自动分类

- 生成图片会登记为独立 `imageId`，提示词、模型、尺寸、来源、分类结果和当前磁盘路径写入 `data/gallery.db`（SQLite 文件格式）。旧路径保存在别名表中，图片移动后项目、历史记录、旧书签和提示词改写仍可通过原地址访问。
- 桌面控制台「画廊自动分类」可以选择服务端分类模型、未分类触发数量、每批处理数量、最低置信度，以及是否只在本机没有生图任务时运行。分类模型来自当前上游模型目录，优先使用明确声明支持图片输入的模型。
- 新图片先进入待分类状态。未分类数量达到阈值后，后台只处理未分类图片；低置信度或无效结果进入 `review/未分类`，原文件保持可访问。分类成功后文件移动到 `generated/gallery/<分类ID>/<年月>/<名称>-<短ID>.<扩展名>`。
- 分类移动带有 `storage_moves` 日志、旧路径别名和启动恢复逻辑。缩略图存放在 `data/gallery-cache/thumbnails`，以 `imageId` 命名，原图移动时无需迁移缩略图。
- 画廊页面 `/gallery.html` 对所有已登录账号开放，可以按分类、来源和提示词搜索，查看完整提示词并下载原始文件；未登录请求返回 401。`参考图/`、`参考图-待审核/` 和捏脸内置素材不会进入共享画廊。
- 画廊长列表向下滚动后显示“回到顶部”按钮，点击平滑返回页首并自动隐藏，同时遵循系统“减少动态效果”设置。
- 提示词优化模型、卡片标题模型和画廊分类模型均可设置思考等级。桌面控制台只显示当前模型在 `reasoning_levels` / `supported_reasoning_levels` 中显式声明的等级，实际调用时通过 `reasoning.effort` 传给上游；未声明可选等级或未选择等级时不额外发送思考参数。
- 模型能力只读取上游显式字段：`capabilities.vision`、数组或对象形式的 `modalities` / `input_modalities`，以及 `capabilities.reasoning` 或顶层 `reasoning` / `reasoning_levels` / `supported_reasoning_levels`。未声明能力时保持未知，不按模型名称推断。
- 端到端验证：`npm run test:gallery`（登记、阈值、移动、旧路径兼容、共享访问、提示词与下载），`npm run test:gallery:ui`（画廊列表、详情、搜索、缩略图和移动端布局），`npm run test:reasoning:ui`（模型切换后的思考等级选项），`npm run test:packaged`（解压目录版运行、SQLite、WASM 与原生缩略图依赖）。

## 环境变量

见 `server/.env.example`。常用项：

```text
HOST / PORT                后端监听地址与端口（局域网访问设 HOST=0.0.0.0；PORT 被占用时桌面端会自动顺延）
PUBLIC_BASE_URL            对外地址；留空按请求 Host 推断
MAGPIE_BASE_URL            上游 Magpie 网关，默认 http://127.0.0.1:3425（后台保存过 settings.json 后以文件为准）
MAGPIE_IMAGE_MODEL         生图模型，默认 codex/gpt-image-2
MAGPIE_TEXT_MODEL          自由创作「AI 优化提示词」的对话模型，默认 auto/deepseek-v4.1-flash（桌面控制台「上游」页可改）
PROMPT_OPTIMIZE_TIMEOUT_MS 提示词优化的上游超时，默认 60000
IMAGE_CONCURRENCY          同时打向上游的生图请求上限，默认 5（1–8）；后台保存过 data/concurrency.json 后以文件为准
IMAGE_TIMEOUT_MS           单次生成超时，默认 300000
MAX_PROMPT_LENGTH          提示词上限，默认 12000
STORAGE_DIR                图片存储目录，默认项目根 generated/
STYLE_LIBRARY_PATH        风格库目录（每账号一份 <userId>.json），默认项目根 styles/
USER_DATABASE_PATH        账号库文件，默认项目根 users.json
USAGE_DATABASE_PATH       生图统计文件，默认项目根 usage.json
PROJECT_DATABASE_PATH     项目库文件，默认项目根 projects.json
SESSION_SECRET            会话签名密钥，留空则每次启动随机生成（会话令牌已落盘，不影响登录状态）
SHUTDOWN_TOKEN            优雅退出令牌，留空则不注册 POST /api/shutdown（桌面端每次启动注入随机值）
ADMIN_SETUP_KEY           引导创建首个管理员的管理密钥，留空则禁用引导
CORS_ORIGINS              允许的前端来源（已改为自动放行回环与私有网段，此项保留兼容）

APP_VERSION               当前版本号；桌面端注入 app.getVersion()，留空则读 server/package.json
UPDATE_REPO               更新检查的 GitHub 仓库（owner/repo），默认 ikun1946/mpimage
UPDATE_FEED_URL           自定义更新源 JSON 地址；非空时优先于 GitHub，
                          格式 { version, notes?, downloadUrl?, pageUrl?, publishedAt? }
UPDATE_TOKEN              访问 GitHub 的令牌；公开仓库留空即可，私有仓库或触发限流时再填
UPDATE_CHECK_DISABLED     设为 1 则完全不联网查版本，默认关闭（离线环境用）
```

更新检查的默认行为：源为 `https://api.github.com/repos/<UPDATE_REPO>/releases/latest`，
资产优先取名字含 `setup`（不区分大小写）的 exe，其次 `portable`；成功结果缓存 10 分钟、失败 60 秒，
同一时刻只发一个请求、8 秒超时；失败不抛错，只在返回里带中文 `error` 文案。

## 依赖

- 无需安装 `ffmpeg`：图片按上游原生尺寸直接交付，不做缩放或裁切。
- 端口默认：后端 8787，前端 5173。桌面端启动时如果 8787 被其他程序占用，会自动改用后面的空闲端口。
