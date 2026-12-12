'use strict';

const CHANNEL_NAME = 'custom-notify';
const BRAND = 'Cindy';
const CHANNEL_TYPES = ['custom', 'ntfy', 'wxpusher', 'telegram', 'serverchan', 'bark'];
const DEFAULT_BODY_TEMPLATE = '{"title":"{{title}}","content":"{{content}}"}';

const DEFAULT_AUTO = {
  enabled: true,
  onTurnCompleted: true,
  onTurnError: true,
  onApproval: true,
  onUserInput: true,
  minDurationSeconds: 0,
  cooldownSeconds: 3,
  sendMode: 'parallel',
  snippetLimit: 5000,
};

let cachedConfig = null;
const lastSentMap = new Map();
const sessionTitleCache = new Map();

/* ───────────────────────────── 配置 ───────────────────────────── */

function normalizeTarget(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const type = String(raw.type || '');
  if (!CHANNEL_TYPES.includes(type)) return null;
  const id = String(raw.id || '').trim();
  if (!id) return null;

  const base = {
    id,
    type,
    name: String(raw.name || '').trim(),
    enabled: raw.enabled !== false,
  };

  if (type === 'custom') {
    return {
      ...base,
      host: String(raw.host || '').trim().toLowerCase(),
      path: String(raw.path || '/api/v1/notifications/send').trim() || '/api/v1/notifications/send',
      method: ['POST', 'PUT', 'PATCH'].includes(String(raw.method || 'POST').toUpperCase())
        ? String(raw.method).toUpperCase()
        : 'POST',
      bodyTemplate: String(raw.bodyTemplate || DEFAULT_BODY_TEMPLATE),
    };
  }
  if (type === 'ntfy') {
    return {
      ...base,
      host: String(raw.host || '').trim().toLowerCase(),
      topic: String(raw.topic || 'cindy').trim() || 'cindy',
      priority: String(raw.priority || 'default').trim() || 'default',
      markdown: Boolean(raw.markdown),
    };
  }
  if (type === 'wxpusher') {
    return {
      ...base,
      uids: String(raw.uids || '').trim(),
      topicIds: String(raw.topicIds || '').trim(),
      contentType: [1, 2, 3].includes(Number(raw.contentType)) ? Number(raw.contentType) : 1,
    };
  }
  if (type === 'telegram') {
    return {
      ...base,
      chatId: String(raw.chatId || '').trim(),
    };
  }
  if (type === 'bark') {
    return {
      ...base,
      group: String(raw.group || 'Cindy').trim() || 'Cindy',
    };
  }
  return base;
}

function normalizeConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const auto = { ...DEFAULT_AUTO, ...(src.auto && typeof src.auto === 'object' ? src.auto : {}) };
  const targets = Array.isArray(src.targets)
    ? src.targets.map(normalizeTarget).filter(Boolean)
    : [];
  return { auto, targets };
}

async function loadConfig(force) {
  if (!force && cachedConfig) return cachedConfig;
  try {
    const res = await fetch('/kv');
    const data = res.ok ? await res.json() : {};
    cachedConfig = normalizeConfig(data);
  } catch {
    cachedConfig = normalizeConfig({});
  }
  return cachedConfig;
}

/* ───────────────────────────── 文本工具 ───────────────────────────── */

function encodeRfc2047(text) {
  const str = String(text || '');
  if (/^[\x20-\x7E]*$/.test(str)) return str;
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return `=?UTF-8?B?${btoa(binary)}?=`;
}

function renderJsonTemplate(template, vars) {
  const tpl = String(template || DEFAULT_BODY_TEMPLATE);
  return tpl.replace(/\{\{(title|content|event|time|sessionId)\}\}/g, (_, key) => {
    const value = vars[key] == null ? '' : String(vars[key]);
    return JSON.stringify(value).slice(1, -1);
  });
}

function formatDuration(ms) {
  const sec = Math.max(0, Math.round(Number(ms || 0) / 1000));
  if (sec < 60) return `${sec} 秒`;
  const min = Math.floor(sec / 60);
  const rest = sec % 60;
  return rest > 0 ? `${min} 分 ${rest} 秒` : `${min} 分钟`;
}

