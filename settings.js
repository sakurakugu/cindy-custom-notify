'use strict';

const CHANNEL_NAME = 'custom-notify';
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

const TYPE_META = {
  custom: {
    labelKey: 'typeCustom',
    authKind: 'connection',
    connKey: 'custom_push',
    hostPlaceholder: 'www.你的域名.com',
    tokenPlaceholder: 'fn_push_...',
    console: null,
  },
  ntfy: {
    labelKey: 'typeNtfy',
    authKind: 'connection',
    connKey: 'ntfy_server',
    hostPlaceholder: 'api.你的域名.com',
    tokenPlaceholder: 'tk_... / fn_push_...',
    console: { href: 'https://docs.ntfy.sh/', labelKey: 'ntfyConsole' },
  },
  wxpusher: {
    labelKey: 'typeWxpusher',
    authKind: 'secret',
    secretKey: 'wxpusher_app_token',
    tokenLabelKey: 'wxTokenLabel',
    tokenPlaceholder: 'AT_...',
    console: { href: 'https://wxpusher.zjiecode.com/admin/main/app/appInfo', labelKey: 'wxConsole' },
  },
  telegram: {
    labelKey: 'typeTelegram',
    authKind: 'secret',
    secretKey: 'telegram_bot_token',
    tokenLabelKey: 'tgTokenLabel',
    tokenPlaceholder: '123456:ABC-DEF...',
    console: { href: 'https://t.me/BotFather', labelKey: 'tgConsole' },
  },
  serverchan: {
    labelKey: 'typeServerchan',
    authKind: 'secret',
    secretKey: 'serverchan_key',
    tokenLabelKey: 'scTokenLabel',
    tokenPlaceholder: 'sctp123abc...',
    console: { href: 'https://sct.ftqq.com/sendkey', labelKey: 'scConsole' },
  },
  bark: {
    labelKey: 'typeBark',
    authKind: 'secret',
    secretKey: 'bark_key',
    tokenLabelKey: 'barkTokenLabel',
    tokenPlaceholder: 'abcDEF123...',
    console: { href: 'https://github.com/Finb/Bark', labelKey: 'barkConsole' },
  },
};

const $ = (id) => document.getElementById(id);
const bc = new BroadcastChannel(CHANNEL_NAME);

let dict = {};
let fallbackDict = {};
let config = { auto: { ...DEFAULT_AUTO }, targets: [] };
let connections = [];
let secrets = [];
let editingTargetId = null;
let confirmDeleteId = null;

function t(key, vars) {
  let text = (dict && dict[key]) || (fallbackDict && fallbackDict[key]) || key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) text = text.replace(`{${k}}`, String(v));
  }
  return text;
}

