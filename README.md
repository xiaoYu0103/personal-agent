# Personal Agent · 四层记忆

[记忆设计准则（已采纳）](docs/MEMORY-PRINCIPLES.md) · [四层架构与升级手册](docs/MEMORY-REFACTOR.md)

## 从新电脑开始开发

需要 Git、Node.js 24.24.0 和 pnpm 11。执行本地 ask、Dreaming 和完整测试还需要 macOS 的 sandbox-exec 或 Linux 的 bubblewrap，以及 Bash、Python 3 和 ripgrep。Windows 可继续作为 SSH 客户端，完整测试请在受支持的宿主上运行。以下步骤使用隔离测试数据，不需要个人记忆库、模型凭证或服务器权限。

```powershell
git clone https://github.com/xiaoYu0103/personal-agent.git
cd personal-agent
pnpm install --frozen-lockfile
pnpm test
node --test board/auth.test.mjs
```

在 macOS 或 Linux 使用独立的 DSH 运行目录与模拟模型验证原生工具。

```sh
runtime="$(mktemp -d)"
npm install --prefix "$runtime" --ignore-scripts --save-exact @deepseek-ai/dsh@0.3.0-rc.4
export DSH_BIN="$runtime/node_modules/@deepseek-ai/dsh/lib/bin.js"
export BRAIN_DSH_BIN="$DSH_BIN" TEST_AGENT_PLAN=0
node test/dsh.smoke.mjs
node test/ask.smoke.mjs
node test/fallback.smoke.mjs
```

个人数据和部署参数不随代码分发。不要在生产库上做开发测试。项目采用 [MIT 许可证](LICENSE)，package.json 的 private 字段防止误发 npm。

## 使用方式

手机查看 [只读观察看板](board/README.md)。首次配对后可在同一浏览器保留登录 30 天。

默认在本机运行，也可配置 [SSH 私有云模式](docs/CLOUD.md)。先运行 `.\brain.cmd status` 检查 transport。云端模式下 recall 也会把查询发到个人服务器。下文的本机读写、完整管理命令和本机启动方式仅适用于本地模式。

一个独立的 DSH Bundle。平时使用 Codex、DSH 或终端，按需记下经历和查找过去的决定。用 ask 让 DSH 按需阅读 Markdown。离线查找和普通补发不请求模型。普通经历在 remember 返回前写入正式 Markdown 并单独提交到记忆仓库。手动候选、核心认知和目标需显式发布。

[产品需求](docs/PRD.md) · [当前架构](docs/MEMORY-REFACTOR.md) · [进度及未完成项](PROGRESS.md) · [可选 Skill](skills/personal-memory/SKILL.md)

## 原生工具与权限

每次问答和整理使用同一已发布版本的临时文件副本。DSH 提供原生 bash、read，整理时再提供 write、edit。可用 Python、rg、awk、管道和临时脚本。模型不能访问真实 .git、宿主令牌和未发布内容。未通过隔离自检时停止。详见[执行与发布边界](docs/MEMORY-REFACTOR.md)。

## 自然语言提问

在宿主运行时，从本目录调用以下命令。

```powershell
.\brain.cmd ask "当时为什么选这种存储方案？"
.\brain.cmd recall "存储" --tag personal-agent
```

- `ask` 将问题交给独立的 DSH 会话。模型可直接读取 journal/YYYY/MM/DD.md，或用 rg、find、awk 和管道跨文件检索。notes/、wiki/ 和 MEMORY.md 默认按需查阅。返回 answer、根据输出匹配的 sources 和含命令、版本与退出码的 trace。问题和命令输出会发给火山 Agent Plan，DSH 在本机保存会话。仅用于允许外发的资料。
- `recall` 按文字、标签和日期在本地查找，包含尚未发布的经历。对不能外发的内容，可由当前客户端使用多个短词查找，再用 read 按 ID 核对。
- 普通记录只写 journal。周视图按需计算。地址中 #exp_ 后缀是本程序的记录定位符。复制地址时保留后缀。

