# 个人记忆观察看板

用 iPhone 的 Safari 打开 https://192.0.2.10/，在私人设备上输入下列管理员命令生成的 16 位配对码。不要使用无痕浏览，也不要在证书告警时继续。配对码十分钟内有效，使用一次即失效。生成新码会取消前一个未用的码。设备登录从配对起有效 30 天，清除网站数据或切换浏览器需重新配对。

```powershell
ssh grid '/opt/personal-agent/board-admin pair'
ssh grid '/opt/personal-agent/board-admin list'
ssh grid '/opt/personal-agent/board-admin revoke 12'
```

最后一条的 12 替换为实际设备编号。运行页能查看本机编号和退出，管理列表的时间是 UTC。服务端只存配对码和登录令牌的摘要。撤销后新的读取立即失效，已展示的内容通常在下次刷新时消失。

概览按收录时间统计新增，事件日期以记录为准。正文来自已发布的日记及未发布的普通、待审核记录，不含原始会话。页面按事件去重，仅显示有效版本。待确认记录不代表待办。运行页列出最近十个整理批次和本月按量 API 预算，Token 不含火山套餐。浏览器登录令牌与模型 Token 分开。

## 运维

192.0.2.10 是文档示例 IP。部署时替换两个 Nginx 模板中的 IP，准备对应的证书，在服务器 /etc/brain-board.env 中填写 BRAIN_BOARD_ORIGIN=https://192.0.2.10（换成实际地址，末尾不加斜杠）。grid 是示例 SSH 别名。不要提交生产配置。

- Nginx 使用 IP 的独立 HTTPS 默认虚拟主机和现有 443 端口，其他网站继续按域名匹配。仅登录页和静态文件公开。服务只在回环地址 18461 监听，校验 Host 和 Origin。不可直接公开该端口。
- brain-export.timer 每分钟以记忆库用户生成最小只读视图到 /run/brain-export。brain-board.service 使用独立 brainboard 用户，无权读取模型密钥或原库。视图超过三分钟会拒绝读取。服务器重启后先按[云端手册](../docs/CLOUD.md)解锁，等待下一分钟刷新。登录数据库在 /var/lib/brain-board，不包含记忆正文。
- brain-cert.timer 每天 02:15 和 14:15 检查短期 IP 证书，续签后重载 Nginx。保留 80 端口的 ACME 验证路径。独立 Certbot 位于 /opt/personal-agent/cert。用 systemctl list-timers 'brain-*' 以及 journalctl -u brain-cert 检查。IP 变化需更新证书、站点和服务来源校验。
- 在仓库运行 node --test board/auth.test.mjs 验证登录、过期与隔离。发布前验证 nginx -t，并在更换前端资源后重启 brain-board。
