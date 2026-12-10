import * as store from './storage.js';
import { renderMarkdown } from './markdown.js';
import { streamChat } from './providers.js';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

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
];

const state = {
  settings: store.loadSettings(),
  models: store.loadModels(),
  currentConvId: null,
  messages: [],
  streaming: false,
  controller: null,
  editingModelId: null,
};

const chatScroll = $('#chatScroll');
let stickToBottom = true;
let toastTimer = null;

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

  updateInputPlaceholder();
  renderMessages();
  updateSendState();
  autoGrow();
}

function bindEvents() {
  $('#sendBtn').addEventListener('click', sendMessage);
  $('#stopBtn').addEventListener('click', stopStreaming);
  $('#input').addEventListener('input', () => {
    autoGrow();
    updateSendState();
  });
  $('#input').addEventListener('keydown', handleInputKeydown);

  $('#newChatBtn').addEventListener('click', newChat);
  $('#welcomeNewBtn').addEventListener('click', newChat);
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

  // 设置弹窗
  $$('[data-close]').forEach((el) => el.addEventListener('click', closeSettings));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !$('#settingsModal').hidden) closeSettings();
  });
  $$('.tab').forEach((tab) => {
    tab.addEventListener('click', () => switchTab(tab.dataset.tab));
  });
  $('#addModelBtn').addEventListener('click', () => openModelForm());
  $('#modelList').addEventListener('click', handleModelListClick);
  $('#modelForm').addEventListener('submit', saveModelForm);
  $('#mfCancelBtn').addEventListener('click', closeModelForm);
  $('#mfPreset').addEventListener('change', (event) => applyPreset(event.target.value));
  $('#mfProvider').addEventListener('change', updateBaseHint);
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
    updateInputPlaceholder();
  });
  $('#themeSelect').addEventListener('change', (event) => {
    state.settings.theme = event.target.value === 'light' ? 'light' : 'dark';
    store.saveSettings(state.settings);
    applyTheme();
  });

  $('#exportBtn').addEventListener('click', exportData);
  $('#importFile').addEventListener('change', (event) => importFile(event.target.files?.[0]));
  $('#clearBtn').addEventListener('click', clearData);

  $('#messages').addEventListener('click', handleMessageClick);
  chatScroll.addEventListener('scroll', () => {
    stickToBottom = isNearBottom();
  });

  window.addEventListener('beforeunload', () => {
    if (state.streaming) state.controller?.abort();
    if (state.currentConvId) store.saveMessages(state.currentConvId, state.messages);
  });
}

/* ============ 主题 / 侧栏 ============ */

function applyTheme() {
  const theme = state.settings.theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
  $('#themeIcon').textContent = theme === 'dark' ? '◐' : '☀';
  $('#themeSelect').value = theme;
}

function toggleTheme() {
  state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
  store.saveSettings(state.settings);
  applyTheme();
}

function openSidebar() {
  document.body.classList.add('sidebar-open');
}

function closeSidebar() {
  document.body.classList.remove('sidebar-open');
}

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
  $('#mfBaseUrl').placeholder = isGemini
    ? 'https://generativelanguage.googleapis.com/v1beta'
    : 'https://api.openai.com/v1';
  $('#mfModel').placeholder = isGemini ? 'gemini-2.5-flash' : 'gpt-4o-mini';
  $('#mfBaseHint').textContent = isGemini
    ? '留空使用默认地址；Gemini 官方接口支持浏览器直连。'
    : '留空使用默认地址；Ollama 本地使用需设置 OLLAMA_ORIGINS=*。';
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
}

/* ============ 对话列表 ============ */