## 在 Windows 上试用

双击 [start.cmd](start.cmd)，等待 `Personal Agent ready`。它使用本机隔离的 Node 24.24.0 和 DSH 0.3.0-rc.4。保留窗口，在本仓库另开 PowerShell，运行下列命令。按 Ctrl+C 停止宿主。首次使用建议先查看状态。

```powershell
.\brain.cmd status
.\brain.cmd remember "选用 Markdown 方便用 Git 回顾决策" --key demo-01 --source manual --date 2026-12-18 --kind knowledge --title "知识库存储" --tag 设计 --review
.\brain.cmd recall "决策"
$batch = .\brain.cmd stage | ConvertFrom-Json
.\brain.cmd diff $batch.id
```

检查差异，确认继续才运行以下命令。若不想发布，执行 `.\brain.cmd discard $batch.id` 可退回待整理队列。放弃后原文仍可查询，自动任务会跳过这些记录。下次手动 stage 会重新纳入这些记录。

```powershell
.\brain.cmd publish $batch.id
.\brain.cmd review 2026-12-18
.\brain.cmd week 2026-12-18
.\brain.cmd batches
```

- `remember` 的键唯一标识一次经历。同键同内容重试返回相同 ID，改正事实用新键、新记录。返回的 status 为 published 时可由 ask 查到，version 是对应的 Git 提交。review 表示等待审核，pending 表示已保存但未发布，解决阻塞后可用原键和相同参数重试。正文也可经 UTF-8 标准输入传递。来源用不透明标识，避免提交机密。不要用 Shell 拼接不可信输入。
- `recall` 返回摘要。用 `read ID` 读全文。笔记的 `entries` 列出可回查的原始经历，`related` 和 `backlinks` 表示关联。可用 `--tag`、`--date`、`--limit` 筛选。
- `history "知识库存储" --from 2026-01-01 --to 2026-12-31 --limit 30` 从已发布的日记中查找跨期经历，日期含首尾。用同一标题记录同一主题。latest-in-range 是筛选结果中的最近一条，不能据此断定计划已执行。total 大于返回数时可按月缩小范围。
- `stage --limit 20` 按入队顺序取最多 20 条，范围为 1 到 100。一次只保留一个待审批次。没有新记录时返回 empty。下一批不会混入当前候选。
- `journal` 是默认类型。指定 `--kind episode|knowledge|goal` 时同时提供 `--title`，类型不决定存储位置。核心认知用 `--kind core`。已有笔记可用 `--related ID` 关联。
- 外部编辑后查询会检查文件。要发布候选，需先检查并独立提交人工改动。基线已改变时放弃旧候选再生成。`reindex` 重新解析文件。手写文件若需移动后保持 ID，请在 YAML 头中声明唯一的 `id`。重写带元数据的文件会重新格式化 YAML 头。

## Dreaming

日常整理与深度回顾共用应用根目录的 [DREAMING.md](DREAMING.md)。它说明记忆的用途、如何纠正过时认识、怎样逐渐理解用户及何时允许遗忘。模型可以自由选择主题、目录、表达方式和跨层关系，也可以决定本轮零改动。

| 模式 | 本地预览 | 确认外发后执行 |
|---|---|---|
| 日常整理 | `brain dream` | `brain dream --send <preview>` |
| 深度回顾 | `brain dream --deep` | `brain dream --deep --send <preview>` |

在运行记忆宿主的 macOS 或 Linux 上调用。仓库内可用 `node dist/cli.js` 代替 `brain`。普通 SSH 设备无整理权限。升级 V1 先完成[离线迁移](docs/MEMORY-REFACTOR.md)。用户暂存记录仍由 `stage` 处理。

日常整理只在有日志变化时运行。深度回顾可在日常整理已完成、没有新日志时重新审视长期理解。两者独立记录进度，共用一个候选位置。已有候选时先查看 `brain diff <ID>`，确认后选择 `brain publish <ID>` 或 `brain discard <ID>`。