function splitList(raw) {
  return String(raw || '')
    .split(/[\s,，;；]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/** 语言包：读取插件自带的 i18n JSON，键缺失时回退英文。 */
let localeDict = null;

async function readLocaleFile(name) {
  try {
    const res = await fetch(`/i18n/${name}.json`);
    if (!res.ok) return {};
    const data = await res.json();
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

async function loadLocaleDict() {
  if (localeDict) return localeDict;
  let langFile = 'zh-cn';
  try {
    const ctxRes = await fetch('/app-context');
    if (ctxRes.ok) {
      const ctx = await ctxRes.json();
      const locale = String((ctx && (ctx.locale || ctx.language)) || '').toLowerCase();
      langFile = locale.startsWith('zh') ? 'zh-cn' : locale ? 'en' : 'zh-cn';
    }
  } catch {
    langFile = 'zh-cn';
  }
  const fallback = await readLocaleFile('en');
  const current = langFile === 'en' ? fallback : await readLocaleFile(langFile);
  localeDict = { ...fallback, ...current };
  return localeDict;
}

/** 把消息 content（字符串 / 块数组 / 对象）压成纯文本。 */
function extractText(content) {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((block) => (block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
      .filter(Boolean)
      .join('\n');
  }
  if (typeof content === 'object' && typeof content.text === 'string') return content.text;
  return '';
}

function clip(text, limit) {
  const raw = String(text || '').replace(/\n{3,}/g, '\n\n').trim();
  const max = Math.max(40, Number(limit) || 5000);
  if (raw.length <= max) return raw;
  return `${raw.slice(0, max).trimEnd()}…`;
}

/* ─────────────────────── 会话信息（标题 / 回复正文） ─────────────────────── */

function cacheTitle(sessionId, title) {
  if (!sessionId || !title) return;
  sessionTitleCache.set(sessionId, { title, at: Date.now() });
  if (sessionTitleCache.size > 200) {
    const oldest = sessionTitleCache.keys().next().value;
    sessionTitleCache.delete(oldest);
  }
}

function cachedTitle(sessionId) {
  const hit = sessionTitleCache.get(sessionId);
  if (!hit) return '';
  if (Date.now() - hit.at > 30 * 60 * 1000) {
    sessionTitleCache.delete(sessionId);
    return '';
  }
  return hit.title;
}

function parseHostResult(result) {
  if (!result || result.isError) return null;
  const blocks = Array.isArray(result.content) ? result.content : [];
  const textBlock = blocks.find((item) => item && item.type === 'text');
  if (!textBlock || typeof textBlock.text !== 'string') return null;
  try {
    return JSON.parse(textBlock.text);
  } catch {
    return null;
  }
}

/**
 * 读取任务标题与（可选）最后一条 AI 回复正文。
 * minCreatedMs：只接受该时间点之后创建的回复，避免 turn-end 时读到上一轮内容。
 * 主机未提供 history 服务时静默降级，不影响推送本身。
 */
async function readSessionSnapshot(sessionId, needReply, minCreatedMs) {
  const empty = { title: cachedTitle(sessionId), sessionUrl: '', reply: '', model: '' };
  if (!sessionId || !(cindy && cindy.host && typeof cindy.host.call === 'function')) {
    return empty;
  }
  try {
    const result = await cindy.host.call('cindy_helper', 'get_chat_history', {
      session_ids: [sessionId],
      roles: needReply ? ['assistant'] : ['assistant', 'user'],
      limit: needReply ? 5 : 1,
      order: 'desc',
    });
    const payload = parseHostResult(result);
    if (!payload) {
      return empty;
    }
    const meta = (payload.sessions && payload.sessions[sessionId]) || {};
    let reply = '';
    let model = '';
    if (needReply && Array.isArray(payload.messages)) {
      const minMs = Number(minCreatedMs) || 0;
      const row = payload.messages.find(
        (item) => item && item.role === 'assistant' && extractText(item.content) && messageTimeMs(item) >= minMs,
      );
      if (row) {
        reply = extractText(row.content);
        const agentMeta = row.agentMeta || row.agent_meta || {};
        model = String(agentMeta.model || '');
      }
    }
    if (meta.title) cacheTitle(sessionId, meta.title);
    return { title: meta.title || empty.title, sessionUrl: meta.sessionUrl || '', reply, model };
  } catch {
    return empty;
  }
}

/** 解析消息创建时间（毫秒），取不到时按 0 处理。 */
function messageTimeMs(message) {
  const raw = message && (message.createdAt || message.created_at);
  const ms = raw ? Date.parse(raw) : NaN;
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * 读取本轮 AI 回复。
 * did-turn-end 到达时本轮消息通常还没写入历史，直接读会拿到上一轮内容或空，
 * 因此按退避重试，直到出现本轮时间点之后创建的回复；读不到再交给调用方兜底。
 */
async function readTurnReply(sessionId, turnStartMs) {
  const waits = [0, 300, 700, 1200, 2000];
  let best = { title: cachedTitle(sessionId), sessionUrl: '', reply: '', model: '' };
  for (const wait of waits) {
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    const snapshot = await readSessionSnapshot(sessionId, true, turnStartMs);
    const next = {
      title: snapshot.title || best.title,
      sessionUrl: snapshot.sessionUrl || best.sessionUrl,
      reply: snapshot.reply,
      model: snapshot.model || best.model,
    };
    best = next;
    if (next.reply) return next;
  }
  return best;
}

/* ───────────────────────────── 渠道发送 ───────────────────────────── */

function targetLabel(target) {
  return target.name || target.host || target.chatId || target.type;
}

async function sendCustom(target, payload, callId) {
  if (!target.host) {
    return { id: target.id, channel: 'custom', name: targetLabel(target), ok: false, error: '未配置服务器域名' };
  }
  const path = target.path.startsWith('/') ? target.path : `/${target.path}`;
  const body = renderJsonTemplate(target.bodyTemplate, {
    title: payload.title,
    content: payload.click ? `${payload.message}\n\n${payload.click}` : payload.message,
    event: payload.event || 'manual',
    time: new Date().toISOString(),
    sessionId: payload.sessionId || '',
  });

  const request = {
    url: `https://${target.host}${path}`,
    method: target.method,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body,
    timeoutMs: 15000,
  };
  if (callId) request.callId = callId;
  const res = await cindy.fetch(request);
  if (!res.ok) {
    return { id: target.id, channel: 'custom', name: targetLabel(target), host: target.host, ok: false, error: res.message || '请求失败' };
  }
  if (res.status < 200 || res.status >= 300) {
    return {
      id: target.id,
      channel: 'custom',
      name: targetLabel(target),
      host: target.host,
      ok: false,
      error: `HTTP ${res.status}: ${String(res.body || '').slice(0, 160)}`,
    };
  }
  return { id: target.id, channel: 'custom', name: targetLabel(target), host: target.host, ok: true, status: res.status };
}

async function sendNtfy(target, payload, callId) {
  if (!target.host) {
    return { id: target.id, channel: 'ntfy', name: targetLabel(target), ok: false, error: '未配置服务器域名' };
  }
  const topic = String(payload.topic || target.topic || 'cindy').trim();
  if (!/^[-_A-Za-z0-9]{1,64}$/.test(topic)) {
    return { id: target.id, channel: 'ntfy', name: targetLabel(target), ok: false, error: 'ntfy 主题格式无效' };
  }

  const headers = {
    'Content-Type': 'text/plain; charset=utf-8',
    Title: encodeRfc2047(payload.title || topic),
  };
  const priority = payload.priority || target.priority;
  if (priority && priority !== 'default') headers.Priority = String(priority);
  if (payload.click && String(payload.click).startsWith('https://')) headers.Click = String(payload.click);
  if (payload.markdown != null ? Boolean(payload.markdown) : Boolean(target.markdown)) headers.Markdown = 'yes';
  if (Array.isArray(payload.tags) && payload.tags.length > 0) headers.Tags = payload.tags.join(',');

  const request = {
    url: `https://${target.host}/${topic}`,
    method: 'POST',
    headers,
    body: String(payload.message || ''),
    timeoutMs: 15000,
  };
  if (callId) request.callId = callId;
  const res = await cindy.fetch(request);
  if (!res.ok) {
    return { id: target.id, channel: 'ntfy', name: targetLabel(target), host: target.host, topic, ok: false, error: res.message || '请求失败' };
  }
  if (res.status < 200 || res.status >= 300) {
    return {
      id: target.id,
      channel: 'ntfy',
      name: targetLabel(target),
      host: target.host,
      topic,
      ok: false,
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
  return { id: target.id, channel: 'ntfy', name: targetLabel(target), host: target.host, topic, messageId: msgId, ok: true, status: res.status };
}

/** WxPusher / Telegram / Server酱 / Bark 统一交给随包 Node 工作进程。 */
async function sendViaWorker(target, payload, callId) {
  const params = {
    summary: payload.title || `${BRAND} 通知`,
    content: payload.message || '',
    url: payload.click && String(payload.click).startsWith('https://') ? String(payload.click) : undefined,
    markdown: payload.markdown == null ? undefined : Boolean(payload.markdown),
  };
  if (target.type === 'wxpusher') {
    params.uids = splitList(target.uids);
    params.topicIds = splitList(target.topicIds)
      .map((value) => Number(value))
      .filter((value) => Number.isInteger(value) && value > 0);
    params.contentType = payload.markdown ? 3 : Number(target.contentType || 1);
  }
  if (target.type === 'telegram') params.chatId = target.chatId || '';
  if (target.type === 'bark') params.group = target.group || 'Cindy';

  const request = { method: `notify/${target.type}`, params, timeoutMs: 25000 };
  if (callId) request.callId = callId;
  const res = await cindy.node.request(request);
  if (!res.ok) {
    return { id: target.id, channel: target.type, name: targetLabel(target), ok: false, error: res.message || '调用本地工作进程失败' };
  }
  const inner = res.result || {};
  if (!inner.ok) {
    return { id: target.id, channel: target.type, name: targetLabel(target), ok: false, error: inner.error || '发送失败' };
  }
  return { id: target.id, channel: target.type, name: targetLabel(target), ok: true, detail: inner.count || inner.messageId || undefined };
}

function sendTarget(target, payload, callId) {
  if (target.type === 'custom') return sendCustom(target, payload, callId);
  if (target.type === 'ntfy') return sendNtfy(target, payload, callId);
  return sendViaWorker(target, payload, callId);
}

/* ───────────────── 目标选择（按 id / 备注名 / 服务器地址） ───────────────── */

/** 把 "a, b" 或 ["a", "b"] 归一成去重后的字符串数组。 */
function normalizeSelectors(value) {
  if (value == null) return [];
  const list = Array.isArray(value) ? value : String(value).split(/[,，;；\n]+/);
  const out = [];
  for (const item of list) {
    const key = String(item == null ? '' : item).trim();
    if (!key) continue;
    if (!out.some((seen) => seen.toLowerCase() === key.toLowerCase())) out.push(key);
  }
  return out;
}

/** 目标的可读地址：ntfy 为 host/topic，自建接口为 host+path，其它渠道留空。 */
function targetAddress(target) {
  if (target.type === 'ntfy') return `${target.host || ''}/${target.topic || ''}`;
  if (target.type === 'custom') return `${target.host || ''}${target.path || ''}`;
  return '';
}

function matchTargets(targets, selectors) {
  const picked = [];
  const unmatched = [];
  for (const selector of selectors) {
    const key = selector.toLowerCase();
    const hits = targets.filter((target) =>
      [target.id, target.name, targetAddress(target)]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase() === key),
    );
    if (hits.length === 0) {
      unmatched.push(selector);
      continue;
    }
    for (const hit of hits) if (!picked.includes(hit)) picked.push(hit);
  }
  return { picked, unmatched };
}

function describeTargets(targets) {
  return targets.map((target) => (target.name ? `${target.name}(${target.id})` : target.id)).join('、');
}

/**
 * 派发通知。
 * - opts.targets：按 id / 备注名 / host/topic 精确挑选目标（显式指定时不受启用开关限制）
 * - opts.channel：按渠道类型筛选（all 或 custom/ntfy/…）；填非类型值时会当作目标选择器
 * - opts.automatic：自动事件专用，只看启用开关的渠道；手动发送传 false/不传
 * - parallel：同时发送所有选中目标；fallback：按顺序发送，成功即停
 */
async function dispatchNotifications(payload, opts) {
  const cfg = await loadConfig(false);
  const other = opts || {};
  const callId = other.callId;

  const selectors = [];
  if (other.targetId) selectors.push(String(other.targetId).trim());
  for (const key of normalizeSelectors(other.targets)) {
    if (!selectors.some((seen) => seen.toLowerCase() === key.toLowerCase())) selectors.push(key);
  }

  const channel = String(other.channel || 'all').trim() || 'all';
  if (channel !== 'all' && !CHANNEL_TYPES.includes(channel)) {
    if (!selectors.some((seen) => seen.toLowerCase() === channel.toLowerCase())) selectors.push(channel);
  }

  let targets;
  let unmatched = [];
  const automatic = Boolean(other.automatic);
  if (selectors.length > 0) {
    const matched = matchTargets(cfg.targets, selectors);
    targets = matched.picked;
    unmatched = matched.unmatched;
  } else {
    // 启用开关只管控自动推送；手动发送（工具调用、设置页测试）不看开关
    targets = cfg.targets.filter(
      (item) => (!automatic || item.enabled) && (channel === 'all' || item.type === channel),
    );
  }

  if (targets.length === 0) {
    const configured = cfg.targets.filter((item) => channel === 'all' || item.type === channel);
    let message;
    if (unmatched.length > 0) {
      message = `未找到指定目标：${unmatched.join('、')}。当前已配置的目标：${describeTargets(cfg.targets) || '（无）'}`;
    } else if (automatic && configured.length > 0) {
      message = '匹配到的渠道开关都已关闭，自动通知不会发送（开关只影响自动推送）。';
    } else {
      message = '没有可用的推送渠道，请先在插件设置中添加至少一个渠道。';
    }
    return { sent: false, results: [], unmatched, message };
  }

  const mode = cfg.auto.sendMode === 'fallback' ? 'fallback' : 'parallel';
  const results = [];

  if (mode === 'fallback' && targets.length > 1) {
    for (const target of targets) {
      const result = await sendTarget(target, payload, callId);
      results.push(result);
      if (result.ok) break;
    }
  } else {
    const settled = await Promise.all(targets.map((target) => sendTarget(target, payload, callId)));
    results.push(...settled);
  }

  const outcome = { sent: results.some((item) => item.ok), mode, results };
  if (unmatched.length > 0) outcome.unmatched = unmatched;
  return outcome;
}

/* ───────────────────────────── 自动事件 ───────────────────────────── */

function shouldThrottle(key, cooldownSeconds) {
  const windowMs = Math.max(0, Number(cooldownSeconds || 0)) * 1000;
  if (windowMs === 0) return false;
  const now = Date.now();
  const prev = lastSentMap.get(key) || 0;
  if (now - prev < windowMs) return true;
  lastSentMap.set(key, now);
  if (lastSentMap.size > 200) {
    const oldest = lastSentMap.keys().next().value;
    lastSentMap.delete(oldest);
  }
  return false;
}

function buildTitle(label, sessionTitle) {
  return sessionTitle ? `${BRAND} · ${label} · ${sessionTitle}` : `${BRAND} · ${label}`;
}

async function handleTurnEnd(cfg, data) {
  const reason = data.endReason || 'completed';
  if (reason === 'interrupted') return;

  const isError = reason === 'error';
  if (isError && !cfg.auto.onTurnError) return;
  if (!isError && !cfg.auto.onTurnCompleted) return;

  const minMs = Math.max(0, Number(cfg.auto.minDurationSeconds || 0)) * 1000;
  if (!isError && Number(data.durationMs || 0) < minMs) return;

  const sessionId = data.sessionId || '';
  if (shouldThrottle(`${sessionId}:turn:${reason}`, cfg.auto.cooldownSeconds)) return;

  // turn-end 时本轮消息可能还没落库：按本轮开始时间筛掉上一轮内容，短暂重试后再兜底。
  const durationMs = Number(data.durationMs || 0);
  const turnStartMs = durationMs > 0 ? Date.now() - durationMs : 0;
  const snapshot = isError ? await readSessionSnapshot(sessionId, false) : await readTurnReply(sessionId, turnStartMs);
  const label = isError ? '任务出错' : '回复完成';
  const modelName = data.model || snapshot.model;
  const meta = [data.durationMs != null ? `耗时 ${formatDuration(data.durationMs)}` : '', modelName ? `模型 ${modelName}` : '']
    .filter(Boolean)
    .join(' · ');

  const reply = clip(snapshot.reply, cfg.auto.snippetLimit);
  let message;
  if (isError) {
    message = `本轮任务异常结束${meta ? `（${meta}）` : ''}，请回到 Cindy 查看详情。`;
  } else if (reply) {
    message = reply;
  } else {
    message = `本轮回复已完成${meta ? `（${meta}）` : ''}，请回到 Cindy 查看结果。`;
  }

  await dispatchNotifications(
    {
      title: buildTitle(label, snapshot.title),
      message,
      event: isError ? 'turn-error' : 'turn-completed',
      sessionId,
      click: snapshot.sessionUrl,
      tags: isError ? ['warning'] : ['white_check_mark'],
      priority: isError ? 'high' : undefined,
    },
    { automatic: true },
  );
}

async function handleAttention(cfg, data, kind) {
  const sessionId = data.sessionId || '';
  const enabled = kind === 'approval' ? cfg.auto.onApproval : cfg.auto.onUserInput;
  if (!enabled) return;
  if (shouldThrottle(`${sessionId}:${kind}`, cfg.auto.cooldownSeconds)) return;

  const snapshot = await readSessionSnapshot(sessionId, false);
  const isApproval = kind === 'approval';
  await dispatchNotifications(
    {
      title: buildTitle(isApproval ? '等待审批' : '等待回答', snapshot.title),
      message: isApproval
        ? '当前任务有待确认的权限或计划审批，处理完才会继续。'
        : '当前任务向你发起了提问，回答后才会继续。',
      event: isApproval ? 'approval' : 'user-input',
      sessionId,
      click: snapshot.sessionUrl,
      tags: [isApproval ? 'bell' : 'question'],
      priority: 'high',
    },
    { automatic: true },
  );
}

async function handleAutoEvent(msg) {
  if (msg.dropped && msg.dropped > 0) sessionTitleCache.clear();
  const cfg = await loadConfig(false);
  if (!cfg.auto.enabled) return;

  const data = msg.data || {};
  if (msg.name === 'did-turn-end') await handleTurnEnd(cfg, data);
  else if (msg.name === 'did-approval-start') await handleAttention(cfg, data, 'approval');
  else if (msg.name === 'did-user-input-start') await handleAttention(cfg, data, 'input');
}

/* ───────────────────────────── Agent 工具 ───────────────────────────── */

async function handleStatusTool(msg) {
  const [cfg, secrets] = await Promise.all([
    loadConfig(true),
    (async () => {
      try {
        const res = await fetch('/secrets');
        return res.ok ? await res.json() : [];
      } catch {
        return [];
      }
    })(),
  ]);

  const savedSecrets = {};
  for (const item of secrets || []) {
    if (item && item.key) savedSecrets[item.key] = Boolean(item.saved);
  }

  await cindy.send({
    type: 'tool-result',
    callId: msg.callId,
    ok: true,
    result: {
      auto: cfg.auto,
      targets: cfg.targets,
      secretsSaved: savedSecrets,
    },
  });
}

async function handleSendTool(msg) {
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

  // targets / target 都可以，单个字符串或数组都接受；channel 填非类型值时同样按目标选择器处理
  const selectors = normalizeSelectors(args.targets != null ? args.targets : args.target);
  const outcome = await dispatchNotifications(
    {
      title: String(args.title || `${BRAND} 通知`).trim() || `${BRAND} 通知`,
      message,
      topic: args.topic,
      priority: args.priority,
      click: args.click,
      markdown: args.markdown,
      event: 'manual',
    },
    { channel: args.channel || 'all', targets: selectors, callId: msg.callId },
  );

  if (!outcome.sent) {
    await cindy.send({
      type: 'tool-result',
      callId: msg.callId,
      ok: false,
      errorCode: 'DELIVERY_FAILED',
      message: outcome.message || outcome.results.map((item) => `${item.name}: ${item.error}`).join('; '),
    });
    return;
  }

  await cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result: outcome });
}

/* ───────────────────────────── 入口 ───────────────────────────── */

const bc = new BroadcastChannel(CHANNEL_NAME);

bc.onmessage = async (event) => {
  const msg = event.data || {};
  if (msg.type === 'settings-changed') {
    await loadConfig(true);
    return;
  }
  if (msg.type === 'test-send') {
    await loadConfig(true);
    const dict = await loadLocaleDict();
    const outcome = await dispatchNotifications(
      {
        title: msg.title || dict.testMsgTitle || BRAND,
        message: msg.message || dict.testMsgBody || '',
        event: 'test',
        tags: ['white_check_mark'],
      },
      { targetId: msg.targetId, channel: msg.channel || 'all' },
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
    if (msg.tool === 'notify_status') await handleStatusTool(msg);
    else if (msg.tool === 'notify_send') await handleSendTool(msg);
  }
});

loadConfig(true);