function renderConvList() {
  const listEl = $('#convList');
  listEl.innerHTML = '';
  const conversations = store.listConversations();

  if (!conversations.length) {
    const empty = document.createElement('div');
    empty.className = 'conv-empty';
    empty.textContent = '暂无对话';
    listEl.appendChild(empty);
    return;
  }

  for (const conv of conversations) {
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
    del.textContent = '✕';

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
  if (state.streaming) {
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
  if (state.streaming) {
    toast('正在生成回复，请先停止');
    return;
  }
  if (!confirm('确定删除这个对话？删除后无法恢复。')) return;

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
  if (state.streaming) {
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

  const avatar = document.createElement('div');
  avatar.className = 'avatar';
  avatar.textContent = message.role === 'user' ? '你' : 'AI';

  const main = document.createElement('div');
  main.className = 'msg-main';

  const meta = document.createElement('div');
  meta.className = 'msg-meta';
  meta.textContent = message.modelName || 'AI';

  const content = document.createElement('div');
  content.className = 'msg-content md';
  if (message.role === 'assistant') content.innerHTML = renderMarkdown(message.content || '');
  else content.textContent = message.content || '';

  if (message.role === 'assistant') main.append(meta, content);
  else main.appendChild(content);

  if (message.reasoning) {
    main.insertBefore(createReasoningEl(message.reasoning), content);
  }

  const error = document.createElement('div');
  error.className = 'msg-error';
  error.hidden = !message.error;
  error.textContent = message.error || '';

  const note = document.createElement('div');
  note.className = 'msg-note';
  note.hidden = !message.stopped;
  note.textContent = message.stopped ? '已停止生成' : '';

  main.append(error, note, createMessageActions(message));
  el.append(avatar, main);
  return el;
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
  copyBtn.dataset.action = 'copy';
  copyBtn.textContent = '复制';
  actions.appendChild(copyBtn);

  if (message.role === 'assistant') {
    const regenBtn = document.createElement('button');
    regenBtn.type = 'button';
    regenBtn.dataset.action = 'regen';
    regenBtn.className = 'regen-btn';
    regenBtn.textContent = '重新生成';
    const isLast = state.messages[state.messages.length - 1]?.id === message.id;
    regenBtn.hidden = !isLast;
    actions.appendChild(regenBtn);
  }

  return actions;
}

function getMessageEl(id) {
  return $$('#messages .msg').find((el) => el.dataset.id === id) || null;
}

function persistMessages() {
  if (!state.currentConvId) return true;
  const ok = store.saveMessages(state.currentConvId, state.messages);
  if (!ok) toast('保存失败：浏览器存储空间不足');
  return ok;
}

function refreshRegenButtons() {
  const lastId = state.messages[state.messages.length - 1]?.id;
  $$('#messages .regen-btn').forEach((btn) => {
    const msgEl = btn.closest('.msg');
    btn.hidden = !msgEl || msgEl.dataset.id !== lastId;
  });
}

function updateWelcome() {
  const welcome = $('#welcome');
  const empty = state.messages.length === 0;
  welcome.hidden = !empty;
  if (!empty) return;

  const model = getActiveModel();
  $('#welcomeTips').textContent = model
    ? `当前模型：${model.name} · 对话保存在浏览器本地`
    : '还没有配置模型，先添加一个模型即可开始。';
  $('#welcomeSettingsBtn').textContent = state.models.length ? '管理模型' : '配置模型';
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

/* ============ 发送与流式回复 ============ */

function handleInputKeydown(event) {
  if (event.isComposing || event.keyCode === 229) return;
  const enterSends = state.settings.sendMode === 'enter';
  const enter = event.key === 'Enter';
  if (!enter) return;

  const modifier = event.ctrlKey || event.metaKey;
  if (enterSends && !event.shiftKey && !modifier) {
    event.preventDefault();
    sendMessage();
  } else if (!enterSends && modifier) {
    event.preventDefault();
    sendMessage();
  }
}

async function sendMessage() {
  if (state.streaming) return;

  const input = $('#input');
  const text = input.value.trim();
  if (!text) return;

  const model = getActiveModel();
  if (!model) {
    toast('请先添加模型');
    openSettings('models');
    return;
  }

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
    const title = text.replace(/\s+/g, ' ').slice(0, 28);
    store.updateConversationTitle(state.currentConvId, title);
    $('#chatTitle').textContent = title;
  }

  const userMessage = {
    id: store.uid(),
    role: 'user',
    content: text,
    createdAt: Date.now(),
  };
  state.messages.push(userMessage);
  $('#messages').appendChild(createMessageEl(userMessage));

  input.value = '';
  autoGrow(input);
  updateSendState();
  updateWelcome();
  refreshRegenButtons();
  persistMessages();
  renderConvList();
  scrollToBottom(true);
  stickToBottom = true;

  const history = state.messages
    .filter((message) => message.content && !message.error)
    .map((message) => ({ role: message.role, content: message.content }));

  await runAssistantReply(history, model);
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
  let renderScheduled = false;

  const paint = () => {
    contentEl.innerHTML = renderMarkdown(assistant.content);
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
    noteEl.hidden = !assistant.stopped;
    if (stickToBottom) scrollToBottom();
  };

  const schedulePaint = () => {
    if (renderScheduled) return;
    renderScheduled = true;
    requestAnimationFrame(() => {
      renderScheduled = false;
      paint();
    });
  };

  state.streaming = true;
  state.controller = new AbortController();
  updateSendState();
  el.classList.add('streaming');

  try {
    for await (const chunk of streamChat(model, history, {
      systemPrompt: state.settings.systemPrompt,
      signal: state.controller.signal,
    })) {
      if (chunk.type === 'reasoning') assistant.reasoning += chunk.text;
      else assistant.content += chunk.text;
      schedulePaint();
    }
    if (!assistant.content && !assistant.reasoning && !assistant.error) {
      assistant.error = '模型没有返回任何内容，请检查模型配置或稍后重试。';
    }
  } catch (err) {
    if (err?.name === 'AbortError') assistant.stopped = true;
    else assistant.error = friendlyError(err);
  } finally {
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

async function regenerate() {
  if (state.streaming) return;

  const last = state.messages[state.messages.length - 1];
  if (!last || last.role !== 'assistant') return;

  const model = getActiveModel();
  if (!model) {
    toast('请先配置模型');
    openSettings('models');
    return;
  }
  if (!state.currentConvId) return;

  const history = state.messages
    .slice(0, -1)
    .filter((message) => message.content && !message.error)
    .map((message) => ({ role: message.role, content: message.content }));

  state.messages.pop();
  getMessageEl(last.id)?.remove();
  persistMessages();

  await runAssistantReply(history, model);
}

function friendlyError(err) {
  if (err instanceof TypeError) {
    return '网络请求失败：请检查 API 地址是否正确，或该服务不允许浏览器直连（CORS）。';
  }
  return err?.message || String(err);
}

/* ============ 输入框 ============ */

function updateSendState() {
  const hasText = $('#input').value.trim().length > 0;
  $('#sendBtn').disabled = state.streaming || !hasText;
  $('#stopBtn').hidden = !state.streaming;
}

function updateInputPlaceholder() {
  $('#input').placeholder = state.settings.sendMode === 'enter'
    ? '输入消息，Enter 发送，Shift + Enter 换行'
    : '输入消息，Ctrl + Enter 发送，Enter 换行';
}

function autoGrow(el = $('#input')) {
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
}

function isNearBottom() {
  return chatScroll.scrollHeight - chatScroll.scrollTop - chatScroll.clientHeight < 120;
}

function scrollToBottom(force = false) {
  if (force || stickToBottom) chatScroll.scrollTop = chatScroll.scrollHeight;
}

/* ============ 通用提示 ============ */

function updateComposerHint() {
  const hint = $('#composerHint');
  const model = getActiveModel();
  if (!model) {
    hint.textContent = '尚未配置模型 · 点击左下角「设置」添加 Gemini 或 OpenAI 兼容模型';
    hint.classList.add('warn');
  } else {
    hint.textContent = `当前模型：${model.name} · 对话仅保存在浏览器本地`;
    hint.classList.remove('warn');
  }
}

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

function exportData() {
  const data = store.exportAll();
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

    store.importAll(data);
    state.settings = store.loadSettings();
    state.models = store.loadModels();
    state.currentConvId = null;
    state.messages = [];
    applyTheme();
    updateInputPlaceholder();
    renderModelSelect();
    renderConvList();
    renderMessages();
    renderModelList();
    fillGeneralSettings();
    closeSettings();
    toast('导入完成');
  } catch (err) {
    toast(`导入失败：${err.message || '文件格式错误'}`);
  } finally {
    $('#importFile').value = '';
  }
}

function clearData() {
  if (state.streaming) {
    toast('正在生成回复，请先停止');
    return;
  }
  if (!confirm('确定清空全部数据？所有对话、模型配置与密钥都会被删除，且无法恢复。')) return;

  store.clearAll();
  state.settings = store.defaultSettings();
  state.models = [];
  state.currentConvId = null;
  state.messages = [];

  applyTheme();
  updateInputPlaceholder();
  renderModelSelect();
  renderConvList();
  renderMessages();
  renderModelList();
  fillGeneralSettings();
  closeSettings();
  toast('已清空全部数据');
}

init();
