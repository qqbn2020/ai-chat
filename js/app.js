import * as store from './storage.js';
import { renderMarkdown } from './markdown.js';
import { streamChat } from './providers.js';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

const MAX_FILE_SIZE = 10 * 1024 * 1024;
const MAX_TEXT_SIZE = 200 * 1024;
const MAX_TOTAL_SIZE = 20 * 1024 * 1024;

/* 发送给模型的历史字符预算，超出时从最旧的消息开始丢弃 */
const MAX_HISTORY_CHARS = 60000;
/* 单张图片在预算中的折算字符数（图片体积不按字节计入） */
const IMAGE_HISTORY_COST = 4000;
/* 流式输出渲染的最小间隔（毫秒） */
const RENDER_INTERVAL = 120;
/* 流式过程中落盘的最小间隔（毫秒） */
const STREAM_PERSIST_INTERVAL = 1200;
/* 上游限流 / 临时故障的自动重试间隔（毫秒），次数即数组长度 */
const RETRY_DELAYS = [3000, 8000];
const RETRY_STATUSES = new Set([429, 502, 503, 504]);

const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'csv', 'json', 'js', 'mjs', 'ts', 'jsx', 'tsx',
  'html', 'htm', 'css', 'py', 'java', 'c', 'cpp', 'h', 'hpp', 'go', 'rs',
  'sql', 'yaml', 'yml', 'xml', 'log', 'sh', 'bash', 'ini', 'conf', 'env',
]);
const TEXT_MIMES = new Set([
  'text/plain', 'text/markdown', 'text/csv', 'text/html', 'text/css',
  'application/json', 'application/xml', 'application/javascript',
]);

const ICON_PATHS = {
  send: '<path d="M12 19V5"/><path d="M5 12l7-7 7 7"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor" stroke="none"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  regen: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>',
  trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/>',
  spark: '<path d="M12 2l2.4 7.6L22 12l-7.6 2.4L12 22l-2.4-7.6L2 12l7.6-2.4z" fill="currentColor" stroke="none"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z"/>',
};

