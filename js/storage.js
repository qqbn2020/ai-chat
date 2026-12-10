/* 本地数据层：所有数据保存在 localStorage，键名统一以 ai-chat.v1 开头 */
const NS = 'ai-chat.v1';
const KEYS = {
  settings: `${NS}.settings`,
  models: `${NS}.models`,
  convIndex: `${NS}.conversations`,
  conv: (id) => `${NS}.conv.${id}`,
};

export function uid() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (err) {
    console.error('localStorage 写入失败', err);
    return false;
  }
}

/* ---------- 设置 ---------- */
export function defaultSettings() {
  return {
    theme: 'dark',
    systemPrompt: '',
    sendMode: 'enter',
    activeModelId: null,
    lastConvId: null,
  };
}

export function loadSettings() {
  const raw = read(KEYS.settings, {}) || {};
  const s = { ...defaultSettings(), ...raw };
  if (s.theme !== 'light' && s.theme !== 'dark') s.theme = 'dark';
  if (s.sendMode !== 'enter' && s.sendMode !== 'ctrl') s.sendMode = 'enter';
  if (typeof s.systemPrompt !== 'string') s.systemPrompt = '';
  return s;
}

export function saveSettings(settings) {
  return write(KEYS.settings, settings);
}

/* ---------- 模型 ---------- */
export function loadModels() {
  const raw = read(KEYS.models, []);
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((m) => m && typeof m === 'object')
    .map((m) => ({
      id: m.id || uid(),
      name: String(m.name || m.model || '未命名模型'),
      provider: m.provider === 'gemini' ? 'gemini' : 'openai',
      baseUrl: typeof m.baseUrl === 'string' ? m.baseUrl : '',
      apiKey: typeof m.apiKey === 'string' ? m.apiKey : '',
      model: typeof m.model === 'string' ? m.model : '',
      temperature: Number.isFinite(Number(m.temperature))
        ? Math.min(2, Math.max(0, Number(m.temperature)))
        : 0.7,
      maxTokens: Number.isFinite(Number(m.maxTokens))
        ? Math.max(0, Math.floor(Number(m.maxTokens)))
        : 0,
    }));
}

export function saveModels(models) {
  return write(KEYS.models, models);
}

/* ---------- 对话 ---------- */
export function listConversations() {
  const raw = read(KEYS.convIndex, []);
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((c) => c && c.id)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

function saveConversations(list) {
  return write(KEYS.convIndex, list);
}

export function getConversationMeta(id) {
  return listConversations().find((c) => c.id === id) || null;
}

export function createConversation() {
  const now = Date.now();
  const conv = { id: uid(), title: '新对话', createdAt: now, updatedAt: now };
  const list = listConversations();
  list.unshift(conv);
  saveConversations(list);
  return conv;
}

export function updateConversationTitle(id, title) {
  const list = listConversations();
  const item = list.find((c) => c.id === id);
  if (!item) return;
  item.title = title;
  item.updatedAt = Date.now();
  saveConversations(list);
}

export function touchConversation(id) {
  const list = listConversations();
  const item = list.find((c) => c.id === id);
  if (!item) return;
  item.updatedAt = Date.now();
  saveConversations(list);
}

export function getMessages(id) {
  const raw = read(KEYS.conv(id), []);
  if (!Array.isArray(raw)) return [];
  return raw.filter((m) => m && (m.role === 'user' || m.role === 'assistant'));
}

export function saveMessages(id, messages) {
  const ok = write(KEYS.conv(id), messages);
  if (ok) touchConversation(id);
  return ok;
}

export function deleteConversation(id) {
  const list = listConversations().filter((c) => c.id !== id);
  saveConversations(list);
  try {
    localStorage.removeItem(KEYS.conv(id));
  } catch {
    /* 忽略 */
  }
}

export function clearAll() {
  try {
    Object.keys(localStorage)
      .filter((k) => k.startsWith(NS))
      .forEach((k) => localStorage.removeItem(k));
  } catch {
    /* 忽略 */
  }
}

/* ---------- 导入 / 导出 ---------- */
export function exportAll() {
  return {
    app: 'ai-chat',
    version: 1,
    exportedAt: new Date().toISOString(),
    settings: loadSettings(),
    models: loadModels(),
    conversations: listConversations().map((c) => ({
      ...c,
      messages: getMessages(c.id),
    })),
  };
}

export function importAll(data) {
  if (!data || typeof data !== 'object') throw new Error('备份文件格式不正确');
  const models = Array.isArray(data.models) ? data.models : [];
  const conversations = Array.isArray(data.conversations) ? data.conversations : [];

  clearAll();
  const settings = { ...defaultSettings(), ...(data.settings || {}) };
  saveSettings(settings);
  saveModels(models);

  const index = [];
  for (const c of conversations) {
    if (!c || !Array.isArray(c.messages)) continue;
    const id = c.id || uid();
    const meta = {
      id,
      title: String(c.title || '导入的对话'),
      createdAt: Number(c.createdAt) || Date.now(),
      updatedAt: Number(c.updatedAt) || Date.now(),
    };
    index.push(meta);
    write(KEYS.conv(id), c.messages);
  }
  saveConversations(index.sort((a, b) => b.updatedAt - a.updatedAt));

  return { models, conversations: index.length, settings };
}