function escapeAttr(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function field(label, inner) {
  return `<label class="field"><span>${label}</span>${inner}</label>`;
}

function setStatus(text, kind) {
  const el = $('statusMsg');
  if (!el) return;
  el.textContent = text || '';
  el.className = `status-msg${kind ? ` ${kind}` : ''}`;
}

/* ───────────────────────────── 语言包加载 ───────────────────────────── */

async function loadLocaleFile(name) {
  try {
    const res = await fetch(`/i18n/${name}.json`);
    if (!res.ok) return {};
    const data = await res.json();
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

async function loadI18n() {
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
  document.documentElement.lang = langFile === 'zh-cn' ? 'zh-CN' : 'en';

  fallbackDict = await loadLocaleFile('en');
  dict = langFile === 'en' ? fallbackDict : await loadLocaleFile(langFile);
}

/* ───────────────────────────── 地址与凭证辅助 ───────────────────────────── */

function normalizeHost(raw) {
  return String(raw || '')
    .trim()
    .replace(/^[a-z]+:\/\//i, '')
    .replace(/[/?#].*$/, '')
    .toLowerCase();
}

function splitHostAndPath(raw) {
  const text = String(raw || '').trim();
  const withoutScheme = text.replace(/^[a-z]+:\/\//i, '');
  const slashIndex = withoutScheme.search(/[/?#]/);
  return {
    host: normalizeHost(text),
    path: slashIndex >= 0 ? withoutScheme.slice(slashIndex).replace(/[?#].*$/, '') : '',
  };
}

function hasSavedHost(connKey, host) {
  const group = connections.find((item) => item && item.key === connKey);
  const list = group && Array.isArray(group.connections) ? group.connections : [];
  return list.some((item) => item.host === host);
}

function hasSavedSecret(secretKey) {
  const item = secrets.find((entry) => entry && entry.key === secretKey);
  return Boolean(item && item.saved);
}

function newTargetId() {
  return `tgt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/* ───────────────────────────── 表单构建（新增 / 编辑共用） ───────────────────────────── */

function buildFormHtml(type, prefix, initial) {
  const meta = TYPE_META[type];
  const v = initial || {};
  const isEdit = Boolean(initial);
  const parts = [];

  parts.push(
    field(
      t('nameLabel'),
      `<input type="text" id="${prefix}-name" value="${escapeAttr(v.name || '')}" placeholder="${escapeAttr(t('namePlaceholder'))}" />`,
    ),
  );

  if (meta.authKind === 'connection') {
    const tokenPlaceholder = isEdit ? t('tokenKeepPlaceholder') : meta.tokenPlaceholder;
    parts.push(`
      <div class="row-two">
        ${field(t('hostLabel'), `<input type="text" id="${prefix}-host" value="${escapeAttr(v.host || '')}" placeholder="${escapeAttr(meta.hostPlaceholder)}" />`)}
        ${field(t('tokenLabel'), `<input type="password" id="${prefix}-token" placeholder="${escapeAttr(tokenPlaceholder)}" autocomplete="off" />`)}
      </div>
    `);
  } else {
    const saved = hasSavedSecret(meta.secretKey);
    parts.push(
      field(
        t(meta.tokenLabelKey),
        `<input type="password" id="${prefix}-token" placeholder="${escapeAttr(saved ? t('tokenKeepPlaceholder') : meta.tokenPlaceholder)}" autocomplete="off" />`,
      ),
    );
  }

  if (type === 'custom') {
    const method = v.method || 'POST';
    parts.push(`
      <div class="row-two">
        ${field(t('customPath'), `<input type="text" id="${prefix}-path" value="${escapeAttr(v.path || '/api/v1/notifications/send')}" placeholder="/api/v1/notifications/send" />`)}
        ${field(t('customMethod'), `<select id="${prefix}-method">
          <option value="POST"${method === 'POST' ? ' selected' : ''}>POST</option>
          <option value="PUT"${method === 'PUT' ? ' selected' : ''}>PUT</option>
          <option value="PATCH"${method === 'PATCH' ? ' selected' : ''}>PATCH</option>
        </select>`)}
      </div>
      ${field(t('customTemplate'), `<textarea id="${prefix}-bodyTemplate" rows="2">${escapeAttr(v.bodyTemplate || DEFAULT_BODY_TEMPLATE)}</textarea>`)}
    `);
  } else if (type === 'ntfy') {
    const pri = v.priority || 'default';
    parts.push(`
      <div class="row-two">
        ${field(t('ntfyTopic'), `<input type="text" id="${prefix}-topic" value="${escapeAttr(v.topic || 'cindy')}" placeholder="cindy" />`)}
        ${field(t('ntfyPriority'), `<select id="${prefix}-priority">
          <option value="min"${pri === 'min' ? ' selected' : ''}>min</option>
          <option value="low"${pri === 'low' ? ' selected' : ''}>low</option>
          <option value="default"${pri === 'default' ? ' selected' : ''}>default</option>
          <option value="high"${pri === 'high' ? ' selected' : ''}>high</option>
          <option value="urgent"${pri === 'urgent' ? ' selected' : ''}>urgent</option>
        </select>`)}
      </div>
      <label class="check"><input type="checkbox" id="${prefix}-markdown"${v.markdown ? ' checked' : ''} /><span>${t('ntfyMarkdown')}</span></label>
    `);
  } else if (type === 'wxpusher') {
    const ct = Number(v.contentType || 1);
    parts.push(`
      <div class="row-two">
        ${field(t('wxUids'), `<input type="text" id="${prefix}-uids" value="${escapeAttr(v.uids || '')}" placeholder="UID_xxx, UID_yyy" />`)}
        ${field(t('wxTopics'), `<input type="text" id="${prefix}-topicIds" value="${escapeAttr(v.topicIds || '')}" placeholder="12345" />`)}
      </div>
      ${field(t('wxContentType'), `<select id="${prefix}-contentType">
        <option value="1"${ct === 1 ? ' selected' : ''}>${t('wxTypeText')}</option>
        <option value="2"${ct === 2 ? ' selected' : ''}>${t('wxTypeHtml')}</option>
        <option value="3"${ct === 3 ? ' selected' : ''}>${t('wxTypeMd')}</option>
      </select>`)}
    `);
  } else if (type === 'telegram') {
    parts.push(
      field(
        t('tgChat'),
        `<input type="text" id="${prefix}-chatId" value="${escapeAttr(v.chatId || '')}" placeholder="123456789 / @channel" />`,
      ),
    );
  } else if (type === 'bark') {
    parts.push(
      field(
        t('barkGroup'),
        `<input type="text" id="${prefix}-group" value="${escapeAttr(v.group || 'Cindy')}" placeholder="Cindy" />`,
      ),
    );
  }

  return parts.join('');
}

async function readAndSaveForm(type, prefix, existing) {
  const meta = TYPE_META[type];
  const name = String($(`${prefix}-name`).value || '').trim();
  const token = String($(`${prefix}-token`).value || '').trim();
  const target = {
    id: existing ? existing.id : newTargetId(),
    type,
    name,
    enabled: existing ? existing.enabled : true,
  };

  if (meta.authKind === 'connection') {
    const parsed = splitHostAndPath($(`${prefix}-host`).value);
    if (!parsed.host) {
      setStatus(t('needHost'), 'err');
      return null;
    }
    if (token) {
      setStatus(t('confirmConn'), '');
      const res = await fetch(`/connections/${meta.connKey}`, {
        method: 'POST',
        body: JSON.stringify({ host: parsed.host, token }),
      });
      const data = await res.json().catch(() => ({}));
      if (!data.ok) {
        setStatus(`${t('saveFailed')}: ${data.error || res.status}`, 'err');
        return null;
      }
      await reloadConnections();
    } else if (!hasSavedHost(meta.connKey, parsed.host)) {
      setStatus(t('needToken'), 'err');
      return null;
    }
    target.host = parsed.host;

    if (type === 'custom') {
      const rawPath = String($(`${prefix}-path`).value || '').trim();
      const autoPath = parsed.path && parsed.path !== '/' ? parsed.path : '';
      target.path = autoPath || rawPath || '/api/v1/notifications/send';
      target.method = $(`${prefix}-method`).value || 'POST';
      target.bodyTemplate = String($(`${prefix}-bodyTemplate`).value || '').trim() || DEFAULT_BODY_TEMPLATE;
    } else {
      target.topic = String($(`${prefix}-topic`).value || '').trim() || 'cindy';
      target.priority = $(`${prefix}-priority`).value || 'default';
      target.markdown = Boolean($(`${prefix}-markdown`).checked);
    }
    return target;
  }

  if (token) {
    const res = await fetch(`/secrets/${meta.secretKey}`, { method: 'PUT', body: JSON.stringify({ value: token }) });
    if (!res.ok) {
      setStatus(`${t('saveFailed')} (${res.status})`, 'err');
      return null;
    }
    await reloadSecrets();
  } else if (!hasSavedSecret(meta.secretKey)) {
    setStatus(t('needToken'), 'err');
    return null;
  }

  if (type === 'wxpusher') {
    target.uids = String($(`${prefix}-uids`).value || '').trim();
    target.topicIds = String($(`${prefix}-topicIds`).value || '').trim();
    target.contentType = Number($(`${prefix}-contentType`).value || 1);
    if (!target.uids && !target.topicIds) {
      setStatus(t('needWxTarget'), 'err');
      return null;
    }
  } else if (type === 'telegram') {
    target.chatId = String($(`${prefix}-chatId`).value || '').trim();
    if (!target.chatId) {
      setStatus(t('needTgChat'), 'err');
      return null;
    }
  } else if (type === 'bark') {
    target.group = String($(`${prefix}-group`).value || '').trim() || 'Cindy';
  }
  return target;
}

/* ───────────────────────────── 三张卡片渲染 ───────────────────────────── */

function renderRules() {
  const auto = config.auto;
  $('rulesCard').innerHTML = `
    <div class="card-head">
      <div class="head-main">
        <div class="card-title">${t('rulesTitle')}</div>
      </div>
      <label class="switch">
        <input type="checkbox" id="autoEnabled"${auto.enabled !== false ? ' checked' : ''} />
        <span class="slider"></span>
      </label>
    </div>
    <div class="card-body">
      <div class="checks">
        <label class="check"><input type="checkbox" id="onTurnCompleted"${auto.onTurnCompleted !== false ? ' checked' : ''} /><span>${t('evtCompleted')}</span></label>
        <label class="check"><input type="checkbox" id="onTurnError"${auto.onTurnError !== false ? ' checked' : ''} /><span>${t('evtError')}</span></label>
        <label class="check"><input type="checkbox" id="onApproval"${auto.onApproval !== false ? ' checked' : ''} /><span>${t('evtApproval')}</span></label>
        <label class="check"><input type="checkbox" id="onUserInput"${auto.onUserInput !== false ? ' checked' : ''} /><span>${t('evtInput')}</span></label>
      </div>
      <div class="row-two">
        ${field(t('minDuration'), `<input type="number" id="minDurationSeconds" min="0" max="3600" value="${escapeAttr(auto.minDurationSeconds ?? 0)}" />`)}
        ${field(t('cooldown'), `<input type="number" id="cooldownSeconds" min="0" max="300" value="${escapeAttr(auto.cooldownSeconds ?? 3)}" />`)}
      </div>
      <div class="row-two">
        ${field(t('sendMode'), `<select id="sendMode">
          <option value="parallel"${auto.sendMode !== 'fallback' ? ' selected' : ''}>${t('modeParallel')}</option>
          <option value="fallback"${auto.sendMode === 'fallback' ? ' selected' : ''}>${t('modeFallback')}</option>
        </select>`)}
        ${field(t('snippetLimit'), `<input type="number" id="snippetLimit" min="40" max="20000" value="${escapeAttr(auto.snippetLimit ?? 5000)}" />`)}
      </div>
    </div>`;
}

function targetDisplayName(target) {
  if (target.name) return target.name;
  if (target.type === 'custom') return target.host || t('typeCustom');
  if (target.type === 'ntfy') return `${target.host || ''}${target.topic ? ` / ${target.topic}` : ''}`.trim() || t('typeNtfy');
  if (target.type === 'telegram') return target.chatId || t('typeTelegram');
  if (target.type === 'wxpusher') return target.uids || target.topicIds || t('typeWxpusher');
  if (target.type === 'bark') return target.group || t('typeBark');
  return t(TYPE_META[target.type].labelKey);
}

function targetSubText(target) {
  if (target.type === 'custom') return `${target.host}${target.path}`;
  if (target.type === 'ntfy') return `${target.host} · ${target.topic}`;
  if (target.type === 'wxpusher') return [target.uids, target.topicIds].filter(Boolean).join(' / ');
  if (target.type === 'telegram') return target.chatId || '';
  if (target.type === 'bark') return target.group || '';
  return '';
}

function renderTargets() {
  $('enabledCardTitle').textContent = t('enabledCardTitle');
  const box = $('targetList');

  if (config.targets.length === 0) {
    box.innerHTML = `<div class="empty-hint">${t('enabledCardEmpty')}</div>`;
    return;
  }

  box.innerHTML = config.targets
    .map((target) => {
      const meta = TYPE_META[target.type];
      const expanded = editingTargetId === target.id;
      const confirming = confirmDeleteId === target.id;
      const displayName = targetDisplayName(target);
      const sub = targetSubText(target);
      const showSub = sub && sub !== displayName;
      const consoleLink = meta.console
        ? `<a class="console-link" href="${meta.console.href}">${t(meta.console.labelKey)}</a>`
        : '<span></span>';

      const deleteOps = confirming
        ? `<button type="button" class="btn-link danger strong" data-del-confirm="${escapeAttr(target.id)}">${t('confirmDelBtn')}</button>
           <button type="button" class="btn-link muted" data-del-cancel="${escapeAttr(target.id)}">${t('cancelBtn')}</button>`
        : `<button type="button" class="btn-link danger" data-del="${escapeAttr(target.id)}">${t('delBtn')}</button>`;

      return `
      <div class="item-card${target.enabled ? '' : ' paused'}${expanded ? ' expanded' : ''}" data-target-id="${escapeAttr(target.id)}">
        <div class="item-head">
          <span class="handle" title="${escapeAttr(t('dragHint'))}">⣿</span>
          <div class="item-main" data-edit-toggle="${escapeAttr(target.id)}">
            <span class="type-tag">${t(meta.labelKey)}</span>
            <span class="item-name">${escapeAttr(displayName)}</span>
            ${showSub ? `<span class="item-sub">${escapeAttr(sub)}</span>` : ''}
          </div>
          <div class="item-ops">
            <button type="button" class="btn-link" data-test="${escapeAttr(target.id)}">${t('testBtn')}</button>
            <button type="button" class="btn-link" data-edit="${escapeAttr(target.id)}">${t('editBtn')}</button>
            ${deleteOps}
            <label class="switch">
              <input type="checkbox" data-toggle="${escapeAttr(target.id)}"${target.enabled ? ' checked' : ''} />
              <span class="slider"></span>
            </label>
          </div>
        </div>
        <div class="item-body">
          ${expanded ? buildFormHtml(target.type, `edit-${target.id}`, target) : ''}
          ${expanded ? `<div class="form-foot">
            ${consoleLink}
            <div class="form-foot-actions">
              <button type="button" class="btn-secondary" data-cancel-edit="${escapeAttr(target.id)}">${t('cancelBtn')}</button>
              <button type="button" class="btn-primary" data-save-edit="${escapeAttr(target.id)}">${t('saveEditBtn')}</button>
            </div>
          </div>` : ''}
        </div>
      </div>`;
    })
    .join('');

  wireTargets();
}

function renderAddList() {
  $('addCardTitle').textContent = t('addCardTitle');

  $('addList').innerHTML = CHANNEL_TYPES.map((type) => {
    const meta = TYPE_META[type];
    const consoleLink = meta.console
      ? `<a class="console-link" href="${meta.console.href}">${t(meta.console.labelKey)}</a>`
      : '<span></span>';
    return `
    <div class="item-card" data-add-type="${type}">
      <div class="item-head">
        <div class="item-main" data-add-toggle="${type}">
          <span class="item-name">${t(meta.labelKey)}</span>
        </div>
        <button type="button" class="chevron" data-add-toggle="${type}" aria-expanded="false"></button>
      </div>
      <div class="item-body">
        ${buildFormHtml(type, `add-${type}`, null)}
        <div class="form-foot">
          ${consoleLink}
          <div class="form-foot-actions">
            <button type="button" class="btn-primary" data-submit-add="${type}">${t('addTargetBtn')}</button>
          </div>
        </div>
      </div>
    </div>`;
  }).join('');

  wireAddList();
}

/* ───────────────────────────── 事件绑定 ───────────────────────────── */

function wireTargets() {
  const box = $('targetList');

  box.querySelectorAll('[data-edit], [data-edit-toggle]').forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.getAttribute('data-edit') || el.getAttribute('data-edit-toggle');
      confirmDeleteId = null;
      editingTargetId = editingTargetId === id ? null : id;
      renderTargets();
    });
  });

  box.querySelectorAll('[data-cancel-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      editingTargetId = null;
      renderTargets();
    });
  });

  box.querySelectorAll('[data-save-edit]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-save-edit');
      const idx = config.targets.findIndex((item) => item.id === id);
      if (idx < 0) return;
      const existing = config.targets[idx];
      const updated = await readAndSaveForm(existing.type, `edit-${id}`, existing);
      if (!updated) return;
      config.targets[idx] = updated;
      editingTargetId = null;
      await persist(false);
      renderTargets();
      renderAddList();
    });
  });

  box.querySelectorAll('[data-test]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-test');
      const target = config.targets.find((item) => item.id === id);
      if (!target) return;
      confirmDeleteId = null;
      await persist(true);
      setStatus(t('testing', { name: targetDisplayName(target) }), '');
      bc.postMessage({
        type: 'test-send',
        requestId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        targetId: id,
        title: t('testMsgTitle'),
        message: t('testMsgBody'),
      });
    });
  });

  // 删除二次确认
  box.querySelectorAll('[data-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      confirmDeleteId = btn.getAttribute('data-del');
      renderTargets();
    });
  });

  box.querySelectorAll('[data-del-cancel]').forEach((btn) => {
    btn.addEventListener('click', () => {
      confirmDeleteId = null;
      renderTargets();
    });
  });

  box.querySelectorAll('[data-del-confirm]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-del-confirm');
      config.targets = config.targets.filter((item) => item.id !== id);
      if (editingTargetId === id) editingTargetId = null;
      confirmDeleteId = null;
      await persist(true);
      setStatus(t('deletedOk'), 'ok');
      renderTargets();
    });
  });

  box.querySelectorAll('[data-toggle]').forEach((input) => {
    input.addEventListener('change', async () => {
      const id = input.getAttribute('data-toggle');
      const target = config.targets.find((item) => item.id === id);
      if (!target) return;
      target.enabled = input.checked;
      const card = box.querySelector(`.item-card[data-target-id="${id}"]`);
      if (card) card.classList.toggle('paused', !target.enabled);
      await persist(true);
    });
  });

  box.querySelectorAll('.item-card').forEach((card) => {
    const handle = card.querySelector('.handle');
    if (!handle) return;
    handle.addEventListener('mousedown', () => card.setAttribute('draggable', 'true'));
    handle.addEventListener('mouseup', () => card.removeAttribute('draggable'));
    card.addEventListener('dragstart', () => card.classList.add('dragging'));
    card.addEventListener('dragend', async () => {
      card.classList.remove('dragging');
      card.removeAttribute('draggable');
      const ids = Array.from(box.querySelectorAll('.item-card')).map((el) => el.getAttribute('data-target-id'));
      const byId = new Map(config.targets.map((item) => [item.id, item]));
      config.targets = ids.map((id) => byId.get(id)).filter(Boolean);
      await persist(true);
    });
  });

  box.ondragover = (event) => {
    const dragging = box.querySelector('.dragging');
    if (!dragging) return;
    event.preventDefault();
    const target = event.target.closest('.item-card');
    if (!target || target === dragging) return;
    const rect = target.getBoundingClientRect();
    const after = event.clientY > rect.top + rect.height / 2;
    box.insertBefore(dragging, after ? target.nextSibling : target);
  };
}

function wireAddList() {
  const box = $('addList');

  box.querySelectorAll('[data-add-toggle]').forEach((el) => {
    el.addEventListener('click', () => {
      const type = el.getAttribute('data-add-toggle');
      const card = box.querySelector(`.item-card[data-add-type="${type}"]`);
      if (!card) return;
      const next = !card.classList.contains('expanded');
      card.classList.toggle('expanded', next);
      const chevron = card.querySelector('.chevron');
      if (chevron) chevron.setAttribute('aria-expanded', String(next));
    });
  });

  box.querySelectorAll('[data-submit-add]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const type = btn.getAttribute('data-submit-add');
      const created = await readAndSaveForm(type, `add-${type}`, null);
      if (!created) return;
      config.targets.push(created);
      const ok = await persist(true);
      if (!ok) return;
      setStatus(t('addedOk', { name: targetDisplayName(created) }), 'ok');
      renderTargets();
      renderAddList();
    });
  });
}

/* ───────────────────────────── 数据同步 ───────────────────────────── */

function collectAuto() {
  return {
    enabled: $('autoEnabled').checked,
    onTurnCompleted: $('onTurnCompleted').checked,
    onTurnError: $('onTurnError').checked,
    onApproval: $('onApproval').checked,
    onUserInput: $('onUserInput').checked,
    minDurationSeconds: Math.max(0, Number($('minDurationSeconds').value || 0)),
    cooldownSeconds: Math.max(0, Number($('cooldownSeconds').value || 0)),
    sendMode: $('sendMode').value === 'fallback' ? 'fallback' : 'parallel',
    snippetLimit: Math.min(20000, Math.max(40, Number($('snippetLimit').value || 5000))),
  };
}

async function persist(silent) {
  config.auto = collectAuto();
  const res = await fetch('/kv', { method: 'PUT', body: JSON.stringify(config) });
  if (!res.ok) {
    if (!silent) setStatus(`${t('saveFailed')} (${res.status})`, 'err');
    return false;
  }
  bc.postMessage({ type: 'settings-changed' });
  if (!silent) setStatus(t('savedOk'), 'ok');
  return true;
}

async function reloadConnections() {
  try {
    const res = await fetch('/connections');
    connections = res.ok ? await res.json() : [];
  } catch {
    connections = [];
  }
}

async function reloadSecrets() {
  try {
    const res = await fetch('/secrets');
    secrets = res.ok ? await res.json() : [];
  } catch {
    secrets = [];
  }
}

function handleTestResult(outcome) {
  if (!outcome || !outcome.results || outcome.results.length === 0) {
    setStatus((outcome && outcome.message) || t('testFail'), 'err');
    return;
  }
  const summary = outcome.results
    .map((item) => (item.ok ? `${item.name || item.channel}: OK` : `${item.name || item.channel}: ${item.error || 'FAIL'}`))
    .join(' | ');
  setStatus(summary, outcome.sent ? 'ok' : 'err');
}

async function init() {
  const [, kvRaw] = await Promise.all([
    loadI18n(),
    fetch('/kv').then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
    reloadConnections(),
    reloadSecrets(),
  ]);

  config = {
    auto: { ...DEFAULT_AUTO, ...(kvRaw && kvRaw.auto && typeof kvRaw.auto === 'object' ? kvRaw.auto : {}) },
    targets: Array.isArray(kvRaw && kvRaw.targets) ? kvRaw.targets : [],
  };

  renderRules();
  renderTargets();
  renderAddList();

  $('saveSettings').textContent = t('saveSettingsBtn');
  $('saveSettings').onclick = () => persist(false);

  bc.onmessage = (event) => {
    const msg = event.data || {};
    if (msg.type === 'test-result') handleTestResult(msg.outcome);
  };
}

init();