function icon(name, size = 16) {
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] || ''}</svg>`;
}

const PRESETS = [
  {
    id: 'gemini-flash',
    label: 'Google Gemini · Flash',
    name: 'Gemini 2.5 Flash',
    provider: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-2.5-flash',
  },
  {
    id: 'gemini-pro',
    label: 'Google Gemini · Pro',
    name: 'Gemini 2.5 Pro',
    provider: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-2.5-pro',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    name: 'GPT-4o mini',
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    name: 'DeepSeek Chat',
    provider: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    name: 'OpenRouter 模型',
    provider: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'openai/gpt-4o-mini',
  },
  {
    id: 'ollama',
    label: 'Ollama（本地）',
    name: 'Ollama Llama 3.1',
    provider: 'openai',
    baseUrl: 'http://localhost:11434/v1',
    model: 'llama3.1',
  },
  {
    id: 'modelscope',
    label: '魔搭 ModelScope（自填模型 ID）',
    name: '魔搭 ModelScope',
    provider: 'openai',
    baseUrl: 'https://api-inference.modelscope.cn/v1',
    model: '',
  },
];

const state = {
  settings: store.loadSettings(),
  models: store.loadModels(),
  currentConvId: null,
  messages: [],
  streaming: false,
  preparing: false,
  controller: null,
  editingModelId: null,
  pending: [],
  attachmentCache: new Map(),
};

const chatScroll = $('#chatScroll');
let stickToBottom = true;
let toastTimer = null;

/* 准备阶段（保存附件、构建历史）也算忙，否则这段时间内的切换会打乱消息归属 */
function isBusy() {
  return state.streaming || state.preparing;
}

/* ============ 初始化 ============ */

function init() {
  applyTheme();
  initPresetOptions();
  bindEvents();
  renderModelSelect();
  renderConvList();

  const lastId = state.settings.lastConvId;
  const lastMeta = lastId ? store.getConversationMeta(lastId) : null;
  if (lastMeta) {
    state.currentConvId = lastId;
    state.messages = store.getMessages(lastId);
    $('#chatTitle').textContent = lastMeta.title || '对话';
  }

  renderMessages();
  updateSendState();
  autoGrow();
}

function bindEvents() {
  $('#sendBtn').addEventListener('click', () => {
    if (state.streaming) {
      stopStreaming();
      return;
    }
    sendMessage();
  });

  $('#input').addEventListener('input', () => {
    autoGrow();
    updateSendState();
  });
  $('#input').addEventListener('keydown', handleInputKeydown);
  document.addEventListener('paste', handlePasteFiles);

  $('#newChatBtn').addEventListener('click', newChat);
  $('#welcomeNewBtn')?.addEventListener('click', newChat);
  $('#settingsBtn').addEventListener('click', () => openSettings());
  $('#welcomeSettingsBtn').addEventListener('click', () => openSettings('models'));
  $('#themeBtn').addEventListener('click', toggleTheme);

  $('#menuBtn').addEventListener('click', openSidebar);
  $('#closeSidebarBtn').addEventListener('click', closeSidebar);
  $('#sidebarMask').addEventListener('click', closeSidebar);

  $('#modelSelect').addEventListener('change', (event) => {
    setActiveModel(event.target.value);
    updateWelcome();
  });

  $('#convList').addEventListener('click', handleConversationClick);
  $('#convList').addEventListener('dblclick', handleConversationRename);

  // 附件
  $('#attachBtn').addEventListener('click', () => $('#fileInput').click());
  $('#fileInput').addEventListener('change', (event) => {
    handleFiles(event.target.files);
    event.target.value = '';
  });

  const composer = $('#composerBox');
  composer.addEventListener('dragover', (event) => {
    if (Array.from(event.dataTransfer?.types || []).includes('Files')) {
      event.preventDefault();
      composer.classList.add('dragging');
    }
  });
  composer.addEventListener('dragleave', (event) => {
    if (!composer.contains(event.relatedTarget)) composer.classList.remove('dragging');
  });
  composer.addEventListener('drop', (event) => {
    event.preventDefault();
    composer.classList.remove('dragging');
    if (event.dataTransfer?.files?.length) handleFiles(event.dataTransfer.files);
  });

  // 欢迎页建议
  $('#suggestions').addEventListener('click', (event) => {
    const btn = event.target.closest('.suggestion');
    if (!btn) return;
    $('#input').value = btn.dataset.prompt || '';
    autoGrow();
    updateSendState();
    $('#input').focus();
  });

  // 设置弹窗
  $$('[data-close]').forEach((el) => el.addEventListener('click', closeSettings));
  $$('.tab').forEach((tab) => {
    tab.addEventListener('click', () => switchTab(tab.dataset.tab));
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!$('#lightbox').hidden) {
      closeLightbox();
      return;
    }
    if (!$('#settingsModal').hidden) closeSettings();
  });

  $('#addModelBtn').addEventListener('click', () => openModelForm());
  $('#modelList').addEventListener('click', handleModelListClick);
  $('#modelForm').addEventListener('submit', saveModelForm);
  $('#mfCancelBtn').addEventListener('click', closeModelForm);
  $('#mfPreset').addEventListener('change', (event) => applyPreset(event.target.value));
  $('#mfProvider').addEventListener('change', updateBaseHint);
  $('#mfBaseUrl').addEventListener('input', updateBaseHint);
  $('#mfTemp').addEventListener('input', (event) => {
    $('#mfTempVal').textContent = Number(event.target.value).toFixed(1);
  });
  $('#mfKeyToggle').addEventListener('click', () => {
    const input = $('#mfKey');
    input.type = input.type === 'password' ? 'text' : 'password';
  });

  $('#systemPrompt').addEventListener('input', (event) => {
    state.settings.systemPrompt = event.target.value;
    store.saveSettings(state.settings);
  });
  $('#sendMode').addEventListener('change', (event) => {
    state.settings.sendMode = event.target.value;
    store.saveSettings(state.settings);
  });
  $('#themeSelect').addEventListener('change', (event) => {
    state.settings.theme = event.target.value === 'dark' ? 'dark' : 'light';
    store.saveSettings(state.settings);
    applyTheme();
  });

  $('#exportBtn').addEventListener('click', exportData);
  $('#importFile').addEventListener('change', (event) => importFile(event.target.files?.[0]));
  $('#clearBtn').addEventListener('click', clearData);

  $('#messages').addEventListener('click', handleMessageClick);

  $$('[data-lightbox-close]').forEach((el) => el.addEventListener('click', closeLightbox));

  chatScroll.addEventListener('scroll', () => {
    stickToBottom = isNearBottom();
  });

  // 页面被关闭 / 切到后台时立刻落盘，避免流式内容丢失
  window.addEventListener('pagehide', () => flushPendingState(true));
  window.addEventListener('beforeunload', () => flushPendingState(true));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushPendingState(false);
  });
}

/* 页面即将离开时调用的最后一次落盘；abort 为真表示需要中断进行中的请求 */
function flushPendingState(abort) {
  if (abort && state.streaming) {
    state.controller?.abort();
    const last = state.messages[state.messages.length - 1];
    if (last?.role === 'assistant' && !last.error) last.stopped = true;
  }
  if (state.currentConvId) store.saveMessages(state.currentConvId, state.messages, { touch: false });
}

/* ============ 主题 / 侧栏 ============ */

function applyTheme() {
  const theme = state.settings.theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
  $('#themeIcon').innerHTML = icon(theme === 'dark' ? 'sun' : 'moon', 16);
  $('#themeSelect').value = theme;
}

function toggleTheme() {
  state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
  store.saveSettings(state.settings);
  applyTheme();
}

function openSidebar() { document.body.classList.add('sidebar-open'); }
function closeSidebar() { document.body.classList.remove('sidebar-open'); }

/* ============ 模型 ============ */

function getActiveModel() {
  return state.models.find((model) => model.id === state.settings.activeModelId) || null;
}

function setActiveModel(id) {
  if (!state.models.some((model) => model.id === id)) return;
  state.settings.activeModelId = id;
  store.saveSettings(state.settings);
  renderModelSelect();
}

function renderModelSelect() {
  const select = $('#modelSelect');
  select.innerHTML = '';

  if (!state.models.length) {
    select.appendChild(new Option('未配置模型', ''));
    select.disabled = true;
    updateComposerHint();
    return;
  }

  select.disabled = false;
  for (const model of state.models) {
    select.appendChild(new Option(model.name, model.id));
  }

  let active = getActiveModel();
  if (!active) {
    active = state.models[0];
    state.settings.activeModelId = active.id;
    store.saveSettings(state.settings);
  }
  select.value = active.id;
  updateComposerHint();
}

function renderModelList() {
  const listEl = $('#modelList');
  listEl.innerHTML = '';
  $('#modelEmpty').hidden = state.models.length > 0;

  for (const model of state.models) {
    const item = document.createElement('div');
    item.className = 'model-item' + (model.id === state.settings.activeModelId ? ' active' : '');
    item.dataset.id = model.id;

    const info = document.createElement('div');
    info.className = 'model-info';

    const name = document.createElement('div');
    name.className = 'model-name';
    name.textContent = model.name;
    if (model.id === state.settings.activeModelId) {
      const badge = document.createElement('span');
      badge.className = 'model-current';
      badge.textContent = '当前';
      name.appendChild(badge);
    }

    const sub = document.createElement('div');
    sub.className = 'model-sub';
    const providerText = model.provider === 'gemini' ? 'Gemini' : 'OpenAI 兼容';
    const keyText = model.apiKey ? '已设置密钥' : '未设置密钥';
    sub.textContent = `${providerText} · ${model.model} · ${keyText}`;

    info.append(name, sub);

    const actions = document.createElement('div');
    actions.className = 'model-actions';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'mini-btn';
    editBtn.dataset.action = 'edit';
    editBtn.textContent = '编辑';

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'mini-btn del';
    deleteBtn.dataset.action = 'delete';
    deleteBtn.textContent = '删除';

    actions.append(editBtn, deleteBtn);
    item.append(info, actions);
    listEl.appendChild(item);
  }
}

function handleModelListClick(event) {
  const item = event.target.closest('.model-item');
  if (!item) return;
  const model = state.models.find((entry) => entry.id === item.dataset.id);
  if (!model) return;

  const action = event.target.closest('[data-action]')?.dataset.action;
  if (action === 'edit') {
    openModelForm(model.id);
    return;
  }
  if (action === 'delete') {
    deleteModel(model.id);
    return;
  }

  setActiveModel(model.id);
  renderModelList();
  updateWelcome();
}

function deleteModel(id) {
  const model = state.models.find((entry) => entry.id === id);
  if (!model) return;
  if (!confirm(`删除模型「${model.name}」？`)) return;

  state.models = state.models.filter((entry) => entry.id !== id);
  store.saveModels(state.models);

  if (state.settings.activeModelId === id) {
    state.settings.activeModelId = state.models[0]?.id || null;
    store.saveSettings(state.settings);
  }

  if (state.editingModelId === id) closeModelForm();
  renderModelList();
  renderModelSelect();
  updateWelcome();
  toast('已删除模型');
}

function initPresetOptions() {
  const select = $('#mfPreset');
  select.appendChild(new Option('自定义', ''));
  for (const preset of PRESETS) {
    select.appendChild(new Option(preset.label, preset.id));
  }
}

function applyPreset(presetId) {
  const preset = PRESETS.find((entry) => entry.id === presetId);
  if (!preset) {
    $('#mfProvider').value = 'openai';
    $('#mfBaseUrl').value = '';
    $('#mfModel').value = '';
    $('#mfName').value = '';
    updateBaseHint();
    return;
  }
  $('#mfProvider').value = preset.provider;
  $('#mfBaseUrl').value = preset.baseUrl;
  $('#mfModel').value = preset.model;
  $('#mfName').value = preset.name;
  updateBaseHint();
}

function updateBaseHint() {
  const isGemini = $('#mfProvider').value === 'gemini';
  const baseUrl = $('#mfBaseUrl').value.trim().toLowerCase();
  const isModelScope = !isGemini && baseUrl.includes('modelscope.cn');

  $('#mfBaseUrl').placeholder = isGemini
    ? 'https://generativelanguage.googleapis.com/v1beta'
    : 'https://api.openai.com/v1';

  if (isGemini) {
    $('#mfModel').placeholder = 'gemini-2.5-flash';
    $('#mfBaseHint').textContent = '留空使用默认地址；Gemini 官方接口支持浏览器直连。';
    return;
  }

  if (isModelScope) {
    $('#mfModel').placeholder = 'Qwen/Qwen3.8-Flash-Next';
    $('#mfBaseHint').textContent =
      '魔搭推理服务：模型 ID 需填魔搭可用的模型（如 Qwen/Qwen3.8-Flash-Next）；提示 has no provider supported 表示该模型当前无可用上游。';
    return;
  }

  $('#mfModel').placeholder = 'gpt-4o-mini';
  $('#mfBaseHint').textContent = '留空使用默认地址；Ollama 本地使用需设置 OLLAMA_ORIGINS=*。';
}

function openModelForm(id = null) {
  const form = $('#modelForm');
  const model = id ? state.models.find((entry) => entry.id === id) : null;

  state.editingModelId = model ? model.id : null;
  form.reset();
  $('#mfKey').type = 'password';
  form.hidden = false;

  if (model) {
    $('#mfPreset').value = '';
    $('#mfName').value = model.name;
    $('#mfProvider').value = model.provider;
    $('#mfBaseUrl').value = model.baseUrl;
    $('#mfModel').value = model.model;
    $('#mfKey').value = model.apiKey;
    $('#mfTemp').value = String(model.temperature);
    $('#mfMaxTokens').value = model.maxTokens ? String(model.maxTokens) : '';
    $('#mfSubmitBtn').textContent = '保存修改';
  } else {
    applyPreset(PRESETS[0].id);
    $('#mfTemp').value = '0.7';
    $('#mfMaxTokens').value = '';
    $('#mfSubmitBtn').textContent = '保存模型';
  }

  $('#mfTempVal').textContent = Number($('#mfTemp').value).toFixed(1);
  updateBaseHint();
  form.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  $('#mfName').focus();
}

function closeModelForm() {
  state.editingModelId = null;
  $('#modelForm').hidden = true;
  $('#modelForm').reset();
  $('#mfKey').type = 'password';
  $('#mfSubmitBtn').textContent = '保存模型';
  $('#mfTempVal').textContent = '0.7';
}

function saveModelForm(event) {
  event.preventDefault();

  const modelId = $('#mfModel').value.trim();
  if (!modelId) {
    toast('请填写模型 ID');
    $('#mfModel').focus();
    return;
  }

  const isEditing = Boolean(state.editingModelId);
  const data = {
    name: $('#mfName').value.trim() || modelId,
    provider: $('#mfProvider').value === 'gemini' ? 'gemini' : 'openai',
    baseUrl: $('#mfBaseUrl').value.trim(),
    apiKey: $('#mfKey').value.trim(),
    model: modelId,
    temperature: Math.min(2, Math.max(0, Number($('#mfTemp').value) || 0)),
    maxTokens: Math.max(0, Math.floor(Number($('#mfMaxTokens').value) || 0)),
  };

  if (isEditing) {
    const index = state.models.findIndex((entry) => entry.id === state.editingModelId);
    if (index >= 0) state.models[index] = { ...state.models[index], ...data };
  } else {
    const model = { id: store.uid(), ...data };
    state.models.push(model);
    if (!state.settings.activeModelId) state.settings.activeModelId = model.id;
  }

  if (!state.settings.activeModelId) state.settings.activeModelId = state.models[0].id;

  store.saveModels(state.models);
  store.saveSettings(state.settings);
  closeModelForm();
  renderModelList();
  renderModelSelect();
  updateWelcome();
  toast(isEditing ? '模型已更新' : '模型已添加');
}

/* ============ 设置弹窗 ============ */

function openSettings(tab = 'models') {
  $('#settingsModal').hidden = false;
  switchTab(tab);
  renderModelList();
  fillGeneralSettings();

  if (tab === 'models' && !state.models.length) openModelForm();
  else if (tab !== 'models') closeModelForm();
}

function closeSettings() {
  $('#settingsModal').hidden = true;
  closeModelForm();
}

function switchTab(name) {
  $$('.tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.tab === name));
  $$('.tab-pane').forEach((pane) => pane.classList.toggle('active', pane.dataset.pane === name));
}

function fillGeneralSettings() {
  $('#systemPrompt').value = state.settings.systemPrompt;
  $('#sendMode').value = state.settings.sendMode;
  $('#themeSelect').value = state.settings.theme;
}

/* ============ 对话列表 ============ */

function convGroupLabel(timestamp) {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86400000;
  const ts = Number(timestamp) || Date.now();
  if (ts >= startOfToday) return '今天';
  if (ts >= startOfYesterday) return '昨天';
  if (ts >= startOfToday - 6 * 86400000) return '7 天内';
  return '更早';
}

function renderConvList() {
  const listEl = $('#convList');
  listEl.innerHTML = '';
  const conversations = store.listConversations();

  if (!conversations.length) {
    const empty = document.createElement('div');
    empty.className = 'conv-empty';
    empty.textContent = '还没有对话记录';
    listEl.appendChild(empty);
    return;
  }

  let currentLabel = '';
  for (const conv of conversations) {
    const label = convGroupLabel(conv.updatedAt || conv.createdAt);
    if (label !== currentLabel) {
      currentLabel = label;
      const labelEl = document.createElement('div');
      labelEl.className = 'conv-group-label';
      labelEl.textContent = label;
      listEl.appendChild(labelEl);
    }

    const item = document.createElement('div');
    item.className = 'conv-item' + (conv.id === state.currentConvId ? ' active' : '');
    item.dataset.id = conv.id;
    item.title = conv.title;

    const title = document.createElement('div');
    title.className = 'conv-title';
    title.textContent = conv.title || '未命名对话';

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'conv-del';
    del.title = '删除对话';
    del.setAttribute('aria-label', '删除对话');
    del.innerHTML = icon('trash', 13);

    item.append(title, del);
    listEl.appendChild(item);
  }
}

function handleConversationClick(event) {
  const item = event.target.closest('.conv-item');
  if (!item) return;
  if (event.target.closest('.conv-del')) {
    deleteConversation(item.dataset.id);
    return;
  }
  openConversation(item.dataset.id);
}

function handleConversationRename(event) {
  const item = event.target.closest('.conv-item');
  if (!item) return;
  const meta = store.getConversationMeta(item.dataset.id);
  if (!meta) return;
  const value = prompt('重命名对话', meta.title);
  if (value === null) return;
  const title = value.trim().slice(0, 60);
  if (!title) return;
  store.updateConversationTitle(item.dataset.id, title);
  if (state.currentConvId === item.dataset.id) $('#chatTitle').textContent = title;
  renderConvList();
}

function openConversation(id) {
  if (isBusy()) {
    toast('正在生成回复，请先停止');
    return;
  }
  const meta = store.getConversationMeta(id);
  if (!meta) return;

  state.currentConvId = id;
  state.messages = store.getMessages(id);
  state.settings.lastConvId = id;
  store.saveSettings(state.settings);

  $('#chatTitle').textContent = meta.title || '对话';
  renderMessages();
  renderConvList();
  closeSidebar();
}

function deleteConversation(id) {
  if (isBusy()) {
    toast('正在生成回复，请先停止');
    return;
  }
  if (!confirm('确定删除这个对话？删除后无法恢复。')) return;

  const messages = store.getMessages(id);
  const attachmentIds = [];
  for (const message of messages) {
    for (const attachment of message.attachments || []) attachmentIds.push(attachment.id);
  }
  if (attachmentIds.length) {
    store.deleteAttachments(attachmentIds).catch(() => {});
    attachmentIds.forEach((attId) => state.attachmentCache.delete(attId));
  }

  store.deleteConversation(id);
  if (state.currentConvId === id) {
    state.currentConvId = null;
    state.messages = [];
    state.settings.lastConvId = null;
    store.saveSettings(state.settings);
    $('#chatTitle').textContent = '新对话';
    renderMessages();
  }
  renderConvList();
  toast('已删除对话');
}

function newChat() {
  if (isBusy()) {
    toast('正在生成回复，请先停止');
    return;
  }
  state.currentConvId = null;
  state.messages = [];
  state.settings.lastConvId = null;
  store.saveSettings(state.settings);
  $('#chatTitle').textContent = '新对话';
  renderMessages();
  renderConvList();
  closeSidebar();
  $('#input').focus();
}

/* ============ 消息渲染 ============ */

function renderMessages() {
  const wrap = $('#messages');
  wrap.innerHTML = '';
  for (const message of state.messages) {
    wrap.appendChild(createMessageEl(message));
  }
  refreshRegenButtons();
  updateWelcome();
  scrollToBottom(true);
}

function createMessageEl(message) {
  const el = document.createElement('div');
  el.className = `msg ${message.role}`;
  el.dataset.id = message.id;

  const main = document.createElement('div');
  main.className = 'msg-main';

  if (message.role === 'user') {
    if ((message.attachments || []).length) {
      const attachments = document.createElement('div');
      attachments.className = 'msg-attachments';
      main.appendChild(attachments);
      renderMessageAttachments(attachments, message.attachments);
    }
    if (message.content) {
      const content = document.createElement('div');
      content.className = 'msg-content';
      content.textContent = message.content;
      main.appendChild(content);
    }
    main.appendChild(createMessageFoot(message));
    el.appendChild(main);
    return el;
  }

  const avatar = document.createElement('div');
  avatar.className = 'avatar';
  avatar.innerHTML = icon('spark', 15);
  el.appendChild(avatar);

  if (message.reasoning) {
    main.appendChild(createReasoningEl(message.reasoning));
  }

  const content = document.createElement('div');
  content.className = 'msg-content md';
  content.innerHTML = renderMarkdown(message.content || '');
  main.appendChild(content);

  const error = document.createElement('div');
  error.className = 'msg-error';
  error.hidden = !message.error;
  error.textContent = message.error || '';

  const note = document.createElement('div');
  note.className = 'msg-note';
  note.hidden = !message.stopped;
  note.textContent = message.stopped ? '已停止生成' : '';

  main.append(error, createMessageFoot(message, note));
  el.appendChild(main);
  return el;
}

/* 消息底部操作栏：状态徽标 + 复制 / 重新生成 */
function createMessageFoot(message, noteEl = null) {
  const foot = document.createElement('div');
  foot.className = 'msg-foot';
  if (noteEl) foot.appendChild(noteEl);
  foot.appendChild(createMessageActions(message));
  return foot;
}

function createReasoningEl(text) {
  const details = document.createElement('details');
  details.className = 'reasoning';

  const summary = document.createElement('summary');
  summary.textContent = '思考过程';

  const body = document.createElement('div');
  body.className = 'reasoning-text';
  body.textContent = text;

  details.append(summary, body);
  return details;
}

function createMessageActions(message) {
  const actions = document.createElement('div');
  actions.className = 'msg-actions';

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'action-btn';
  copyBtn.dataset.action = 'copy';
  copyBtn.title = '复制';
  copyBtn.setAttribute('aria-label', '复制');
  copyBtn.innerHTML = icon('copy', 15);
  actions.appendChild(copyBtn);

  if (message.role === 'assistant') {
    const regenBtn = document.createElement('button');
    regenBtn.type = 'button';
    regenBtn.className = 'action-btn regen-btn';
    regenBtn.dataset.action = 'regen';
    regenBtn.title = '重新生成';
    regenBtn.setAttribute('aria-label', '重新生成');
    regenBtn.innerHTML = icon('regen', 15);
    const isLast = state.messages[state.messages.length - 1]?.id === message.id;
    regenBtn.hidden = !isLast;
    actions.appendChild(regenBtn);
  }

  return actions;
}

function getMessageEl(id) {
  return $$('#messages .msg').find((el) => el.dataset.id === id) || null;
}

function refreshRegenButtons() {
  const lastId = state.messages[state.messages.length - 1]?.id;
  $$('#messages .regen-btn').forEach((btn) => {
    const msgEl = btn.closest('.msg');
    btn.hidden = !msgEl || msgEl.dataset.id !== lastId;
  });
}

async function renderMessageAttachments(container, attachments) {
  for (const meta of attachments) {
    if (meta.kind === 'image') {
      const box = document.createElement('div');
      box.className = 'att-image';
      const img = document.createElement('img');
      img.alt = meta.name || '图片';
      img.loading = 'lazy';
      box.appendChild(img);
      container.appendChild(box);

      const full = await getAttachmentData(meta);
      if (full?.dataUrl) {
        img.src = full.dataUrl;
        img.addEventListener('click', () => openLightbox(full.dataUrl, meta.name));
      } else {
        box.classList.add('missing');
        box.textContent = '图片不可用';
      }
    } else {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'att-file';

      const badge = document.createElement('span');
      badge.className = 'att-ext';
      badge.textContent = extOf(meta.name);

      const info = document.createElement('span');
      info.className = 'att-meta';
      const name = document.createElement('span');
      name.className = 'att-name';
      name.textContent = meta.name || '文件';
      const size = document.createElement('span');
      size.className = 'att-size';
      size.textContent = formatSize(meta.size);
      info.append(name, size);

      card.append(badge, info);
      card.title = '下载附件';
      card.addEventListener('click', () => downloadAttachment(meta));
      container.appendChild(card);
    }
  }
}

function updateWelcome() {
  const empty = state.messages.length === 0;
  $('#welcome').hidden = !empty;
  if (!empty) return;
  $('#welcomeSettingsBtn').hidden = state.models.length > 0;
}

function handleMessageClick(event) {
  const codeBtn = event.target.closest('.copy-code');
  if (codeBtn) {
    copyText(decodeURIComponent(codeBtn.dataset.code || ''));
    return;
  }

  const actionBtn = event.target.closest('.msg-actions button');
  if (!actionBtn) return;

  const msgEl = actionBtn.closest('.msg');
  const message = state.messages.find((entry) => entry.id === msgEl?.dataset.id);
  if (!message) return;

  if (actionBtn.dataset.action === 'copy') {
    copyText(message.content);
  } else if (actionBtn.dataset.action === 'regen') {
    regenerate();
  }
}

async function copyText(text) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    toast('已复制');
  } catch {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    textarea.remove();
    toast(ok ? '已复制' : '复制失败');
  }
}

/* ============ 附件处理 ============ */

function extOf(name) {
  const parts = String(name || '').split('.');
  if (parts.length < 2) return 'FILE';
  const ext = parts.pop().toLowerCase();
  return /^[a-z0-9]{1,5}$/.test(ext) ? ext.toUpperCase() : 'FILE';
}

function formatSize(bytes) {
  const size = Number(bytes) || 0;
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function dataUrlSize(dataUrl) {
  const comma = String(dataUrl || '').indexOf(',');
  if (comma < 0) return 0;
  return Math.round((dataUrl.length - comma - 1) * 0.75);
}

function readAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

async function prepareImage(file) {
  const fallback = async () => ({ dataUrl: await readAsDataURL(file), mime: file.type || 'image/jpeg' });
  if (typeof createImageBitmap !== 'function') return fallback();
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return fallback();

  const maxSide = 1600;
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const needsShrink = scale < 1 || file.size > 2 * 1024 * 1024;
  if (!needsShrink) {
    bitmap.close?.();
    return fallback();
  }

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();

  const mime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
  return { dataUrl: canvas.toDataURL(mime, 0.85), mime };
}

async function fileToAttachment(file) {
  if (file.size > MAX_FILE_SIZE) {
    throw new Error(`「${file.name}」超过 10MB，无法上传`);
  }

  const ext = String(file.name || '').split('.').pop().toLowerCase();
  const mime = String(file.type || '').toLowerCase();

  if (mime.startsWith('image/')) {
    const prepared = await prepareImage(file);
    return {
      id: store.uid(),
      name: file.name || '图片',
      mime: prepared.mime,
      size: dataUrlSize(prepared.dataUrl),
      kind: 'image',
      dataUrl: prepared.dataUrl,
      text: '',
      createdAt: Date.now(),
    };
  }

  if (mime === 'application/pdf' || ext === 'pdf') {
    const dataUrl = await readAsDataURL(file);
    return {
      id: store.uid(),
      name: file.name,
      mime: 'application/pdf',
      size: file.size,
      kind: 'file',
      dataUrl,
      text: '',
      createdAt: Date.now(),
    };
  }

  if (TEXT_MIMES.has(mime) || TEXT_EXTENSIONS.has(ext) || mime.startsWith('text/')) {
    if (file.size > MAX_TEXT_SIZE) {
      throw new Error(`文本文件「${file.name}」超过 200KB，无法上传`);
    }
    const text = await file.text();
    return {
      id: store.uid(),
      name: file.name,
      mime: 'text/plain',
      size: file.size,
      kind: 'file',
      dataUrl: '',
      text,
      createdAt: Date.now(),
    };
  }

  throw new Error(`不支持的文件类型：「${file.name}」（支持图片、PDF、文本文件）`);
}

async function handleFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;

  let total = state.pending.reduce((sum, att) => sum + (att.size || 0), 0);

  for (const file of files) {
    try {
      const attachment = await fileToAttachment(file);
      if (total + attachment.size > MAX_TOTAL_SIZE) {
        toast('单条消息的附件总大小不能超过 20MB');
        break;
      }
      total += attachment.size;
      state.pending.push(attachment);
    } catch (err) {
      toast(err.message || '文件读取失败');
    }
  }

  renderPendingFiles();
  updateSendState();
}

function renderPendingFiles() {
  const wrap = $('#pendingFiles');
  wrap.innerHTML = '';
  wrap.hidden = state.pending.length === 0;

  for (const att of state.pending) {
    const item = document.createElement('div');
    item.className = `pending-item ${att.kind === 'image' ? 'image' : 'file'}`;

    if (att.kind === 'image') {
      const img = document.createElement('img');
      img.src = att.dataUrl;
      img.alt = att.name;
      item.appendChild(img);
    } else {
      const badge = document.createElement('span');
      badge.className = 'att-ext';
      badge.textContent = extOf(att.name);

      const info = document.createElement('span');
      info.className = 'pending-info';
      const name = document.createElement('span');
      name.className = 'pending-name';
      name.textContent = att.name;
      const size = document.createElement('span');
      size.className = 'pending-size';
      size.textContent = formatSize(att.size);
      info.append(name, size);

      item.append(badge, info);
    }

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'pending-remove';
    remove.title = '移除附件';
    remove.setAttribute('aria-label', '移除附件');
    remove.textContent = '✕';
    remove.addEventListener('click', () => {
      state.pending = state.pending.filter((entry) => entry.id !== att.id);
      renderPendingFiles();
      updateSendState();
    });

    item.appendChild(remove);
    wrap.appendChild(item);
  }
}

/* 剪贴板中的文件：优先 files（从资源管理器复制文件时可用），其次 items（截图等） */
function clipboardFiles(clipboardData) {
  if (!clipboardData) return [];
  const files = Array.from(clipboardData.files || []);
  if (files.length) return files;
  const fromItems = [];
  for (const item of clipboardData.items || []) {
    if (item.kind !== 'file') continue;
    const file = item.getAsFile();
    if (file) fromItems.push(file);
  }
  return fromItems;
}

/* 截图粘贴过来的文件通常叫 image.png，补一个带时间的可读名称 */
function namePastedFile(file) {
  if (file.name && !/^(image|blob)\b/i.test(file.name)) return file;
  const type = file.type || 'image/png';
  const ext = (type.split('/')[1] || 'png').replace('jpeg', 'jpg');
  const stamp = new Date().toISOString().slice(11, 19).replace(/:/g, '');
  return new File([file], `粘贴的图片-${stamp}.${ext}`, { type });
}

/* 粘贴纯文本超过该字符数时，自动转成 .txt 附件而不是塞进输入框 */
const PASTE_TEXT_FILE_THRESHOLD = 2000;

function handlePasteFiles(event) {
  // 设置弹窗内保持浏览器默认粘贴行为
  if (!$('#settingsModal').hidden) return;

  const files = clipboardFiles(event.clipboardData);
  if (files.length) {
    event.preventDefault();
    handleFiles(files.map(namePastedFile));
    $('#input').focus();
    return;
  }

  const text = event.clipboardData?.getData('text/plain') || '';
  if (text.length < PASTE_TEXT_FILE_THRESHOLD) return; // 短文本照常输入到输入框

  event.preventDefault();
  addPastedText(text);
}

/* 长文本转为文本附件，复用后台上传的读取与大小校验逻辑 */
async function addPastedText(text) {
  const stamp = new Date().toISOString().slice(11, 19).replace(/:/g, '');
  const file = new File([text], `粘贴的文本-${stamp}.txt`, { type: 'text/plain' });
  const before = state.pending.length;
  await handleFiles([file]);
  if (state.pending.length > before) toast('长文本已转为文本附件');
  $('#input').focus();
}

async function getAttachmentData(meta) {
  if (!meta?.id) return null;
  if (state.attachmentCache.has(meta.id)) return state.attachmentCache.get(meta.id);
  try {
    const full = await store.getAttachment(meta.id);
    if (full) state.attachmentCache.set(meta.id, full);
    return full || null;
  } catch {
    return null;
  }
}

async function downloadAttachment(meta) {
  const full = await getAttachmentData(meta);
  let href = full?.dataUrl || '';
  let revoke = false;

  if (!href && typeof full?.text === 'string') {
    href = URL.createObjectURL(new Blob([full.text], { type: `${full.mime || 'text/plain'};charset=utf-8` }));
    revoke = true;
  }
  if (!href) {
    toast('附件已不可用');
    return;
  }

  const link = document.createElement('a');
  link.href = href;
  link.download = meta.name || 'attachment';
  document.body.appendChild(link);
  link.click();
  link.remove();
  if (revoke) setTimeout(() => URL.revokeObjectURL(href), 1000);
}

function openLightbox(src, caption) {
  if (!src) return;
  $('#lightboxImg').src = src;
  $('#lightboxCaption').textContent = caption || '';
  $('#lightbox').hidden = false;
}

function closeLightbox() {
  $('#lightbox').hidden = true;
  $('#lightboxImg').removeAttribute('src');
}

/* ============ 发送与流式回复 ============ */

function handleInputKeydown(event) {
  if (event.isComposing || event.keyCode === 229) return;
  if (isBusy()) return;
  const enterSends = state.settings.sendMode === 'enter';
  if (event.key !== 'Enter') return;

  const modifier = event.ctrlKey || event.metaKey;
  if (enterSends && !event.shiftKey && !modifier) {
    event.preventDefault();
    sendMessage();
  } else if (!enterSends && modifier) {
    event.preventDefault();
    sendMessage();
  }
}

function validateAttachments(model, attachments) {
  if (!attachments.length) return true;
  const total = attachments.reduce((sum, att) => sum + (att.size || 0), 0);
  if (total > MAX_TOTAL_SIZE) {
    toast('单条消息的附件总大小不能超过 20MB');
    return false;
  }
  if (model.provider !== 'gemini') {
    const unsupported = attachments.find((att) => att.kind === 'file' && !att.text);
    if (unsupported) {
      toast(`当前模型不支持「${unsupported.name}」，PDF 请改用 Gemini 模型`);
      return false;
    }
  }
  return true;
}

async function sendMessage() {
  if (isBusy()) return;

  const input = $('#input');
  const text = input.value.trim();
  const pending = state.pending.slice();
  if (!text && !pending.length) return;

  const model = getActiveModel();
  if (!model) {
    toast('请先添加模型');
    openSettings('models');
    return;
  }
  if (!validateAttachments(model, pending)) return;

  // 立即置位忙状态：保存附件、构建历史期间的切换/新建/重复发送都会被拦截
  state.preparing = true;
  updateSendState();

  try {
    await deliverMessage(input, text, pending, model);
  } catch (err) {
    toast(`发送失败：${err?.message || '未知错误'}`);
  } finally {
    state.preparing = false;
    updateSendState();
  }
}

async function deliverMessage(input, text, pending, model) {
  if (!state.currentConvId) {
    const conv = store.createConversation();
    state.currentConvId = conv.id;
    state.messages = [];
    state.settings.lastConvId = conv.id;
    store.saveSettings(state.settings);
    $('#chatTitle').textContent = conv.title;
  }

  const meta = store.getConversationMeta(state.currentConvId);
  if (meta && (!meta.title || meta.title === '新对话')) {
    const titleSource = text || pending[0]?.name || '新对话';
    const title = titleSource.replace(/\s+/g, ' ').slice(0, 28);
    store.updateConversationTitle(state.currentConvId, title);
    $('#chatTitle').textContent = title;
  }

  let attachmentSaveFailed = false;
  for (const attachment of pending) {
    state.attachmentCache.set(attachment.id, attachment);
    try {
      await store.saveAttachment(attachment);
    } catch (err) {
      console.error('附件保存失败', err);
      attachmentSaveFailed = true;
    }
  }
  if (attachmentSaveFailed) toast('附件保存失败，刷新页面后可能丢失');

  const metas = pending.map(({ id, name, mime, size, kind }) => ({ id, name, mime, size, kind }));
  const userMessage = {
    id: store.uid(),
    role: 'user',
    content: text,
    attachments: metas,
    createdAt: Date.now(),
  };

  state.messages.push(userMessage);
  $('#messages').appendChild(createMessageEl(userMessage));

  state.pending = [];
  renderPendingFiles();
  input.value = '';
  autoGrow(input);
  updateSendState();
  updateWelcome();
  refreshRegenButtons();
  persistMessages();
  renderConvList();
  scrollToBottom(true);
  stickToBottom = true;

  const history = await buildHistory(state.messages);
  await runAssistantReply(history, model);
}

function estimateMessageCost(message) {
  let cost = (message.content || '').length;
  for (const attachment of message.attachments || []) {
    cost += attachment.kind === 'image' ? IMAGE_HISTORY_COST : Number(attachment.size) || 0;
  }
  return cost;
}

async function buildHistory(messages) {
  // 从最新一条向前裁剪，把历史控制在字符预算内，避免长对话超出模型上下文
  const selected = [];
  let budget = MAX_HISTORY_CHARS;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.error) continue;
    if (!message.content && !(message.attachments || []).length) continue;
    const cost = estimateMessageCost(message);
    // 最新一条无论如何保留，保证本轮提问一定能发出去
    if (selected.length && cost > budget) break;
    budget = Math.max(0, budget - cost);
    selected.push(message);
  }
  selected.reverse();

  // 裁剪后若以 assistant 开头，则丢弃，保证上下文从用户消息开始
  while (selected.length && selected[0].role !== 'user') selected.shift();

  // 一次事务批量读取缺失的附件，避免逐条串行打开事务
  const missing = new Set();
  for (const message of selected) {
    for (const meta of message.attachments || []) {
      if (meta?.id && !state.attachmentCache.has(meta.id)) missing.add(meta.id);
    }
  }
  if (missing.size) {
    try {
      const loaded = await store.getAttachments([...missing]);
      for (const [id, attachment] of loaded) state.attachmentCache.set(id, attachment);
    } catch {
      /* 读取失败时按缺失处理，该附件不参与本轮请求 */
    }
  }

  const history = [];
  for (const message of selected) {
    const attachments = [];
    for (const meta of message.attachments || []) {
      const full = meta?.id ? state.attachmentCache.get(meta.id) : null;
      if (full) attachments.push(full);
    }
    if (!message.content && !attachments.length) continue;
    history.push({
      role: message.role,
      content: message.content || '',
      attachments,
    });
  }
  return history;
}

async function runAssistantReply(history, model) {
  const assistant = {
    id: store.uid(),
    role: 'assistant',
    content: '',
    reasoning: '',
    createdAt: Date.now(),
    modelName: model.name,
    error: '',
    stopped: false,
  };

  state.messages.push(assistant);
  const el = createMessageEl(assistant);
  $('#messages').appendChild(el);
  updateWelcome();
  scrollToBottom(true);
  stickToBottom = true;

  const mainEl = el.querySelector('.msg-main');
  const contentEl = el.querySelector('.msg-content');
  const errorEl = el.querySelector('.msg-error');
  const noteEl = el.querySelector('.msg-note');
  let reasoningBox = null;
  let reasoningText = null;
  let renderTimer = null;
  let lastRenderAt = 0;
  let contentDirty = true;
  let statusNote = '';

  const paint = () => {
    // 只有正文变化才重新解析 Markdown，思考过程更新不触发整段重排
    if (contentDirty) {
      contentEl.innerHTML = renderMarkdown(assistant.content);
      contentDirty = false;
    }
    if (assistant.reasoning) {
      if (!reasoningBox) {
        reasoningBox = createReasoningEl('');
        reasoningText = reasoningBox.querySelector('.reasoning-text');
        mainEl.insertBefore(reasoningBox, contentEl);
      }
      reasoningText.textContent = assistant.reasoning;
    }
    errorEl.hidden = !assistant.error;
    errorEl.textContent = assistant.error || '';
    const noteText = statusNote || (assistant.stopped ? '已停止生成' : '');
    noteEl.hidden = !noteText;
    noteEl.textContent = noteText;
    if (stickToBottom) scrollToBottom();
  };

  // 按固定间隔节流：流式 token 高频到达时避免每帧全量重排 Markdown
  const schedulePaint = () => {
    if (renderTimer !== null) return;
    const wait = Math.max(0, RENDER_INTERVAL - (performance.now() - lastRenderAt));
    renderTimer = setTimeout(() => {
      renderTimer = null;
      lastRenderAt = performance.now();
      paint();
    }, wait);
  };

  state.streaming = true;
  state.controller = new AbortController();
  updateSendState();
  el.classList.add('streaming');

  let lastPersistAt = Date.now();

  try {
    // 上游限流（429）或临时故障时自动退避重试，用户仍可随时停止
    for (let attempt = 0; ; attempt += 1) {
      try {
        for await (const chunk of streamChat(model, history, {
          systemPrompt: state.settings.systemPrompt,
          signal: state.controller.signal,
        })) {
          if (chunk.type === 'reasoning') {
            assistant.reasoning += chunk.text;
          } else {
            assistant.content += chunk.text;
            contentDirty = true;
          }
          schedulePaint();

          // 定期落盘，浏览器崩溃或被系统回收时最多丢 1 秒左右的内容
          if (Date.now() - lastPersistAt >= STREAM_PERSIST_INTERVAL) {
            lastPersistAt = Date.now();
            if (state.currentConvId) {
              store.saveMessages(state.currentConvId, state.messages, { touch: false });
            }
          }
        }
        break;
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        const canRetry =
          RETRY_STATUSES.has(err?.status) && !assistant.content && attempt < RETRY_DELAYS.length;
        if (!canRetry) throw err;

        const delay = RETRY_DELAYS[attempt];
        statusNote = `上游限流，${Math.round(delay / 1000)} 秒后自动重试（${attempt + 1}/${RETRY_DELAYS.length}）`;
        schedulePaint();
        await waitWithSignal(delay, state.controller.signal);
        statusNote = '';
      }
    }
    if (!assistant.content && !assistant.reasoning && !assistant.error) {
      assistant.error = '模型没有返回任何内容，请检查模型配置或稍后重试。';
    }
  } catch (err) {
    if (err?.name === 'AbortError') assistant.stopped = true;
    else assistant.error = friendlyError(err);
  } finally {
    if (renderTimer !== null) {
      clearTimeout(renderTimer);
      renderTimer = null;
    }
    statusNote = '';
    state.streaming = false;
    state.controller = null;
    el.classList.remove('streaming');
    paint();
    persistMessages();
    renderConvList();
    updateSendState();
    refreshRegenButtons();
    scrollToBottom();
  }
}

function stopStreaming() {
  state.controller?.abort();
}

/* 可被“停止生成”打断的等待 */
function waitWithSignal(ms, signal) {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      const err = new Error('已停止生成');
      err.name = 'AbortError';
      reject(err);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function regenerate() {
  if (isBusy()) return;

  const last = state.messages[state.messages.length - 1];
  if (!last || last.role !== 'assistant') return;

  const model = getActiveModel();
  if (!model) {
    toast('请先配置模型');
    openSettings('models');
    return;
  }
  if (!state.currentConvId) return;

  state.preparing = true;
  updateSendState();

  try {
    const history = await buildHistory(state.messages.slice(0, -1));
    state.messages.pop();
    getMessageEl(last.id)?.remove();
    persistMessages();

    await runAssistantReply(history, model);
  } catch (err) {
    toast(`重新生成失败：${err?.message || '未知错误'}`);
  } finally {
    state.preparing = false;
    updateSendState();
  }
}

function friendlyError(err) {
  if (err instanceof TypeError) {
    return '网络请求失败：请检查 API 地址是否正确，或该服务不允许浏览器直连（CORS）。';
  }
  return err?.message || String(err);
}

/* ============ 输入框 ============ */

function updateSendState() {
  const btn = $('#sendBtn');

  if (state.streaming) {
    btn.disabled = false;
    btn.classList.add('stopping');
    btn.innerHTML = icon('stop', 18);
    btn.title = '停止生成';
    btn.setAttribute('aria-label', '停止生成');
    return;
  }

  const hasPayload = $('#input').value.trim().length > 0 || state.pending.length > 0;
  btn.disabled = state.preparing || !hasPayload;
  btn.classList.remove('stopping');
  btn.innerHTML = icon('send', 18);
  btn.title = '发送';
  btn.setAttribute('aria-label', '发送');
}

function updateComposerHint() {
  const hint = $('#composerHint');
  if (!getActiveModel()) {
    hint.textContent = '尚未配置模型 · 点击左下角「设置」添加 Gemini 或 OpenAI 兼容模型';
    hint.classList.add('warn');
  } else {
    hint.textContent = '内容由 AI 生成，请仔细甄别';
    hint.classList.remove('warn');
  }
}

function autoGrow(el = $('#input')) {
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
}

function isNearBottom() {
  return chatScroll.scrollHeight - chatScroll.scrollTop - chatScroll.clientHeight < 120;
}

function scrollToBottom(force = false) {
  if (force || stickToBottom) chatScroll.scrollTop = chatScroll.scrollHeight;
}

function persistMessages() {
  if (!state.currentConvId) return true;
  const ok = store.saveMessages(state.currentConvId, state.messages);
  if (!ok) toast('保存失败：浏览器存储空间不足');
  return ok;
}

/* ============ 通用提示 ============ */

function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  requestAnimationFrame(() => el.classList.add('show'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => {
      el.hidden = true;
    }, 220);
  }, 2400);
}

/* ============ 数据导入导出 ============ */

async function exportData() {
  try {
    const data = await store.exportAll();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
    link.href = url;
    link.download = `ai-chat-backup-${stamp}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('已导出备份');
  } catch (err) {
    toast(`导出失败：${err.message || '未知错误'}`);
  }
}

