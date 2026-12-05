'use strict';

const CHANNEL_NAME = 'custom-notify';
const DEFAULT_CONFIG = {
  auto: {
    enabled: true,
    onTurnCompleted: true,
    onTurnError: true,
    onApproval: true,
    onUserInput: true,
    minDurationSeconds: 0,
    cooldownSeconds: 3,
  },
  custom: {
    enabled: false,
    path: '/api/v1/notifications/send',
    method: 'POST',
    bodyTemplate: '{"title":"{{title}}","content":"{{content}}"}',
  },
  ntfy: {
    enabled: false,
    defaultTopic: 'cindy',
    defaultPriority: 'default',
    markdown: false,
  },
  wxpusher: {
    enabled: false,
    uids: '',
    topicIds: '',
    contentType: 1,
  },
};

let cachedConfig = null;
const pendingApprovals = new Set();
const pendingInputs = new Set();
const lastSentMap = new Map();

function mergeConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    auto: { ...DEFAULT_CONFIG.auto, ...(src.auto && typeof src.auto === 'object' ? src.auto : {}) },
    custom: { ...DEFAULT_CONFIG.custom, ...(src.custom && typeof src.custom === 'object' ? src.custom : {}) },
    ntfy: { ...DEFAULT_CONFIG.ntfy, ...(src.ntfy && typeof src.ntfy === 'object' ? src.ntfy : {}) },
    wxpusher: { ...DEFAULT_CONFIG.wxpusher, ...(src.wxpusher && typeof src.wxpusher === 'object' ? src.wxpusher : {}) },
  };
}

async function loadConfig(force) {
  if (!force && cachedConfig) return cachedConfig;
  try {
    const res = await fetch('/kv');
    const data = res.ok ? await res.json() : {};
    cachedConfig = mergeConfig(data);
  } catch {
    cachedConfig = mergeConfig({});
  }
  return cachedConfig;
}

