# yohaneowo-bot

个人用的 Discord bot（`index.js`）和 LINE bot（`line.js`），Node.js + discord.js 14。功能：资产查询（`/portfolio`，不主动发送）、链接解析（Discord 自动解析需在频道用 `/auto-parse on` 订阅；`services/media.js` 与 `services/sites/`；设了 `LINKHUB_API_URL` / `LINKHUB_API_KEY` 时先问 LinkHub（`../LinkHub`，`services/sites/linkhub.js`），失败才退回站内解析器）、动态语音频道、语音停留记录、电影推荐（`services/movies/`）、DotaHub 死亡地图私讯（`services/dota/notify.js`：每分钟取 admin 的 `/internal/dota/notifications`，私讯这场天梯的死亡顺序，附网站 `/api/dotahub/deathmap` 画的图，送出或私讯关闭都回报 `/sent`）。用户说明在 `README.md`。

管理后台是另一个 repo：**yohaneowo-admin**（`../yohaneowo-admin`，FastAPI + Vue）。bot 把群组、日志、资产、语音记录、依赖清单上报给它，见下方「与 admin 对接」。

各功能的使用者入口、程序位置、验证方法与踩过的坑见 `docs/feature-map.md`（功能地图），改之前先看；新增或搬动功能时同步更新它。

## 工作约定

- 用中文回复。代码注释用英文，风格跟周围一致。
- 这是**原始码公开的 repo**（PolyForm Noncommercial 1.0.0：非商业免费，商业用途需另行授权，见 README 的「授权」一节；不要称它「开源」）：文档、注释、commit 讯息不写个人资讯或金钥。复制第三方程式码或加入素材前，先确认它的授权允许商业版一起使用。
- 代码风格以 ESLint 为准（tab 缩进、`brace-style: stroustrup`），改完跑 `npx eslint .`。Prettier 跟 ESLint 冲突时听 ESLint。
- 用户用 SourceTree 管 git。做事分界（2026-11-17 起；2026-11-22 确认 Claude Code 与任何 agent 直接在 repo 里工作也适用）：可撤回的事先做完再报告；本地 commit、push `develop`、上线 dev 不用问。仍要先问用户：合并或上线到 `main` 与正式站（下一条的修复类常设例外除外）、git push 到 `main`、花钱、对外发文、删档、动 Cloudflare／DNS、改线上 key／额度；合进 `main` 要用户在 dev 看过并明说「合并／上线／发布」。完成要附验证证据，并写清怎么回退；仍要过部署闸门（一次一个建置、可用内存够、避开 02:00–03:45、看队列；正式站一次只部署一个 app：admin → site → bot）。commit 讯息用中文摘要，结尾加 `Co-Authored-By`。
- 分支：`develop` 是测试版（测试 bot），`main` 是稳定版。两个都在 Coolify 上自动部署：push `develop` → `yohaneowo-bot-dev`（Doppler `stg`，LINE 在 `line-dev.yohaneowo.com`，连 admin 的 dev 部署），push `main` → `yohaneowo-bot`（Doppler `prd`）。发布稳定版 = 用户在测试 bot 上确认后，把 `develop` 快进合并到 `main`；**没有用户确认不要合并进 `main`**。**常设例外（老板 2026-11-19）**：「反馈→重现→修复」流程里的 bot 修复，若 ① 已重现成功并留有证据（字节数、秒数、版本）、② 维护员_Tess 独立复核通过，上线稳定版不必再问老板；上线前通知秘书或 King（通知不是批准），部署闸门照旧。不适用：新功能（含反馈收件功能本身）、还没重现的防护性修改（仍要老板逐次点头）、别的项目。
- `node_modules` 有一部分还被 git 追踪（历史遗留），**永远不要 stage `node_modules/.package-lock.json`**；也尽量不要装新套件，能用 `fetch` 直接调 API 就不加 SDK。
- 密钥在 Doppler（项目 `yohaneowo-bot`：`dev` = 本机跑测试 bot 用，`stg` = Coolify 上的测试 bot，`prd` = 稳定版；`dev` 和 `stg` 是同一个 Discord 测试 bot 的 token，不要两边同时跑），不再用 `.env` 文件；npm 脚本都包在 `doppler run` 里。不要印出值（`doppler secrets` 会印出，用 `--only-names`）。要确认某个变量有没有设，只看「有没有值」。新电脑先 `doppler login`，再在本目录 `doppler setup`。Git Bash 里执行 `doppler` 要加 `env -u PWD`（它会读 Unix 格式的 `PWD`，找不到登录状态）。`config.json` 只有 clientId / guildId。
- `data/`（动态语音、电影推荐、向量缓存）是 gitignore 的执行资料；Docker 里由 `bot-data` volume 保存。

