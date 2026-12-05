'use strict';

const CHANNEL_NAME = 'custom-notify';
const bc = new BroadcastChannel(CHANNEL_NAME);

const I18N = {
  zh: {
    autoTitle: '自动通知规则',
    autoSub: '监听任务状态变化，自动向已启用的渠道推送消息',
    evtCompleted: '回复完成',
    evtError: '任务出错',
    evtApproval: '等待审批',
    evtInput: '等待提问回答',
    minDuration: '完成提醒最短耗时（秒）',
    cooldown: '防刷屏冷却（秒）',
    customTitle: '自建推送接口（Webhook / FeatherNest）',
    customSub: '通过 HTTPS 发送自定义 JSON，Token 存于主机保险库并以 Bearer 注入',
    customHost: '服务器域名（不含 https://）',
    customToken: '访问令牌（Bearer Token）',
    customPath: '接口路径',
    customMethod: '请求方法',
    customTemplate: 'JSON 请求体模板（支持 {{title}} {{content}} {{event}} {{time}}）',
    ntfyTitle: 'ntfy 推送',
    ntfySub: '兼容官方 ntfy.sh 与自建 ntfy 服务器',
    ntfyHost: '服务器域名（不含 https://）',
    ntfyToken: '访问令牌（Bearer Token）',
    ntfyTopic: '默认主题（Topic）',
    ntfyPriority: '默认优先级',
    ntfyMarkdown: '启用 Markdown 渲染',
    wxTitle: 'WxPusher 微信推送',
    wxSub: 'AppToken 加密存于主机保险库，支持 UID 与 Topic ID',
    wxConsole: '前往 WxPusher 控制台获取 AppToken ↗',
    wxUids: '接收者 UID（多个用逗号分隔）',
    wxTopics: 'Topic ID（多个用逗号分隔）',
    wxContentType: '正文格式',
    saveConn: '添加 / 更新连接',
    saveToken: '保存密钥',
    clear: '清除',
    saveSettings: '保存设置',
    testSend: '发送测试通知',
    noConn: '尚未添加连接',
    defaultTag: '默认',
    setDefault: '设为默认',
    del: '删除',
    secretSaved: '已保存 AppToken',
    secretMissing: '尚未配置 AppToken',
    savedOk: '设置已保存',
    testing: '正在发送测试通知...',
  },
  en: {
    autoTitle: 'Auto Notification Rules',
    autoSub: 'Automatically push to enabled channels when task state changes',
    evtCompleted: 'Turn completed',
    evtError: 'Turn error',
    evtApproval: 'Waiting for approval',
    evtInput: 'Waiting for user input',
    minDuration: 'Min duration for completion (s)',
    cooldown: 'Cooldown per session (s)',
    customTitle: 'Self-Hosted Push Endpoint',
    customSub: 'Send custom JSON over HTTPS with Bearer token stored in Host vault',
    customHost: 'Server host (without https://)',
    customToken: 'Access token (Bearer)',
    customPath: 'Endpoint path',
    customMethod: 'HTTP method',
    customTemplate: 'JSON body template ({{title}} {{content}} {{event}} {{time}})',
    ntfyTitle: 'ntfy Push',
    ntfySub: 'Works with ntfy.sh and self-hosted ntfy servers',
    ntfyHost: 'Server host (without https://)',
    ntfyToken: 'Access token (Bearer)',
    ntfyTopic: 'Default topic',
    ntfyPriority: 'Default priority',
    ntfyMarkdown: 'Enable Markdown',
    wxTitle: 'WxPusher',
    wxSub: 'AppToken is stored in Host vault; supports UIDs and Topic IDs',
    wxConsole: 'Open WxPusher Console ↗',
    wxUids: 'Recipient UIDs (comma-separated)',
    wxTopics: 'Topic IDs (comma-separated)',
    wxContentType: 'Content type',
    saveConn: 'Add / Update Connection',
    saveToken: 'Save Secret',
    clear: 'Clear',
    saveSettings: 'Save Settings',
    testSend: 'Send Test Notification',
    noConn: 'No connection added yet',
    defaultTag: 'Default',
    setDefault: 'Set default',
    del: 'Remove',
    secretSaved: 'AppToken saved',
    secretMissing: 'AppToken not configured',
    savedOk: 'Settings saved',
    testing: 'Sending test notification...',
  },
};

let lang = 'zh';
const $ = (id) => document.getElementById(id);

function t(key) {
  return (I18N[lang] && I18N[lang][key]) || I18N.en[key] || key;
}

function applyLocale() {
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    if (key) el.textContent = t(key);
  });
}

function setStatus(text, kind) {
  const el = $('statusMsg');
  el.textContent = text || '';
  el.className = `status-msg${kind ? ` ${kind}` : ''}`;
}