async function getConnections() {
  try {
    const res = await fetch('/connections');
    if (!res.ok) return [];
    const list = await res.json();
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

async function getSecretsStatus() {
  try {
    const res = await fetch('/secrets');
    if (!res.ok) return [];
    const list = await res.json();
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function pickConnection(groups, key) {
  const group = groups.find((g) => g && g.key === key);
  if (!group || !Array.isArray(group.connections) || group.connections.length === 0) return null;
  return group.connections.find((c) => c.isDefault) || group.connections[0];
}

function encodeRfc2047(text) {
  const str = String(text || '');
  if (/^[\x20-\x7E]*$/.test(str)) return str;
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return `=?UTF-8?B?${btoa(binary)}?=`;
}

function renderJsonTemplate(template, vars) {
  const tpl = String(template || DEFAULT_CONFIG.custom.bodyTemplate);
  return tpl.replace(/\{\{(title|content|event|time|sessionId)\}\}/g, (_, key) => {
    const val = vars[key] == null ? '' : String(vars[key]);
    // 去掉 JSON.stringify 两侧引号，安全嵌入 JSON 字符串内部
    return JSON.stringify(val).slice(1, -1);
  });
}

function formatDuration(ms) {
  const sec = Math.max(0, Math.round(Number(ms || 0) / 1000));
  if (sec < 60) return `${sec} 秒`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem > 0 ? `${min} 分 ${rem} 秒` : `${min} 分钟`;
}

function splitList(raw) {
  return String(raw || '')
    .split(/[\s,，;；]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

async function sendCustom(cfg, connections, payload, callId) {
  const conn = pickConnection(connections, 'custom_push');
  if (!conn || !conn.host) {
    return { channel: 'custom', ok: false, error: '未添加自建推送服务连接，请先在插件设置中添加域名和令牌' };
  }
  const rawPath = String(cfg.custom.path || '/api/v1/notifications/send').trim();
  const normPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  const method = ['POST', 'PUT', 'PATCH'].includes(String(cfg.custom.method || 'POST').toUpperCase())
    ? String(cfg.custom.method).toUpperCase()
    : 'POST';
  const body = renderJsonTemplate(cfg.custom.bodyTemplate, {
    title: payload.title,
    content: payload.click ? `${payload.message}\n\n${payload.click}` : payload.message,
    event: payload.event || 'manual',
    time: new Date().toISOString(),
    sessionId: payload.sessionId || '',
  });

  const req = {
    url: `https://${conn.host}${normPath}`,
    method,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body,
    timeoutMs: 15000,
  };
  if (callId) req.callId = callId;
  const res = await cindy.fetch(req);
  if (!res.ok) {
    return { channel: 'custom', ok: false, host: conn.host, error: res.message || '请求失败' };
  }
  if (res.status < 200 || res.status >= 300) {
    return {
      channel: 'custom',
      ok: false,
      host: conn.host,
      error: `HTTP ${res.status}: ${String(res.body || '').slice(0, 160)}`,
    };
  }
  return { channel: 'custom', ok: true, host: conn.host, status: res.status };
}

async function sendNtfy(cfg, connections, payload, callId) {
  const conn = pickConnection(connections, 'ntfy_server');
  if (!conn || !conn.host) {
    return { channel: 'ntfy', ok: false, error: '未添加 ntfy 服务器连接，请先在插件设置中添加域名和令牌' };
  }
  const topic = String(payload.topic || cfg.ntfy.defaultTopic || 'cindy').trim();
  if (!/^[-_A-Za-z0-9]{1,64}$/.test(topic)) {
    return { channel: 'ntfy', ok: false, error: 'ntfy 主题格式无效（仅支持 1-64 位字母、数字、- 和 _）' };
  }

  const headers = {
    'Content-Type': 'text/plain; charset=utf-8',
    Title: encodeRfc2047(payload.title || topic),
  };
  const priority = payload.priority || cfg.ntfy.defaultPriority;
  if (priority && priority !== 'default') headers.Priority = String(priority);
  if (payload.click && String(payload.click).startsWith('https://')) headers.Click = String(payload.click);
  if (payload.markdown != null ? Boolean(payload.markdown) : Boolean(cfg.ntfy.markdown)) {
    headers.Markdown = 'yes';
  }
  if (Array.isArray(payload.tags) && payload.tags.length > 0) {
    headers.Tags = payload.tags.join(',');
  }

  const req = {
    url: `https://${conn.host}/${topic}`,
    method: 'POST',
    headers,
    body: String(payload.message || ''),
    timeoutMs: 15000,
  };
  if (callId) req.callId = callId;
  const res = await cindy.fetch(req);
  if (!res.ok) {
    return { channel: 'ntfy', ok: false, host: conn.host, topic, error: res.message || '请求失败' };
  }
  if (res.status < 200 || res.status >= 300) {
    return {
      channel: 'ntfy',
      ok: false,
      host: conn.host,
      topic,
      error: `HTTP ${res.status}: ${String(res.body || '').slice(0, 160)}`,
    };
  }
  let msgId = null;
  try {
    const parsed = JSON.parse(res.body || '{}');
    if (parsed && parsed.id) msgId = parsed.id;
  } catch {
    msgId = null;
  }
  return { channel: 'ntfy', ok: true, host: conn.host, topic, id: msgId, status: res.status };
}

async function sendWxPusher(cfg, payload, callId) {
  const uids = splitList(cfg.wxpusher.uids);
  const topicIds = splitList(cfg.wxpusher.topicIds)
    .map((v) => Number(v))
    .filter((n) => Number.isInteger(n) && n > 0);
  const contentType = payload.markdown ? 3 : Number(cfg.wxpusher.contentType || 1);

  const req = {
    method: 'wxpusher/send',
    params: {
      summary: payload.title || 'Cindy 通知',
      content: payload.message || '',
      uids,
      topicIds,
      contentType,
      url: payload.click && String(payload.click).startsWith('https://') ? String(payload.click) : undefined,
    },
    timeoutMs: 20000,
  };
  if (callId) req.callId = callId;
  const res = await cindy.node.request(req);
  if (!res.ok) {
    return { channel: 'wxpusher', ok: false, error: res.message || 'WxPusher 调用失败' };
  }
  const inner = res.result || {};
  if (!inner.ok) {
    return { channel: 'wxpusher', ok: false, error: inner.error || 'WxPusher 发送失败' };
  }
  return { channel: 'wxpusher', ok: true, count: inner.count || 1 };
}

async function dispatchNotifications(payload, opts) {
  const cfg = await loadConfig(false);
  const target = (opts && opts.channel) || 'all';
  const callId = opts && opts.callId ? opts.callId : undefined;
  const connections = await getConnections();

  const tasks = [];
  if (target === 'custom' || (target === 'all' && cfg.custom.enabled)) {
    tasks.push(sendCustom(cfg, connections, payload, callId));
  }
  if (target === 'ntfy' || (target === 'all' && cfg.ntfy.enabled)) {
    tasks.push(sendNtfy(cfg, connections, payload, callId));
  }
  if (target === 'wxpusher' || (target === 'all' && cfg.wxpusher.enabled)) {
    tasks.push(sendWxPusher(cfg, payload, callId));
  }

  if (tasks.length === 0) {
    return {
      sent: false,
      results: [],
      message: '未启用任何通知渠道，请前往插件设置开启并配置至少一个渠道（自建推送 / ntfy / WxPusher）。',
    };
  }

  const results = await Promise.all(tasks);
  const anyOk = results.some((r) => r.ok);
  return { sent: anyOk, results };
}

function shouldThrottle(key, cooldownSeconds) {
  const cd = Math.max(0, Number(cooldownSeconds || 0)) * 1000;
  if (cd === 0) return false;
  const now = Date.now();
  const prev = lastSentMap.get(key) || 0;
  if (now - prev < cd) return true;
  lastSentMap.set(key, now);
  if (lastSentMap.size > 200) {
    const oldest = lastSentMap.keys().next().value;
    lastSentMap.delete(oldest);
  }
  return false;
}

async function handleAutoEvent(msg) {
  if (msg.dropped && msg.dropped > 0) {
    pendingApprovals.clear();
    pendingInputs.clear();
  }

  const data = msg.data || {};
  const sessionId = data.sessionId || '';

  if (msg.name === 'did-approval-end') {
    if (data.requestId) pendingApprovals.delete(data.requestId);
    return;
  }
  if (msg.name === 'did-user-input-end') {
    if (data.requestId) pendingInputs.delete(data.requestId);
    return;
  }

  const cfg = await loadConfig(false);
  if (!cfg.auto.enabled) return;

  if (msg.name === 'did-turn-end') {
    const reason = data.endReason || 'completed';
    if (reason === 'interrupted') return;

    const isError = reason === 'error';
    if (isError && !cfg.auto.onTurnError) return;
    if (!isError && !cfg.auto.onTurnCompleted) return;

    const minMs = Math.max(0, Number(cfg.auto.minDurationSeconds || 0)) * 1000;
    if (!isError && Number(data.durationMs || 0) < minMs) return;

    if (shouldThrottle(`${sessionId}:turn:${reason}`, cfg.auto.cooldownSeconds)) return;

    const modelText = data.model ? `模型：${data.model}` : '';
    const durText = data.durationMs != null ? `耗时：${formatDuration(data.durationMs)}` : '';
    const details = [durText, modelText].filter(Boolean).join(' · ');
    const title = isError ? 'Cindy 任务执行出错' : 'Cindy 任务回复完成';
    const message = isError
      ? `会话中的本轮任务已异常结束。${details ? `\n${details}` : ''}`
      : `会话中的本轮回复已完成，请查看结果。${details ? `\n${details}` : ''}`;

    await dispatchNotifications({
      title,
      message,
      event: isError ? 'turn-error' : 'turn-completed',
      sessionId,
      tags: isError ? ['warning'] : ['white_check_mark'],
      priority: isError ? 'high' : undefined,
    });
    return;
  }

  if (msg.name === 'did-approval-start') {
    if (data.requestId) pendingApprovals.add(data.requestId);
    if (!cfg.auto.onApproval) return;
    if (shouldThrottle(`${sessionId}:approval`, cfg.auto.cooldownSeconds)) return;

    await dispatchNotifications({
      title: 'Cindy 等待你的审批',
      message: '当前任务有待确认的权限或计划审批，请及时处理。',
      event: 'approval',
      sessionId,
      tags: ['bell'],
      priority: 'high',
    });
    return;
  }

  if (msg.name === 'did-user-input-start') {
    if (data.requestId) pendingInputs.add(data.requestId);
    if (!cfg.auto.onUserInput) return;
    if (shouldThrottle(`${sessionId}:input`, cfg.auto.cooldownSeconds)) return;

    await dispatchNotifications({
      title: 'Cindy 正在等你回答',
      message: '当前任务向你发起了提问，需要你选择或补充信息后才能继续。',
      event: 'user-input',
      sessionId,
      tags: ['question'],
      priority: 'high',
    });
  }
}

async function handleToolCall(msg) {
  if (msg.tool === 'notify_status') {
    const [cfg, connections, secrets] = await Promise.all([
      loadConfig(true),
      getConnections(),
      getSecretsStatus(),
    ]);
    const customConn = pickConnection(connections, 'custom_push');
    const ntfyConn = pickConnection(connections, 'ntfy_server');
    const wxSecret = secrets.find((s) => s && s.key === 'wxpusher_app_token');
    await cindy.send({
      type: 'tool-result',
      callId: msg.callId,
      ok: true,
      result: {
        auto: cfg.auto,
        channels: {
          custom: {
            enabled: cfg.custom.enabled,
            host: customConn ? customConn.host : null,
            path: cfg.custom.path,
            method: cfg.custom.method,
          },
          ntfy: {
            enabled: cfg.ntfy.enabled,
            host: ntfyConn ? ntfyConn.host : null,
            defaultTopic: cfg.ntfy.defaultTopic,
          },
          wxpusher: {
            enabled: cfg.wxpusher.enabled,
            appTokenSaved: Boolean(wxSecret && wxSecret.saved),
            uidsCount: splitList(cfg.wxpusher.uids).length,
            topicIdsCount: splitList(cfg.wxpusher.topicIds).length,
          },
        },
      },
    });
    return;
  }

  if (msg.tool === 'notify_send') {
    const args = msg.args || {};
    const message = String(args.message || '').trim();
    if (!message) {
      await cindy.send({
        type: 'tool-result',
        callId: msg.callId,
        ok: false,
        errorCode: 'INVALID_ARGS',
        message: 'message 不能为空',
      });
      return;
    }

    const outcome = await dispatchNotifications(
      {
        title: String(args.title || 'Cindy 通知').trim() || 'Cindy 通知',
        message,
        topic: args.topic,
        priority: args.priority,
        click: args.click,
        markdown: args.markdown,
        event: 'manual',
      },
      { channel: args.channel || 'all', callId: msg.callId },
    );

    if (!outcome.sent) {
      await cindy.send({
        type: 'tool-result',
        callId: msg.callId,
        ok: false,
        errorCode: 'DELIVERY_FAILED',
        message: outcome.message || outcome.results.map((r) => `${r.channel}: ${r.error}`).join('; '),
      });
      return;
    }

    await cindy.send({
      type: 'tool-result',
      callId: msg.callId,
      ok: true,
      result: outcome,
    });
  }
}

const bc = new BroadcastChannel(CHANNEL_NAME);
bc.onmessage = async (event) => {
  const msg = event.data || {};
  if (msg.type === 'settings-changed') {
    await loadConfig(true);
    return;
  }
  if (msg.type === 'test-send') {
    await loadConfig(true);
    const outcome = await dispatchNotifications(
      {
        title: msg.title || 'Cindy 自定义通知测试',
        message: msg.message || '如果你看到这条消息，说明当前通知渠道已配置成功！',
        event: 'test',
        tags: ['white_check_mark'],
      },
      { channel: msg.channel || 'all' },
    );
    bc.postMessage({ type: 'test-result', requestId: msg.requestId, outcome });
  }
};

cindy.onHostMessage(async (msg) => {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'event') {
    await handleAutoEvent(msg);
    return;
  }
  if (msg.type === 'tool-call') {
    await handleToolCall(msg);
  }
});

loadConfig(true);
