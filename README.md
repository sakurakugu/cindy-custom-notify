# 自定义通知（custom-notify）

Cindy 插件：在任务回复完成、出错、等待审批或等待提问时，自动向你的手机或桌面推送通知；也可随时手动发送。支持六种渠道：

- **自建推送接口**：任意 HTTPS 接口，JSON 请求体可自定义模板，密钥由 Cindy 保险库保管并以 `Bearer` 注入
- **ntfy**：兼容官方 `ntfy.sh` 与自建 ntfy 服务器（如 FeatherNest 的 ntfy 兼容接口）
- **WxPusher**：支持 UID 与 Topic ID（可二选一），`AppToken` 加密存于 Cindy 保险库
- **Telegram**：机器人推送到对话、群组或频道
- **Server酱**：SendKey 推送到微信
- **Bark**：iOS 推送到 `api.day.app`

## 原因

国内使用谷歌推送不到，Cindy 自己的推送也经常收不到，因此使用自建推送来让手机通知栏可以收到消息。

## 安装

在 Cindy 中导入打包产物，或把当前网址复制给让 Agent 让它帮你安装。

## 打包

```powershell
python tools/pack.py            # 校验 + 打包，产出 custom-notify-<版本>.cindy
python tools/pack.py --check    # 只校验，不打包
python tools/pack.py --out tmp/x.cindy
python tools/pack.py --deterministic   # 固定时间戳，同一份源码出同一个包
```

## 使用

### 1. 在设置页配置渠道

插件页 → 自定义通知 → 设置区，添加服务器连接、保存密钥、勾选自动触发事件，点「发送测试通知」验证。

### 2. 自动推送

默认监听四类事件，可在设置页逐项开关：

| 事件     | 说明               |
| -------- | ------------------ |
| 回复完成 | 一轮回复正常结束   |
| 任务出错 | 本轮以错误结束     |
| 等待审批 | 出现权限或计划审批 |
| 等待提问 | Agent 向你发起提问 |

标题形如 `Cindy · 回复完成 · 任务标题`，正文默认为该轮 AI 回复的正文。

### 3. 手动推送

- 在输入框以 `$通知` 开头，例如：`$通知 帮我把今天的待办推送过来`
- 或直接用自然语言让 Cindy 发送通知
- 或在设置页点「测试」

### 4. Agent 工具

| 工具            | 作用                                           |
| --------------- | ---------------------------------------------- |
| `notify_send`   | 向渠道发送通知，返回各渠道结果                 |
| `notify_status` | 查询渠道列表、自动规则与连接状态（不返回密钥） |

## 目录结构

```
ghost.json      插件清单与权限声明
assets/icon.png 插件图标（随包安装，每次安装都有）
main.js         电子脑：事件监听、多渠道派发、工具实现
node/worker.cjs 按需启动的 Node Worker（WxPusher / Telegram / Server酱 / Bark）
i18n/           设置页多语言资源
settings.html   设置页骨架
settings.css    设置页样式
settings.js     设置页交互（/kv、/secrets、/connections）
locales/        清单文案本地化
tools/pack.py  打包脚本：校验清单并生成 .cindy
```
