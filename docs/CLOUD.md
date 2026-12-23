# 私有云运行手册

以下示例假设已配置管理员 SSH 别名 grid。客户端通过 ~/.personal-agent/remote.json 选择云端。即使 recall 也会将查询传到个人服务器，连接失败会停止。不要发送工作代码、凭证、原始会话或未经许可的内部材料。ask 会把问题和只读记忆 Shell 的命令输出交给火山 Agent Plan，必要时交给 DeepSeek 官方 API。模型会话留在加密卷的 state/review-dsh。网关审计只记操作、设备、时间与结果。

升级已有实例前，先按[四层迁移手册](MEMORY-REFACTOR.md)在服务器备份、演练和核对。新宿主不兼容旧库。日常设备没有 Dreaming 管理权限。

## Dreaming 升级

将应用根目录的 DREAMING.md 随代码发布到 app/DREAMING.md，由管理员维护，不可用私有库中的同名文件代替。升级前备份 Git 和 SQLite。首次启动时宿主为现有 dreams 表添加模式列，既有记录归为日常模式，保留历史进度与待审候选。使用新 CLI 配合新宿主，升级后重新预览。参见[整理流程与定时授权](MEMORY-REFACTOR.md#一轮-dreaming)。

## Linux 原生工具上线前检查

在隔离环境使用与生产相同的用户、内核限制和 systemd 配置验证 /usr/bin/bwrap、/bin/bash、python3、rg 及用户命名空间。工作目录和 TMPDIR 必须位于受保护的存储上，留足快照和临时分析空间。先用合成数据运行 `node --test test/native.test.mjs test/shell.test.mjs` 和 `node test/ask.smoke.mjs`，核对普通设备只读、整理权限、回环隔离、候选差异和清理。不可用时停止升级，不能关闭沙箱或改用不受限的 Bash。资源上限需结合系统配置，单文件和命令限制无法替代磁盘配额或进程总数限制。

## 日常使用

在本仓库执行以下命令，status 的 transport 为 ssh 代表请求走云端，mode 为 offline 表示定时整理不调用模型。敏感内容优先用标准输入。

```powershell
.\brain.cmd status
'上周做过哪些技术选型？' | .\brain.cmd ask
.\brain.cmd history --limit 10
```

允许 status、remember、ask、recall、history、read exp_ID、review、week、plan-review。列表参数 limit 最多 20 条，传输请求最多 32 KiB。新增限 journal、episode、knowledge。普通记录立即写入正式日记并在服务器本地提交，不自动推送 GitHub。待审候选发布、撤回、导出和管理操作需本人确认后通过管理员通道完成。设备丢失时立即撤销，设备凭证能逐条读取资料、写入普通记录和消耗推理额度。日常权限限制不适用于同时持有 grid 管理员凭证的程序。

## 重启和维护

- 重启后用原 Windows 账户执行 `.\deploy\unlock.ps1`。脚本经已验证的 grid 管理通道解锁 2 GiB LUKS 卷并启动服务。等待约十秒，再运行 `.\brain.cmd status`。不要对已有卷重新初始化。
- 云端 /var/lib/pabrain 下的 brain 保存 Git 历史与 Markdown，state/runtime.sqlite 保存经历和预算。运行 `ssh grid 'df -h /var/lib/pabrain; systemctl status personal-agent --no-pager'` 核对容量与服务。卷解锁期间管理员可读取数据。系统其他目录、交换空间和云快照未额外配置加密。
- 通过 `ssh grid 'journalctl -t brain-gateway -n 20 --no-pager'` 查看设备审计。管理操作在服务器以 pabrain 身份执行，指定 BRAIN_HOME=/var/lib/pabrain/state，使用 /opt/personal-agent/node/bin/node 运行 /opt/personal-agent/app/dist/cli.js。先用 batches 和 diff 核对批次再决定是否发布。
- 轮换时先更新本机 ARK_API_KEY 与 DeepSeek 加密配置，再运行 `.\deploy\keys.ps1`。云端 keys.json 在加密卷内，权限 0600。备份不包含模型密钥、会话、设备凭证和服务配置。
- 本机原库是迁移时副本，不自动同步。确需查旧库时将当前终端 BRAIN_LOCAL 设为 1，使用本机服务。完成后取消该变量，避免两边同时写入。

## 备份与恢复

每天北京时间 04:00 在卷解锁、服务运行时短暂停服备份，服务器 /var/backups/personal-agent 保留约 30 天。锁定期间可能错过备份，解锁后可运行 `ssh grid 'systemctl start personal-agent-backup'` 补做。用 PowerShell 7.4+ 执行 `.\deploy\fetch-backup.ps1` 下载并验证最新备份到 ~/.personal-agent/backups。本机下载是手动的。

在独立安全介质保管 ~/.ssh/brain_backup 私钥。服务器只有对应公钥。卷解锁文件 ~/.personal-agent/grid-volume.dpapi 绑定原 Windows 账户和机器，单独复制文件不能保证恢复。原机不可用且卷已锁时，凭备份私钥和 .age 文件在可信机器恢复。

恢复时用 age 解密，在隔离的加密目录展开。先检查归档路径、git fsck --full 和 SQLite PRAGMA integrity_check。停服保留旧目录，将 brain 和 state 中数据库及随附 WAL 恢复到原路径，属主 pabrain，目录 0700，文件仅属主可读写。重新配置模型密钥，启动后核验版本和记录数。

## 第二台设备

1. 在设备本机安装 Node 24 和 OpenSSH，复制本项目客户端构建（brain.cmd、package.json、dist）。直接用 node dist/cli.js 也可以。无需模型密钥。在设备上运行 `ssh-keygen -t ed25519 -f ~/.ssh/brain_device`，可设置口令并将私钥加载到本机 ssh-agent。只传递 .pub 文件。
2. 管理员核对设备公钥指纹后，在已有管理员终端执行 `Get-Content ./second.pub | ssh grid "tr -d '\r' | /opt/personal-agent/device add second"`。设备名使用独立小写字母、数字、下划线或短横线。撤销执行 `ssh grid '/opt/personal-agent/device revoke second'`，对新连接生效。每个设备名只绑定一个公钥。
3. 通过管理员可信连接执行 `ssh grid 'ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub'`，与第二台电脑首次连接显示的 ED25519 指纹逐字比对，匹配才接受。客户端使用 22 端口和独立密钥。核验后写入 ~/.personal-agent/remote.json，格式为 `{"host":"已核验的主机名或IPv4"}`。运行 brain status 核对 transport 和 device。

服务器使用固定 Node 24.24.0 与 DSH 0.3.0-rc.4。专用用户 pabrain 锁定密码，授权文件由 root 持有。设备授权使用 [OpenSSH restrict 与强制命令](https://man.openbsd.org/sshd.8)。deploy/install.sh 依赖当前主机目录和预先准备的账户、加密卷、运行时及备份公钥。