## MindHub vault（开发纪录同步）

站长的第二大脑在 `../mindhub-vault`（私有 repo，Obsidian + obsidian-second-brain），那边的对话负责整理 `wiki/`。开发这边只往它的 `raw/` 送资料、需要时读它，**不写它的笔记**：

- **上线后同步**：合并进 `main` 上线后，或用户说「同步到 vault」时：
  1. 跑 `python ../mindhub-vault/tools/dev-export.py`（增量汇出各项目的对话、文档、开发计划、提交纪录、Claude 记忆档到 `raw/`，旧日期的对话不动，最后扫密钥；`--dry-run` 先看会写哪些）。
  2. 在 `../mindhub-vault/raw/inbox/` 写一份 `YYYY-MM-DD-HHmm-<项目>-开发小结.md`（frontmatter：`source: <项目> 开发对话`、`date`、`kind: 开发小结`）：上线了什么、做了哪些决定和理由、踩到的坑、冒出来的新点子、用户嫌弃或纠正过的做法。只写事实，不写密钥。
  3. 跟用户说一声，由 vault 那边的对话「整理 inbox」。
- **规划前可以读**：新功能、重做、改架构之前，先看 `../mindhub-vault/index.md` 和相关的 `wiki/projects/`、`wiki/decisions/` 笔记（过去的决定、被否决的做法、用户的偏好）。只读。
- **不要**：改 `wiki/`、`index.md`、`_CLAUDE.md` 或任何既有笔记；改 `raw/` 里已有的旧档（只能由 `dev-export.py` 更新）；在 vault 里 `git commit` / `pull` / `push`（Obsidian Git 每 10 分钟自动同步，抢着操作会撞上它的提交）。

## 验证

改完要交证据（`npm test`、`npx eslint .`、按改动范围追加的检查、不碰 `prd`、不另开第二个 bot）：见 `docs/verification.md`。

## 链接解析的退回与重试

`services/media.js` 里每个站点的 fetcher 都包在 `withFallbackChain()`（`services/sites/chain.js`）里：LinkHub → 站点自己的解析（**Facebook 例外**：本机 yt-dlp 的影片 → LinkHub → 链接预览，因为 LinkHub 的 Cobalt 会取页面里第一个视频，给出别支影片；见 `chain.js` 的 `first`）→（YouTube、TikTok、B 站）遇到空影片档时用 yt-dlp 的另一组参数再试一次。**退回只能放在 `chain.js`**，不要在站点代码里另加；次数、时限、熔断与冷却的规则见 `docs/verification.md` 的「空影片自动重试契约」。

## 常用指令

| 指令 | 用途 |
|---|---|
| `npm run dev` | 用 Doppler `dev` 配置同时启动 Discord bot、LINE bot、XHS-Downloader 和 Cloudflare tunnel |
| `npm run deploy:dev` / `npm run deploy` | 注册 slash 指令（测试 / 稳定）。新增或修改指令定义后要跑 |
| `npm run docker:dev` / `npm run docker:release` | 用 buildx 构建并推 `:dev` / `:latest` 到 Docker Hub（`scripts/docker-publish.js`）|

改了程序要提醒用户重启 `npm run dev`；改了指令定义要提醒跑 deploy。测试时不要用正在运行的 bot token 另开一个实例。

## 与 admin 对接

- bot 端全部集中在 `services/adminApi.js`：`POST {ADMIN_API_URL}/api/v1/bot/internal/...`（依赖清单走 `/api/v1/project/internal/...`），请求头 `X-Bot-Token` = admin 的 `BOT_API_TOKEN`。
- 一律 best-effort：admin 挂了只记 warning，bot 照常运作。日志类（解析、运行、语音）进内存队列批量送，失败会重试；超出 `LOG_QUEUE_LIMIT` 丢最旧的。
- **AI 调用一律经过 `services/aiUsage.js` 的 `callAi('messages' | 'embeddings', { feature, body, timeoutMs })`**：请求体原样交给 admin 的 AI 转发接口（`/api/v1/ai_usage/internal/ai/*`），admin 用自己保管的 Anthropic / Voyage key 调用，并直接写进「AI管理 → AI调用日志」（失败的也记，token 照样收费；Voyage 的 429 不收费、不记，由 bot 等待重试）。bot 没有 AI key。替某人做事的流程包在 `withAiCaller({ platform, id, name, avatarUrl, trigger }, …)` 里，费用就算在那个人身上；多人共用的调用（例如新片的向量）用 `SYSTEM_CALLER`。
- 栏位长度要跟 admin 的 Pydantic schema（`max_length`）一致，超长的在 bot 端先截断，否则整批被拒。`LOG_BATCH_SIZE` 对应 admin 的 `MAX_LOG_BATCH`。
- 环境分开：测试 bot（Doppler `dev`）→ 电脑上的测试版 admin；稳定 bot（NAS，`compose.nas.yaml`）→ NAS 上的 admin（网络 `yohaneowo-admin`，网址 `http://yohaneowo-admin-web`）。**不要让两个 bot 上报到同一个 admin**，群组同步会互相覆盖。

