/* 本地数据层：对话/配置存 localStorage，图片与文件存 IndexedDB */
const NS = 'ai-chat.v1';
const KEYS = {
  settings: `${NS}.settings`,
  models: `${NS}.models`,
  convIndex: `${NS}.conversations`,
  conv: (id) => `${NS}.conv.${id}`,
};
const DB_NAME = 'ai-chat-db';
const DB_STORE = 'attachments';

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
    theme: 'light',
    systemPrompt: '',
    sendMode: 'enter',
    activeModelId: null,
    lastConvId: null,
  };
}

export function loadSettings() {
  const raw = read(KEYS.settings, {}) || {};
  const s = { ...defaultSettings(), ...raw };
  if (s.theme !== 'light' && s.theme !== 'dark') s.theme = 'light';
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

export function saveMessages(id, messages, { touch = true } = {}) {
  const ok = write(KEYS.conv(id), messages);
  if (ok && touch) touchConversation(id);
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

/* ---------- 附件（IndexedDB） ---------- */
let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in globalThis)) {
      reject(new Error('当前浏览器不支持 IndexedDB'));
      return;
    }
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(DB_STORE)) {
        db.createObjectStore(DB_STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB 打开失败'));
  });
  return dbPromise;
}

async function withStore(mode, run) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, mode);
    const store = tx.objectStore(DB_STORE);
    const requests = run(store);
    // run 可以返回单个请求，也可以返回请求数组（批量读写共用一个事务）
    const batch = Array.isArray(requests) ? requests : requests ? [requests] : [];
    const results = new Array(batch.length);
    batch.forEach((request, index) => {
      request.onsuccess = () => { results[index] = request.result; };
    });
    tx.oncomplete = () => resolve(Array.isArray(requests) ? results : results[0]);
    tx.onerror = () => reject(tx.error || new Error('IndexedDB 操作失败'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB 操作中止'));
  });
}

export function saveAttachment(attachment) {
  return withStore('readwrite', (store) => store.put(attachment));
}

/* 批量写入附件：同一事务内提交，减少导入时的往返次数 */
export function saveAttachments(items) {
  const list = (Array.isArray(items) ? items : []).filter((item) => item && item.id);
  if (!list.length) return Promise.resolve([]);
  return withStore('readwrite', (store) => list.map((item) => store.put(item)));
}

/* 只取 key，用于导入时判断哪些旧附件需要清理 */
export async function listAttachmentIds() {
  const keys = await withStore('readonly', (store) => store.getAllKeys());
  return Array.isArray(keys) ? keys : [];
}

export function getAttachment(id) {
  return withStore('readonly', (store) => store.get(id));
}

/* 批量读取附件：同一事务内取回多个 key，避免逐条串行等待 */
export async function getAttachments(ids) {
  const unique = [...new Set((Array.isArray(ids) ? ids : []).filter(Boolean))];
  if (!unique.length) return new Map();
  const results = await withStore('readonly', (store) => unique.map((id) => store.get(id)));
  const map = new Map();
  unique.forEach((id, index) => {
    if (results[index]) map.set(id, results[index]);
  });
  return map;
}

export async function deleteAttachments(ids) {
  if (!Array.isArray(ids) || !ids.length) return;
  await withStore('readwrite', (store) => {
    ids.forEach((id) => store.delete(id));
  });
}

export async function listAttachments() {
  const all = await withStore('readonly', (store) => store.getAll());
  return Array.isArray(all) ? all : [];
}

export async function clearAttachments() {
  try {
    await withStore('readwrite', (store) => store.clear());
  } catch {
    /* 忽略 */
  }
}

/* ---------- 导入 / 导出 ---------- */
function snapshotNamespace() {
  const snapshot = new Map();
  try {
    Object.keys(localStorage)
      .filter((key) => key.startsWith(NS))
      .forEach((key) => snapshot.set(key, localStorage.getItem(key)));
  } catch {
    /* 忽略 */
  }
  return snapshot;
}

function restoreNamespace(snapshot) {
  try {
    Object.keys(localStorage)
      .filter((key) => key.startsWith(NS) && !snapshot.has(key))
      .forEach((key) => localStorage.removeItem(key));
    snapshot.forEach((value, key) => {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    });
  } catch {
    /* 忽略 */
  }
}

export async function exportAll() {
  let attachments = [];
  try {
    attachments = await listAttachments();
  } catch {
    attachments = [];
  }
  return {
    app: 'ai-chat',
    version: 2,
    exportedAt: new Date().toISOString(),
    settings: loadSettings(),
    models: loadModels(),
    conversations: listConversations().map((c) => ({
      ...c,
      messages: getMessages(c.id),
    })),
    attachments,
  };
}

export async function importAll(data) {
  if (!data || typeof data !== 'object') throw new Error('备份文件格式不正确');
  const models = Array.isArray(data.models) ? data.models : [];
  const conversations = Array.isArray(data.conversations) ? data.conversations : [];
  const attachments = Array.isArray(data.attachments) ? data.attachments : [];

  // 先把要写入的内容整理好，格式问题在改动现有数据之前就暴露出来
  const index = [];
  const payload = [];
  for (const c of conversations) {
    if (!c || !Array.isArray(c.messages)) continue;
    const id = c.id || uid();
    index.push({
      id,
      title: String(c.title || '导入的对话'),
      createdAt: Number(c.createdAt) || Date.now(),
      updatedAt: Number(c.updatedAt) || Date.now(),
    });
    payload.push({ id, messages: c.messages });
  }
  if (!index.length && !models.length) throw new Error('备份里没有可导入的对话或模型');

  const settings = { ...defaultSettings(), ...(data.settings || {}) };
  // 写入前先快照现有数据，任一写入失败都回滚，避免"清空成功、写入失败"导致数据全丢
  const snapshot = snapshotNamespace();
  try {
    clearAll();
    if (!saveSettings(settings)) throw new Error('写入设置失败');
    if (!saveModels(models)) throw new Error('写入模型失败');
    for (const item of payload) {
      if (!write(KEYS.conv(item.id), item.messages)) throw new Error('写入对话失败');
    }
    if (!saveConversations(index.sort((a, b) => b.updatedAt - a.updatedAt))) {
      throw new Error('写入对话索引失败');
    }
  } catch {
    restoreNamespace(snapshot);
    throw new Error('导入失败：浏览器存储空间不足，原有数据已恢复');
  }

  // 附件覆盖同 id 后，再清理备份中不存在的旧附件；失败也不影响已写入的对话文本
  let attachmentsOk = true;
  try {
    const existingIds = await listAttachmentIds();
    const keep = new Set(attachments.filter((att) => att && att.id).map((att) => att.id));
    await saveAttachments(attachments);
    const removeIds = existingIds.filter((id) => !keep.has(id));
    if (removeIds.length) await deleteAttachments(removeIds);
  } catch {
    attachmentsOk = false;
  }

  return { models, conversations: index.length, settings, attachmentsOk };
}