function normalizeHost(raw) {
  return String(raw || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .toLowerCase();
}

function renderConnections(containerId, key, list) {
  const box = $(containerId);
  box.innerHTML = '';
  const group = list.find((g) => g && g.key === key);
  const conns = group && Array.isArray(group.connections) ? group.connections : [];
  if (conns.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'secret-status';
    empty.textContent = t('noConn');
    box.appendChild(empty);
    return;
  }
  conns.forEach((conn) => {
    const row = document.createElement('div');
    row.className = 'conn-item';

    const meta = document.createElement('div');
    meta.className = 'conn-meta';
    const hostSpan = document.createElement('strong');
    hostSpan.textContent = conn.host;
    meta.appendChild(hostSpan);
    if (conn.tail) {
      const tailSpan = document.createElement('span');
      tailSpan.textContent = `••••${conn.tail}`;
      meta.appendChild(tailSpan);
    }
    if (conn.isDefault) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = t('defaultTag');
      meta.appendChild(badge);
    }

    const ops = document.createElement('div');
    ops.className = 'conn-ops';
    if (!conn.isDefault) {
      const defBtn = document.createElement('button');
      defBtn.type = 'button';
      defBtn.className = 'btn-ghost';
      defBtn.textContent = t('setDefault');
      defBtn.onclick = async () => {
        await fetch(`/connections/${key}/default`, {
          method: 'POST',
          body: JSON.stringify({ connectionId: conn.id }),
        });
        await refreshConnections();
      };
      ops.appendChild(defBtn);
    }
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn-ghost';
    delBtn.textContent = t('del');
    delBtn.onclick = async () => {
      await fetch(`/connections/${key}/${conn.id}`, { method: 'DELETE' });
      await refreshConnections();
    };
    ops.appendChild(delBtn);

    row.appendChild(meta);
    row.appendChild(ops);
    box.appendChild(row);
  });
}

async function refreshConnections() {
  try {
    const res = await fetch('/connections');
    const list = res.ok ? await res.json() : [];
    renderConnections('customConnList', 'custom_push', list);
    renderConnections('ntfyConnList', 'ntfy_server', list);
  } catch {
    // 忽略读取异常
  }
}

async function refreshSecrets() {
  try {
    const res = await fetch('/secrets');
    const list = res.ok ? await res.json() : [];
    const wx = list.find((item) => item && item.key === 'wxpusher_app_token');
    const statusEl = $('wxSecretStatus');
    if (wx && wx.saved) {
      statusEl.textContent = wx.tail ? `${t('secretSaved')} (••••${wx.tail})` : t('secretSaved');
    } else {
      statusEl.textContent = t('secretMissing');
    }
  } catch {
    // 忽略读取异常
  }
}

