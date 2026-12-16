/* 模型请求层：浏览器直连 Gemini / OpenAI 兼容接口，支持图片、文件、流式输出与中断 */

const GEMINI_DEFAULT_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const OPENAI_DEFAULT_BASE = 'https://api.openai.com/v1';

function normalizeBase(url, fallback) {
  let base = String(url || '').trim().replace(/\/+$/, '');
  if (!base) return fallback;
  if (!/^https?:\/\//i.test(base)) base = 'https://' + base;
  return base;
}

function dataUrlToBase64(dataUrl) {
  const comma = String(dataUrl || '').indexOf(',');
  return comma >= 0 ? dataUrl.slice(comma + 1) : '';
}

async function buildError(response) {
  let detail = '';
  try {
    const text = await response.text();
    try {
      const json = JSON.parse(text);
      detail = json?.error?.message || json?.message || json?.error || text.slice(0, 400);
      if (typeof detail !== 'string') detail = JSON.stringify(detail);
    } catch {
      detail = text.slice(0, 400);
    }
  } catch {
    /* 忽略读取失败 */
  }

  const hints = {
    400: '请求参数有误',
    401: 'API 密钥无效或未授权',
    403: '访问被拒绝，密钥可能没有该模型权限',
    404: '接口地址或模型 ID 不存在',
    413: '请求内容过长',
    429: '请求过于频繁或额度不足',
    500: '模型服务内部错误',
    502: '上游服务不可用',
    503: '模型服务暂时不可用',
  };
  const hint = hints[response.status] || `请求失败（HTTP ${response.status}）`;
  const error = new Error(detail ? `${hint}：${detail}` : hint);
  // 带上状态码，便于上层判断是否值得重试（429 / 5xx）
  error.status = response.status;
  return error;
}

/* 通用 SSE 解析：逐事件产出 JSON 对象 */
function sseData(eventText) {
  return eventText
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .join('\n');
}

async function* parseSSE(response) {
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  // 只在新到达的内容里找分隔符，避免对累积缓冲区反复做全局替换（原实现的 O(n²) 热点）
  const takeEvent = () => {
    const lf = buffer.indexOf('\n\n');
    const crlf = buffer.indexOf('\r\n\r\n');
    let index = lf;
    let separator = 2;
    if (crlf !== -1 && (index === -1 || crlf < index)) {
      index = crlf;
      separator = 4;
    }
    if (index === -1) return null;
    const eventText = buffer.slice(0, index);
    buffer = buffer.slice(index + separator);
    return eventText;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let eventText;
      while ((eventText = takeEvent()) !== null) {
        const data = sseData(eventText);
        if (!data) continue;
        if (data === '[DONE]') return;
        try {
          yield JSON.parse(data);
        } catch {
          /* 忽略心跳或非 JSON 数据 */
        }
      }
    }

    const tail = sseData(buffer);
    if (tail && tail !== '[DONE]') {
      try {
        yield JSON.parse(tail);
      } catch {
        /* 忽略 */
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* 忽略 */
    }
  }
}

/* ---------- Gemini ---------- */
function geminiParts(message) {
  const parts = [];
  if (message.content) parts.push({ text: message.content });
  for (const attachment of message.attachments || []) {
    if (!attachment) continue;
    if (attachment.kind === 'image' && attachment.dataUrl) {
      parts.push({
        inlineData: {
          mimeType: attachment.mime || 'image/jpeg',
          data: dataUrlToBase64(attachment.dataUrl),
        },
      });
    } else if (attachment.mime === 'application/pdf' && attachment.dataUrl) {
      parts.push({
        inlineData: {
          mimeType: 'application/pdf',
          data: dataUrlToBase64(attachment.dataUrl),
        },
      });
    } else if (typeof attachment.text === 'string' && attachment.text) {
      parts.push({ text: `文件「${attachment.name}」的内容：\n\n${attachment.text}` });
    }
  }
  if (!parts.length) parts.push({ text: '' });
  return parts;
}

async function* streamGemini(config, messages, { systemPrompt, signal }) {
  const base = normalizeBase(config.baseUrl, GEMINI_DEFAULT_BASE);
  const model = String(config.model || '').trim().replace(/^models\//, '');
  const url = `${base}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;

  // 合并相邻同角色消息，避免部分接口要求 user/model 交替
  const contents = [];
  for (const message of messages) {
    if (!message.content && !(message.attachments || []).length) continue;
    const role = message.role === 'assistant' ? 'model' : 'user';
    const parts = geminiParts(message);
    const last = contents[contents.length - 1];
    if (last && last.role === role) {
      last.parts.push(...parts);
    } else {
      contents.push({ role, parts });
    }
  }

  const body = { contents };
  if (systemPrompt && systemPrompt.trim()) {
    body.systemInstruction = { parts: [{ text: systemPrompt.trim() }] };
  }

  const generationConfig = {};
  if (Number.isFinite(Number(config.temperature))) {
    generationConfig.temperature = Number(config.temperature);
  }
  if (Number(config.maxTokens) > 0) generationConfig.maxOutputTokens = Number(config.maxTokens);
  if (Object.keys(generationConfig).length) body.generationConfig = generationConfig;

  const headers = { 'Content-Type': 'application/json' };
  if (config.apiKey) headers['x-goog-api-key'] = config.apiKey;

  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  });

  if (!response.ok) throw await buildError(response);

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('text/event-stream')) {
    const data = await response.json();
    const blocked = data?.promptFeedback?.blockReason;
    if (blocked) throw new Error(`请求被安全策略拦截：${blocked}`);
    const parts = data?.candidates?.[0]?.content?.parts || [];
    for (const part of parts) {
      if (part.text) yield { type: part.thought ? 'reasoning' : 'text', text: part.text };
    }
    return;
  }

  for await (const chunk of parseSSE(response)) {
    const blocked = chunk?.promptFeedback?.blockReason;
    if (blocked) throw new Error(`请求被安全策略拦截：${blocked}`);
    if (chunk?.error?.message) throw new Error(chunk.error.message);

    const parts = chunk?.candidates?.[0]?.content?.parts || [];
    for (const part of parts) {
      if (part.text) yield { type: part.thought ? 'reasoning' : 'text', text: part.text };
    }
  }
}

/* ---------- OpenAI 兼容 ---------- */
function openaiContent(message) {
  const attachments = message.attachments || [];
  let text = message.content || '';
  const images = [];

  for (const attachment of attachments) {
    if (!attachment) continue;
    if (attachment.kind === 'image' && attachment.dataUrl) {
      images.push(attachment);
    } else if (typeof attachment.text === 'string' && attachment.text) {
      text += `\n\n文件「${attachment.name}」的内容：\n${attachment.text}`;
    } else if (attachment.mime === 'application/pdf') {
      text += `\n\n（附件「${attachment.name}」为 PDF，当前接口不支持读取，已忽略）`;
    }
  }

  if (!images.length) return text;
  return [
    { type: 'text', text: text || '请查看附件。' },
    ...images.map((image) => ({
      type: 'image_url',
      image_url: { url: image.dataUrl },
    })),
  ];
}

async function* streamOpenAI(config, messages, { systemPrompt, signal }) {
  const base = normalizeBase(config.baseUrl, OPENAI_DEFAULT_BASE);
  const url = /\/chat\/completions\/?$/.test(base) ? base : `${base}/chat/completions`;

  const payloadMessages = [];
  if (systemPrompt && systemPrompt.trim()) {
    payloadMessages.push({ role: 'system', content: systemPrompt.trim() });
  }
  for (const message of messages) {
    if (!message.content && !(message.attachments || []).length) continue;
    payloadMessages.push({ role: message.role, content: openaiContent(message) });
  }

  const body = {
    model: String(config.model || '').trim(),
    messages: payloadMessages,
    stream: true,
  };
  if (Number.isFinite(Number(config.temperature))) body.temperature = Number(config.temperature);
  if (Number(config.maxTokens) > 0) body.max_tokens = Number(config.maxTokens);

  const headers = { 'Content-Type': 'application/json', Accept: 'text/event-stream' };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;

  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  });

  if (!response.ok) throw await buildError(response);

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('text/event-stream')) {
    const data = await response.json();
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content === 'string' && content) yield { type: 'text', text: content };
    return;
  }

  for await (const chunk of parseSSE(response)) {
    if (chunk?.error) {
      const message = typeof chunk.error === 'string' ? chunk.error : chunk.error.message;
      throw new Error(message || '模型返回错误');
    }
    const delta = chunk?.choices?.[0]?.delta || {};
    const reasoning = delta.reasoning_content ?? delta.reasoning;
    if (typeof reasoning === 'string' && reasoning) yield { type: 'reasoning', text: reasoning };
    if (typeof delta.content === 'string' && delta.content) yield { type: 'text', text: delta.content };
  }
}

export function streamChat(config, messages, options) {
  if (!config || !String(config.model || '').trim()) {
    throw new Error('模型配置缺少模型 ID，请在设置中补充');
  }
  return config.provider === 'gemini'
    ? streamGemini(config, messages, options)
    : streamOpenAI(config, messages, options);
}