仅在 ready 时用对应模式和本次 preview 发送。模型可查阅整个已发布副本，问题与选读内容会发往 Agent Plan。预览后若更改准则或输入版本，需要重新预览。定时执行、自动发布和默认注入分别控制，默认关闭。设置 `BRAIN_DREAM_PUBLISH=1` 后，获准的定时任务通过校验即提交到记忆库。手动整理仍生成候选。[运行细节与独立授权](docs/MEMORY-REFACTOR.md#可选自动化)

## 本机数据与权限

- Windows 启动脚本默认使用同级 `personal-brain`。可用 `BRAIN_VAULT` 指定专用的受信任 Git 仓库。已有仓库需有初始提交。空目录会自动初始化。
- `BRAIN_HOME` 默认是用户目录下的 `.personal-agent`。每个运行目录只绑定一个知识库。请同时保护并备份知识库和 `runtime.sqlite`，备份前停止服务。原始经历仍留在运行库，删除 Markdown 不代表彻底删除原文。
- 宿主只监听 127.0.0.1，端口和本次令牌保存在运行目录的 `host.json`。能读取该文件的本机程序可操作记忆。请勿共享该目录。只允许一个宿主，未实现多机访问。
- 不导入历史会话，不注册系统启动项，不修改 Codex 或日常 DSH 配置。Skill 通过独立脚本安装。此目录下的 `.dsh` 仅供本地个人 Profile 使用。

## 可选功能

普通记录即时发布，无需调用 dream 或模型。工作区有未提交修改时会保留待处理记录，不覆盖人工修改。默认在启动时和每 60 分钟重试，最多 20 条。core、goal、--review、--replaces 和同主题不同内容的 knowledge 先单独暂存，普通记录继续处理。用 inbox 查待办。待审候选不阻塞普通记录。基线变动后需放弃旧候选并重新生成和检查差异。设置 BRAIN_INTERVAL_MINUTES 为 0 可关闭定时重试，1 到 1440 可调整间隔。宿主关闭期间没有后台进程。

在本目录运行 `.\install-clients.ps1` 预览 Codex 与 DSH 的全局 AGENTS.md 和 personal-memory Skill 路径。确认启用后加 `-Apply` 并新开会话。已有文件不同会停止，避免覆盖。移动仓库后需检查 Skill 内的绝对路径。

[全局指令](skills/global-memory.md)和[采集规则](skills/personal-memory/SKILL.md)按独立事件记录。简单事实可一句说清，复杂决定保留背景、取舍、验证结果和遗留问题。首句优先说明状态，跨会话只补重要变化，不扫描旧会话。升级已有安装时只合并个人记忆段和 Skill 通用部分，保留本机 CLI 路径、权限限制及其他指令。

### 更正与撤回

- 已经确认的新决定使用 remember 并指定 --replaces exp_ID，保留旧记录的标题和标签。发布后默认检索排除被替代项。history 保留旧证据。没有确认的内容应先用 --review。
- withdraw exp_ID 生成撤回候选。查看 diff 后 publish，或 discard 取消。发布后日记移除该条，引用该 ID 的派生页整体退出当前版本，请先核实同页其他内容。Git 旧版本、运行库与原始会话不被擦除。重复来源各有 ID，撤回一个来源不删除其他来源。
- 手工修正生成的记录应编辑日记中对应正文，保留来源行。更正会反映在检索和 read 中。手工编辑不会自动修订派生内容，优先用 --replaces。
- week 返回按主题汇总的 digest，followUp 仅提示可能仍需跟进的记录。状态由来源核实。

### DeepSeek 官方备用线路

运行 `.\enable-fallback.ps1` 交互输入密钥，验证模型权限后以 Windows 当前用户 DPAPI 加密保存在 BRAIN_HOME 下的 deepseek.dpapi。移走该文件并取消可选的 BRAIN_DEEPSEEK_API_KEY 环境变量可关闭降级。环境变量优先。不使用全局 DEEPSEEK_API_KEY。

启用后，ask、已确认发送的 plan-review 优先使用火山。DSH 报告限流、网络传输失败、流中断、模型超时或服务端错误时，CLI 提示并用 DeepSeek 官方 deepseek-flash 从头重试一次。备用服务会收到问题和复盘材料，ask 也可按需读取目录和正文。鉴权错误、主动取消、进程超时不切换。Dreaming 和 reflect 不经过该线路。

每次备用推理与 reflect 共用本地每月 150 元预算，按[峰时价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)预留约 2.13 元，收到用量后按每百万输入 2 元、输出 8 元保守估算，无用量时保留预留额。实际收费以服务商为准。

### 用已有 Agent Plan 做复盘

启动 start.cmd 后，在 PowerShell 中先查看将发送的日记摘要。确认允许外发后执行第二行。发送时必须携带预览指纹。内容变化则拒绝发送。

```powershell
$p = .\brain.cmd plan-review "知识库存储" --from 2026-12-01 --to 2026-12-31 --limit 20 | ConvertFrom-Json
$p.records | Format-List
# 仅确认以上摘要可以外发后运行
.\brain.cmd plan-review "知识库存储" --from 2026-12-01 --to 2026-12-31 --limit 20 --send $p.preview
```

通过[官方支持的 DeepSeek Harness](https://docs.volcengine.com/docs/ark/agent-plan-personal-deepseek-harness?lang=zh) 在独立 DSH_HOME 中运行 DeepSeek V4.1 Flash。使用本机 ARK_API_KEY 对应的套餐专属密钥，传递日期、标题、摘要和来源 ID。DSH 在本机运行目录 review-dsh 下保留会话。复盘输出仅返回终端，不自动改写知识库。没有结果或范围超限时停止。套餐消耗以火山账户为准，独立于本地 150 元 API 预算，超额后付费状态应在火山控制台确认。普通记录重试保持离线。

### 可选的方舟平台 API

独立的 reflect 命令仅使用[平台在线推理](https://docs.volcengine.com/docs/ark/chat-api?lang=zh)。[Agent Plan](https://docs.volcengine.com/docs/ark/agent-plan-personal-plan-overview?lang=zh) 的文本额度不能直接用于自建 API 调用。先在方舟核实对应模型的余额和[安心体验模式](https://docs.volcengine.com/docs/ark/free-tokens-only-mode?lang=zh)。本地预算不会读取云端剩余额度或强制云端停费。

默认不启用模型。只有显式配置 `BRAIN_MODEL`、`BRAIN_INPUT_CNY` 和 `BRAIN_OUTPUT_CNY` 并在宿主环境提供平台 ARK_API_KEY 后，才可使用 `reflect 批次ID`。费率按每百万 Token 人民币填写，`BRAIN_PROVIDER` 默认 ark，若显式指定其他值则使用 DSH 提供商。配置在启动宿主前设置。不要将密钥写入项目文件。云端不自动重试或回退。该命令会把本批经历和最多三条显式关联笔记摘录发给模型，仅返回复盘建议。只在确认数据可外发后执行，不会改动候选。

每批最多申请一次推理。月度预算按 150 元预留，按用量和配置价格估算，80% 时 status 的 warning 为真。没有用量或请求失败时保留预留额。估算不保证覆盖提供商重试、费率偏差和第三方费用。方舟仅用模拟响应验证。离线日记、周回顾、跨期查询均不消耗模型额度。

## 开发与验证

在匹配的 Node、pnpm 和 DSH 环境下执行 `pnpm install --frozen-lockfile`、`pnpm test`。使用独立的 `DSH_HOME` 执行 `dsh plugin --profile personal add .` 和 `dsh --profile personal`。直接运行 DSH 时显式设置 `BRAIN_VAULT`，未设置时使用运行目录下的 brain 子目录。

设置 `DSH_BIN` 为官方包中 `lib/bin.js` 的绝对路径后运行 `node test/dsh.smoke.mjs`，在临时目录执行真实的 DSH 启动与重启验证。