async function addConnection(key, hostInputId, tokenInputId) {
  const host = normalizeHost($(hostInputId).value);
  const token = String($(tokenInputId).value || '').trim();
  if (!host || !token) {
    setStatus(lang === 'zh' ? '请填写服务器域名和访问令牌' : 'Please enter both host and token', 'err');
    return;
  }
  setStatus(lang === 'zh' ? '正在等待主机确认连接...' : 'Waiting for host confirmation...', '');
  const res = await fetch(`/connections/${key}`, {
    method: 'POST',
    body: JSON.stringify({ host, token }),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) {
    setStatus(`${lang === 'zh' ? '添加失败' : 'Failed'}: ${data.error || res.status}`, 'err');
    return;
  }
  $(tokenInputId).value = '';
  setStatus(lang === 'zh' ? `连接已保存：${host}` : `Connection saved: ${host}`, 'ok');
  await refreshConnections();
}

function collectConfig() {
  return {
    auto: {
      enabled: $('autoEnabled').checked,
      onTurnCompleted: $('onTurnCompleted').checked,
      onTurnError: $('onTurnError').checked,
      onApproval: $('onApproval').checked,
      onUserInput: $('onUserInput').checked,
      minDurationSeconds: Math.max(0, Number($('minDurationSeconds').value || 0)),
      cooldownSeconds: Math.max(0, Number($('cooldownSeconds').value || 0)),
    },
    custom: {
      enabled: $('customEnabled').checked,
      path: String($('customPath').value || '/api/v1/notifications/send').trim(),
      method: $('customMethod').value || 'POST',
      bodyTemplate: String($('customBodyTemplate').value || '{"title":"{{title}}","content":"{{content}}"}'),
    },
    ntfy: {
      enabled: $('ntfyEnabled').checked,
      defaultTopic: String($('ntfyDefaultTopic').value || 'cindy').trim(),
      defaultPriority: $('ntfyDefaultPriority').value || 'default',
      markdown: $('ntfyMarkdown').checked,
    },
    wxpusher: {
      enabled: $('wxEnabled').checked,
      uids: String($('wxUids').value || '').trim(),
      topicIds: String($('wxTopicIds').value || '').trim(),
      contentType: Number($('wxContentType').value || 1),
    },
  };
}

async function saveConfig() {
  const cfg = collectConfig();
  const res = await fetch('/kv', {
    method: 'PUT',
    body: JSON.stringify(cfg),
  });
  if (!res.ok) {
    setStatus(`Save failed (${res.status})`, 'err');
    return false;
  }
  bc.postMessage({ type: 'settings-changed' });
  setStatus(t('savedOk'), 'ok');
  return true;
}

async function init() {
  try {
    const ctxRes = await fetch('/app-context');
    if (ctxRes.ok) {
      const ctx = await ctxRes.json();
      const locale = String((ctx && (ctx.locale || ctx.language)) || '').toLowerCase();
      lang = locale.startsWith('zh') ? 'zh' : locale ? 'en' : 'zh';
    }
  } catch {
    lang = 'zh';
  }
  applyLocale();

  try {
    const kvRes = await fetch('/kv');
    const raw = kvRes.ok ? await kvRes.json() : {};
    const auto = raw.auto || {};
    const custom = raw.custom || {};
    const ntfy = raw.ntfy || {};
    const wx = raw.wxpusher || {};

    $('autoEnabled').checked = auto.enabled !== false;
    $('onTurnCompleted').checked = auto.onTurnCompleted !== false;
    $('onTurnError').checked = auto.onTurnError !== false;
    $('onApproval').checked = auto.onApproval !== false;
    $('onUserInput').checked = auto.onUserInput !== false;
    $('minDurationSeconds').value = auto.minDurationSeconds != null ? auto.minDurationSeconds : 0;
    $('cooldownSeconds').value = auto.cooldownSeconds != null ? auto.cooldownSeconds : 3;

    $('customEnabled').checked = Boolean(custom.enabled);
    $('customPath').value = custom.path || '/api/v1/notifications/send';
    $('customMethod').value = custom.method || 'POST';
    $('customBodyTemplate').value = custom.bodyTemplate || '{"title":"{{title}}","content":"{{content}}"}';

    $('ntfyEnabled').checked = Boolean(ntfy.enabled);
    $('ntfyDefaultTopic').value = ntfy.defaultTopic || 'cindy';
    $('ntfyDefaultPriority').value = ntfy.defaultPriority || 'default';
    $('ntfyMarkdown').checked = Boolean(ntfy.markdown);

    $('wxEnabled').checked = Boolean(wx.enabled);
    $('wxUids').value = wx.uids || '';
    $('wxTopicIds').value = wx.topicIds || '';
    $('wxContentType').value = String(wx.contentType || 1);
  } catch {
    // 使用默认值
  }

  await Promise.all([refreshConnections(), refreshSecrets()]);

  $('addCustomConn').onclick = () => addConnection('custom_push', 'customHostInput', 'customTokenInput');
  $('addNtfyConn').onclick = () => addConnection('ntfy_server', 'ntfyHostInput', 'ntfyTokenInput');

  $('saveWxToken').onclick = async () => {
    const value = String($('wxAppTokenInput').value || '').trim();
    if (!value) {
      setStatus(lang === 'zh' ? '请先输入 AppToken' : 'Please enter AppToken', 'err');
      return;
    }
    const res = await fetch('/secrets/wxpusher_app_token', {
      method: 'PUT',
      body: JSON.stringify({ value }),
    });
    if (!res.ok) {
      setStatus(`Save failed (${res.status})`, 'err');
      return;
    }
    $('wxAppTokenInput').value = '';
    setStatus(t('secretSaved'), 'ok');
    await refreshSecrets();
  };

  $('clearWxToken').onclick = async () => {
    await fetch('/secrets/wxpusher_app_token', { method: 'DELETE' });
    await refreshSecrets();
    setStatus(t('secretMissing'), '');
  };

  $('saveAll').onclick = () => saveConfig();

  $('testAll').onclick = async () => {
    const ok = await saveConfig();
    if (!ok) return;
    setStatus(t('testing'), '');
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    bc.postMessage({
      type: 'test-send',
      requestId,
      channel: 'all',
    });
  };
}

bc.onmessage = (event) => {
  const msg = event.data || {};
  if (msg.type !== 'test-result') return;
  const outcome = msg.outcome || {};
  if (!outcome.results || outcome.results.length === 0) {
    setStatus(outcome.message || 'No channels enabled', 'err');
    return;
  }
  const summary = outcome.results
    .map((r) => (r.ok ? `${r.channel}: OK` : `${r.channel}: ${r.error || 'FAIL'}`))
    .join(' | ');
  setStatus(summary, outcome.sent ? 'ok' : 'err');
};

init();
