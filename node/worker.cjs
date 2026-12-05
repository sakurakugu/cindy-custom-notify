'use strict';

const readline = require('node:readline');
const https = require('node:https');

function reply(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function postJsonHttps(urlString, payload, timeoutMs) {
  return new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const parsed = new URL(urlString);
    const req = https.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || 443,
        path: parsed.pathname + parsed.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': body.length,
        },
        timeout: timeoutMs || 15000,
      },
      (res) => {
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total <= 256 * 1024) chunks.push(chunk);
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode || 0, body: text });
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error('WxPusher request timeout'));
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function handleWxPusherSend(params, secrets) {
  const appToken = secrets && typeof secrets.wxpusher_app_token === 'string'
    ? secrets.wxpusher_app_token.trim()
    : '';
  if (!appToken) {
    return { ok: false, error: '未配置 WxPusher AppToken，请在插件设置中保存' };
  }

  const uids = Array.isArray(params.uids)
    ? params.uids.map((v) => String(v).trim()).filter(Boolean)
    : [];
  const topicIds = Array.isArray(params.topicIds)
    ? params.topicIds.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0)
    : [];
  if (uids.length === 0 && topicIds.length === 0) {
    return { ok: false, error: 'WxPusher 至少需要填写一个 UID 或 Topic ID' };
  }

  const contentType = [1, 2, 3].includes(Number(params.contentType))
    ? Number(params.contentType)
    : 1;
  const payload = {
    appToken,
    content: String(params.content || '').slice(0, 20000),
    summary: String(params.summary || 'Cindy 通知').slice(0, 100),
    contentType,
  };
  if (uids.length > 0) payload.uids = uids;
  if (topicIds.length > 0) payload.topicIds = topicIds;
  if (params.url && typeof params.url === 'string' && params.url.startsWith('https://')) {
    payload.url = params.url;
  }

  try {
    const res = await postJsonHttps('https://wxpusher.zjiecode.com/api/send/message', payload, 15000);
    let parsed = null;
    try {
      parsed = JSON.parse(res.body);
    } catch {
      parsed = null;
    }
    if (res.status < 200 || res.status >= 300) {
      return { ok: false, error: `HTTP ${res.status}: ${(res.body || '').slice(0, 200)}` };
    }
    if (!parsed || parsed.code !== 1000) {
      return { ok: false, error: (parsed && parsed.msg) || `WxPusher 返回异常 (code=${parsed && parsed.code})` };
    }
    const items = Array.isArray(parsed.data) ? parsed.data : [];
    const failed = items.filter((item) => item && item.code !== 1000);
    if (items.length > 0 && failed.length === items.length) {
      return { ok: false, error: failed[0].status || 'WxPusher 所有接收方均发送失败' };
    }
    return { ok: true, count: items.length || 1 };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : 'WxPusher 网络请求失败' };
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
    if (request.method === 'wxpusher/send') {
      const secrets = request.cindy && request.cindy.secrets ? request.cindy.secrets : {};
      const result = await handleWxPusherSend(request.params || {}, secrets);
      reply({ jsonrpc: '2.0', id: request.id, result });
      return;
    }
    reply({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } });
  } catch (err) {
    reply({
      jsonrpc: '2.0',
      id: request.id,
      error: { code: -32000, message: err && err.message ? err.message : 'Internal worker error' },
    });
  }
});