async function importFile(file) {
  if (!file) return;
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    if (!Array.isArray(data.models) && !Array.isArray(data.conversations)) {
      throw new Error('文件内容不是有效的备份');
    }
    if (!confirm('导入会覆盖当前所有对话与模型配置，确定继续？')) return;

    const result = await store.importAll(data);
    state.settings = store.loadSettings();
    state.models = store.loadModels();
    state.currentConvId = null;
    state.messages = [];
    state.pending = [];
    state.attachmentCache.clear();
    applyTheme();
    renderModelSelect();
    renderConvList();
    renderMessages();
    renderModelList();
    fillGeneralSettings();
    renderPendingFiles();
    updateSendState();
    closeSettings();
    toast(result.attachmentsOk === false ? '导入完成，但附件恢复失败' : '导入完成');
  } catch (err) {
    toast(`导入失败：${err.message || '文件格式错误'}`);
  } finally {
    $('#importFile').value = '';
  }
}

async function clearData() {
  if (isBusy()) {
    toast('正在生成回复，请先停止');
    return;
  }
  if (!confirm('确定清空全部数据？所有对话、模型配置、密钥与附件都会被删除，且无法恢复。')) return;

  await store.clearAttachments();
  store.clearAll();
  state.settings = store.defaultSettings();
  state.models = [];
  state.currentConvId = null;
  state.messages = [];
  state.pending = [];
  state.attachmentCache.clear();

  applyTheme();
  renderModelSelect();
  renderConvList();
  renderMessages();
  renderModelList();
  fillGeneralSettings();
  renderPendingFiles();
  updateSendState();
  closeSettings();
  toast('已清空全部数据');
}

init();
