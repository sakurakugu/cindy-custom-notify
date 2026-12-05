# 自定义通知（custom-notify）

Cindy 插件：在任务回复完成、出错、等待审批或等待提问时，自动向你的手机或桌面推送通知；也可随时手动发送。支持三种渠道：

- **自建推送接口**：任意 HTTPS 接口，JSON 请求体可自定义模板，令牌由 Cindy 保险库保管并以 `Bearer` 注入
- **ntfy**：兼容官方 `ntfy.sh` 与自建 ntfy 服务器（如 FeatherNest 的 ntfy 兼容接口）
- **WxPusher**：WxPusher 推送，支持 UID 与 Topic ID（可二选一），`AppToken` 加密存于 Cindy 保险库

## 安装

在 Cindy 中导入打包产物，或让 Agent 直接使用本目录安装：

```bash
# 打包（不安装）
# 由 Agent 调用 ghost_forge_pack
# 安装 / 更新（同 id 原位更新）
# 由 Agent 调用 ghost_forge_install
```

## 使用

### 1. 在设置页配置渠道

插件页 → 自定义通知 → 设置区，添加服务器连接、保存密钥、勾选自动触发事件，点「发送测试通知」验证。

连接与密钥都经 Cindy 主机保存，插件代码拿不到明文。

### 2. 自动推送

默认监听四类事件，可在设置页逐项开关：

| 事件     | 说明               |
| -------- | ------------------ |
| 回复完成 | 一轮回复正常结束   |
| 任务出错 | 本轮以错误结束     |
| 等待审批 | 出现权限或计划审批 |
| 等待提问 | Agent 向你发起提问 |

可设置「完成提醒最短耗时」（过滤掉几秒就结束的短任务）与「防刷屏冷却」（同一会话同类事件的最小间隔）。

### 3. 手动推送

- 在输入框以 `$通知` 开头（命令须在消息开头），例如：`$通知 帮我把今天的待办推送过来`
- 或直接用自然语言，例如：「用 ntfy 给我推一条消息」
- 或在设置页点「发送测试通知」

命令名由 `ghost.json` 的 `command` 字段决定，当前为 `通知`；同时装了多个实例时用 `$通知/local` 指明。

### 4. Agent 工具

| 工具            | 作用                                           |
| --------------- | ---------------------------------------------- |
| `notify_send`   | 向启用渠道发送通知，返回各渠道结果             |
| `notify_status` | 查询渠道开关、自动规则与连接状态（不返回密钥） |

## 渠道配置示例

### 自建推送

- 域名：`www.你的域名.com`
- 令牌：生成的推送令牌
- 路径：`/api/v1/notifications/send`
- 模板：`{"title":"{{title}}","content":"{{content}}"}`

### ntfy 接口

- 域名：`api.你的域名.com`
- 令牌：生成的推送令牌
- 默认主题：`cindy`

## 目录结构

```
ghost.json      插件清单与权限声明
main.js         电子脑：事件监听、多渠道派发、工具实现
node/worker.cjs 按需启动的 Node Worker（WxPusher 发送）
settings.html   设置区界面
settings.css    设置区样式
settings.js     设置区逻辑（/kv、/secrets、/connections）
locales/        清单文案本地化
```

## 权限说明

- 网络：`wxpusher.zjiecode.com` 固定白名单，加两条动态连接（自建推送、ntfy 服务器），每次新增地址由 Cindy 弹窗确认
- 凭证：`wxpusher_app_token` 经 Node 绑定注入，其余令牌按连接域名注入，插件代码无法读取明文
- 后台：`launch: resident` + 订阅 `turn` / `activity` 事件，仅用于自动通知
