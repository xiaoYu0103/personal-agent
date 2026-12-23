# Personal Agent

独立的 DSH Bundle。先读 README.md。开发使用 Node 24.24.0、pnpm 11 和 DSH 0.3.0-rc.4。默认用合成数据测试，无需连接生产服务器。

涉及记忆采集、存储、检索或 Dreaming 的变更，先读[记忆设计准则](docs/MEMORY-PRINCIPLES.md)。整理任务的长期使命见 [DREAMING.md](DREAMING.md)，修改须由用户决定。参照[四层架构与迁移](docs/MEMORY-REFACTOR.md)。交付前必须迁移并核验既有记忆。生产变更需单独授权。

- src/cli.ts 和 src/remote.ts 负责本机及 SSH 调用。远程命令必须经过服务端授权，不允许任意命令或文件访问。
- src/memory.ts 管理收件箱、批次和发布。Markdown 是已发布内容的依据，SQLite 保存原始经历和预算，Git 保存版本。
- src/plan.ts 和 src/reader.ts 让 DSH 按需阅读 Markdown。保留预览确认、只读查询和预算保护。仅 Dreaming 可在候选快照编辑派生层。src/native.ts 限制原生 Bash，src/workspace.ts 负责隔离副本与差异，禁止绕过隔离直接注册宿主工具。src/dreams.ts 核验发布，src/migrate.ts 只用于停机迁移。
- board/ 是移动端只读看板。独立用户只读定时生成的视图，不能访问模型凭证。deploy/ 是部署模板。
- skills/ 管理跨项目记忆粒度。默认不安装全局指令，不扫描旧会话。

修改后运行 pnpm test 和 node --test board/auth.test.mjs。按范围运行 README 中的隔离测试。不要把真实记忆、运行库、令牌、生产主机地址或个人配置提交到这里。不要在工作设备上拉取私人记忆库作为测试数据。不要默认部署到生产服务器。