### 新增一种上报（两个 repo 都要改）

1. admin：在 `backend/app/plugin/module_bot/<名称>/` 加 model / schema / crud / service / controller（含 `...InternalRouter`），生成并套用迁移，菜单加进 `sql/sys_menu.json` 再跑 `seed_menu`，前端加 API 和页面。细节见 admin 的 `CLAUDE.md`。
2. bot：在 `services/adminApi.js` 加函数（日志类就加进 `LOG_PATHS` / `logQueues`），在功能代码里调用。
3. 两边一起测：开一个临时 admin 实例（别动用户正在跑的那个），确认资料真的写进数据库，测完删掉测试资料。

## 多个对话同时工作

用户可能同时开着好几个 Claude Code 对话（这个 repo、admin repo）。

- 需要对接的功能，在同一个对话里把两边一起改完（另一个 repo 用 `/add-dir` 加进来），不要分开在两个对话各做一半。
- 同一时间只让一个对话改同一个 repo。开始改之前先看 `git status`：有不是自己做的未提交改动，就是别的对话正在改，不要覆盖，也不要把它们混进自己的 commit。

## 电影推荐（`services/movies/`）的已知结论

- 观影档案（Trakt 帐号、地区）在网站 yohaneowo.com/moviehub 上建立，存在 admin，以网站帐号为主、Discord 为可选关联；`/movie subscribe` 只会对 admin 发 `PUT /internal/movies/subscribers/{discordId}` 开启每日推荐，404 表示这个 Discord 还没有档案（回 `${SITE_URL}/connect/discord` 链接：网站按登录状态决定用 Discord 登录还是把 Discord 关联到当前帐号，之后授权 Trakt）。`/movie unsubscribe` 只关推荐，不删档案。
- `/movie recommend`（`services/movies/picks.js`）：随机推荐一部没看过的电影，公开回在频道。推荐池、每天 3 次的额度、30 天不重复、Trakt 写入都在 admin（`movie/recommend.py`，接口 `/internal/movies/picks/*`），bot 只画卡片（Components V2）和处理按钮：`pick:want|seen|next|rate:<pickId>:<userId>`，只有发起人能按。要用这个功能必须在网站授权过 Trakt（admin 回 403 `traktRequired`）；想看 → Trakt watchlist，看过了 → 没评分就吐槽并弹 1–10 菜单再写评分和观看记录。
- 口味资料（`taste.js` 的 `loadTaste`）由 admin 的统计同步算好存着（最多一天前），bot 不再自己从 Trakt 算；新订阅第一次同步完成前推荐会先跳过。观影统计也由 admin 同步，没有独立 worker。
- 外部资料一律经 admin 代查：`tmdb.js`、`trakt.js`、`wikipedia.js` 只把请求转给 admin 的 `/internal/movies/sources/*`（admin 持有 key、计用量与额度，见 admin「接口管理 → 第三方接口」）。新增 TMDB / Trakt 路径时，admin 的 `sources/*.py` 白名单也要加。

- 排名用规则（`taste.js`）。Voyage 内容向量（`embeddings.js`、`similar.js`）用真实资料实测过，排名没有比规则准，所以只用来给 AI 找「最像的历史作品」。
- AI 默认 Sonnet（`judge.js`）。Haiku 试过：会拿 TMDB 大众评分跟用户的个人平均分比较、漏挑重点影人，判断明显较差。
- 「预测你 X 分」是 AI 自己填的数字，没有校准过。
- 特殊版本（IMAX、4DX、ScreenX…）：IMAX、CJ 4DPLEX、IMDb 都挡程式，TMDB 也没有这类资料。所以 `wikipedia.js` 用 TMDB 的 Wikidata 编号找到英文维基条目，挑出提到版本的句子，交给同一次 Sonnet 判断（只能根据句子，不准凭记忆：候选片多半比模型的训练资料新）。上映提醒时，如果句子变了，就用 Haiku 重新读一次（`extractFormats`）。Wikimedia 请求要排队、间隔，太快会被挡。
