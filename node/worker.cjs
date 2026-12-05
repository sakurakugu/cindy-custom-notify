'use strict';

const readline = require('node:readline');

function reply(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

/** 经主机代发请求（网络走宿主 network 通道，不在 Worker 内直连）。 */
async function httpRequest(url, { method = 'POST', headers = {}, body = '', timeoutMs = 15000 } = {}) {
  const request = { url, method, headers, timeoutMs };
  if (body) request.body = body;
  const res = await cindy.fetch(request);
  if (!res || res.ok !== true) {
    throw new Error((res && res.message) || '请求失败');
  }
  return { status: res.status || 0, body: typeof res.body === 'string' ? res.body : '' };
}

function parseJson(raw) {
  try {
    return JSON.parse(raw || '');
  } catch {
    return null;
  }
}

const fail = (message) => ({ ok: false, error: message });
const success = (detail) => ({ ok: true, ...(detail || {}) });

async function sendWxPusher(secrets, payload) {
  const appToken = String(secrets.wxpusher_app_token || '').trim();
  if (!appToken) return fail('未配置 WxPusher AppToken');

  const uids = Array.isArray(payload.uids) ? payload.uids.filter(Boolean) : [];
  const topicIds = Array.isArray(payload.topicIds) ? payload.topicIds.filter((n) => Number.isInteger(n) && n > 0) : [];
  if (uids.length === 0 && topicIds.length === 0) return fail('未填写接收者 UID 或 Topic ID');

  const body = {
    appToken,
    content: String(payload.content || '').slice(0, 20000),
    summary: String(payload.summary || 'Cindy 通知').slice(0, 100),
    contentType: [1, 2, 3].includes(Number(payload.contentType)) ? Number(payload.contentType) : 1,
  };
  if (uids.length) body.uids = uids;
  if (topicIds.length) body.topicIds = topicIds;
  if (payload.url) body.url = payload.url;

  const res = await httpRequest('https://wxpusher.zjiecode.com/api/send/message', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
  });
  const data = parseJson(res.body);
  if (res.status < 200 || res.status >= 300) return fail(`HTTP ${res.status}: ${res.body.slice(0, 160)}`);
  if (!data || data.code !== 1000) return fail((data && data.msg) || 'WxPusher 返回异常');
  const items = Array.isArray(data.data) ? data.data : [];
  const failed = items.filter((item) => item && item.code !== 1000);
  if (items.length > 0 && failed.length === items.length) return fail(failed[0].status || '所有接收方均发送失败');
  return success({ count: items.length || 1 });
}

async function sendTelegram(secrets, payload) {
  const token = String(secrets.telegram_bot_token || '').trim();
  if (!token) return fail('未配置 Telegram 机器人密钥');
  const chatId = String(payload.chatId || '').trim();
  if (!chatId) return fail('未填写 Telegram Chat ID');

  const text = `${payload.summary ? `${payload.summary}\n\n` : ''}${payload.content || ''}`.slice(0, 4000);
  const body = {
    chat_id: chatId,
    text,
    disable_web_page_preview: !payload.url,
  };

  const res = await httpRequest(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
  });
  const data = parseJson(res.body);
  if (res.status < 200 || res.status >= 300) {
    return fail(`HTTP ${res.status}: ${String((data && data.description) || res.body).slice(0, 160)}`);
  }
  if (!data || data.ok !== true) {
    return fail(String((data && data.description) || 'Telegram 返回异常'));
  }
  return success({ messageId: data.result && data.result.message_id });
}

async function sendServerChan(secrets, payload) {
  const key = String(secrets.serverchan_key || '').trim();
  if (!key) return fail('未配置 Server酱 SendKey');
  const form = new URLSearchParams({
    title: String(payload.summary || 'Cindy 通知').slice(0, 32),
    desp: String(payload.content || '').slice(0, 20000),
  });
  const res = await httpRequest(`https://sctapi.ftqq.com/${encodeURIComponent(key)}.send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' },
    body: form.toString(),
  });
  const data = parseJson(res.body);
  if (res.status < 200 || res.status >= 300) return fail(`HTTP ${res.status}: ${res.body.slice(0, 160)}`);
  if (!data) return fail('Server酱返回内容无法解析');
  if (data.code !== undefined && data.code !== 0) return fail(String(data.message || `code=${data.code}`));
  return success();
}

async function sendBark(secrets, payload) {
  const deviceKey = String(secrets.bark_key || '').trim();
  if (!deviceKey) return fail('未配置 Bark 设备密钥');
  const body = {
    device_key: deviceKey,
    title: String(payload.summary || 'Cindy 通知').slice(0, 100),
    body: String(payload.content || '').slice(0, 4000),
    group: String(payload.group || 'Cindy').slice(0, 64),
  };
  if (payload.url) body.url = payload.url;

  const res = await httpRequest('https://api.day.app/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
  });
  const data = parseJson(res.body);
  if (res.status < 200 || res.status >= 300) return fail(`HTTP ${res.status}: ${res.body.slice(0, 160)}`);
  if (data && data.code !== undefined && data.code !== 200) {
    return fail(String(data.message || `code=${data.code}`));
  }
  return success();
}

const SENDERS = {
  wxpusher: sendWxPusher,
  telegram: sendTelegram,
  serverchan: sendServerChan,
  bark: sendBark,
};

async function handleSend(request, channel) {
  const params = request.params || {};
  const sender = SENDERS[channel];
  if (!sender) return fail(`不支持的渠道：${channel}`);

  const secrets = request.cindy && request.cindy.secrets ? request.cindy.secrets : {};
  try {
    const result = await sender(secrets, params);
    return { ...result, channel };
  } catch (err) {
    return { ...fail((err && err.message) || '发送失败'), channel };
  }
}

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    reply({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }

  try {
    const method = String(request.method || '');
    if (method.startsWith('notify/')) {
      const result = await handleSend(request, method.slice('notify/'.length));
      reply({ jsonrpc: '2.0', id: request.id, result });
      return;
    }
    reply({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } });
  } catch (err) {
    reply({
      jsonrpc: '2.0',
      id: request.id,
      error: { code: -32000, message: (err && err.message) || 'Internal worker error' },
    });
  }
});
