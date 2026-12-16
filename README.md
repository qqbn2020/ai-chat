# AI Chat

一个纯前端、无后端的 AI 聊天网页，界面参考 DeepSeek。支持 Gemini 原生接口与 OpenAI 兼容接口、SSE 流式输出、图片和文件上传，对话与配置全部保存在浏览器本地。

- 仓库：https://github.com/qqbn2020/ai-chat
- 在线访问：启用 GitHub Pages 后为 https://qqbn2020.github.io/ai-chat/
- 技术栈：HTML / CSS / 原生 JavaScript（ES Modules），无构建步骤

## 功能

- 多模型：Gemini、OpenAI 兼容（DeepSeek、OpenRouter、Ollama 等），可自定义 Base URL、模型 ID、温度、最大输出
- 流式输出：SSE 实时渲染，支持停止、重新生成、复制；生成过程中自动落盘，刷新或切到后台不会丢失已生成的文字；遇上游限流（429 / 5xx）自动退避重试
- 附件：图片与文件（选择 / 拖拽 / 粘贴）；粘贴的截图自动命名，从资源管理器复制的文件可直接粘贴成附件，超过 2000 字的纯文本自动转成 `.txt` 附件；Gemini 额外支持 PDF
- 会话：自动标题、按时间分组、删除；长对话按字符预算自动裁剪历史，避免超出模型上下文
- 界面：浅色 / 深色主题、移动端侧栏、Markdown（代码块、表格、引用、思考过程折叠）
- 数据：localStorage + IndexedDB，支持 JSON 导入导出（含附件），导入失败自动回滚

## 本地运行

ES Modules 不能通过 `file://` 直接打开，需要 HTTP 服务：

```bash
# PHP
php -S 127.0.0.1:8765 -t .

# 或 Python
python -m http.server 8765
```

然后访问 http://127.0.0.1:8765/ 。

## 部署到 GitHub Pages

1. 推送代码到 `main` 分支
2. 仓库 `Settings → Pages`
3. Source 选择 `Deploy from a branch`，Branch 选择 `main`，目录选择 `/ (root)`
4. 访问 `https://<用户名>.github.io/ai-chat/`

## 配置模型

打开左下角「设置 → 模型 → 添加模型」。内置预设：

| 预设 | 提供方 | Base URL | 模型 ID |
| --- | --- | --- | --- |
| Gemini Flash | Gemini | `https://generativelanguage.googleapis.com/v1beta` | `gemini-2.5-flash` |
| Gemini Pro | Gemini | 同上 | `gemini-2.5-pro` |
| OpenAI | OpenAI 兼容 | `https://api.openai.com/v1` | `gpt-4o-mini` |
| DeepSeek | OpenAI 兼容 | `https://api.deepseek.com/v1` | `deepseek-chat` |
| OpenRouter | OpenAI 兼容 | `https://openrouter.ai/api/v1` | `openai/gpt-4o-mini` |
| Ollama | OpenAI 兼容 | `http://localhost:11434/v1` | `llama3.1` |
| 魔搭 ModelScope · Qwen3.8 Flash | OpenAI 兼容 | `https://api-inference.modelscope.cn/v1` | `Qwen/Qwen3.8-Flash-Next` |
| 魔搭 ModelScope · Qwen4 35B | OpenAI 兼容 | 同上 | `Qwen/Qwen4-35B-A3B` |

API Key 只保存在当前浏览器 localStorage，不会上传到任何项目服务器。Gemini Key 可在 Google AI Studio 获取；魔搭令牌在 ModelScope「头像 → 访问令牌」获取，形如 `ms-xxx`。

魔搭推理服务的模型列表里并非每个模型都有可用上游：返回 `has no provider supported` 说明该 ID 当前不可调用，换一个 ID 即可；返回 `Too many requests` 属于上游限流，应用会自动退避重试 2 次。

## 图片与文件

| 类型 | 支持情况 | 限制 |
| --- | --- | --- |
| 图片 | 全模型（取决于模型是否支持视觉） | 单文件 10MB；压缩到最长边 1600px |
| 文本 / 代码 | 全模型 | 单文件 200KB，超过会提示 |
| PDF | 仅 Gemini 原生接口 | OpenAI 兼容模型会阻止发送 |

- 支持选择、拖拽、粘贴三种方式；粘贴的截图会自动命名，从资源管理器复制的文件（文本 / 代码 / PDF / 图片）可直接粘贴成附件；粘贴超过 2000 字的纯文本会自动转为 `.txt` 附件
- 单条消息附件总计不超过 20MB
- 附件存 IndexedDB，消息只保存元数据；重开页面仍可恢复

## 数据与隐私

- 对话、模型配置：localStorage（前缀 `ai-chat.v1`）
- 图片 / 文件：IndexedDB（`ai-chat-db` → `attachments`）
- 无账号、无后端、无第三方统计脚本；Markdown 使用本地安全渲染
- 「设置 → 数据」可导出 / 导入全部数据，备份包含 API Key 和附件
- 清除浏览器数据会丢失记录；换设备前请先导出备份

## 国内网络与 Gemini

GitHub Pages 只是静态托管，API 请求由访客浏览器直接发往 `generativelanguage.googleapis.com`。国内网络通常无法直连 Google，页面会报网络错误；这不是 Pages 或代码的问题。

可选方案：

1. 浏览器走代理 / VPN，页面无需改动
2. 使用自建 HTTPS 中转，把「API 地址」改成 `https://你的域名/gemini-proxy.php`
3. 改用国内 OpenAI 兼容模型（DeepSeek、通义千问、智谱等）

自建中转的要求：

- 中转服务器本身必须能访问 Google
- 接口兼容 `/v1beta/models/<model>:streamGenerateContent?alt=sse`
- CORS 放行 `https://qqbn2020.github.io`
- 必须使用 HTTPS；Nginx 需关闭缓冲（脚本已发送 `X-Accel-Buffering: no`）
- 配套 PHP 脚本位于本地 `server/gemini-proxy.php`，已加入 `.gitignore`，不随静态站点发布
- 脚本支持两种密钥模式：浏览器透传 Gemini Key，或服务端保存 Key + 访问口令

## 目录结构

```text
.
├── index.html
├── css/
│   └── styles.css
├── js/
│   ├── app.js          # 界面与交互
│   ├── providers.js    # Gemini / OpenAI 兼容请求
│   ├── storage.js      # localStorage + IndexedDB
│   └── markdown.js     # Markdown 渲染
└── server/
    └── gemini-proxy.php # 可选 PHP 中转（本地，不提交）
```

## 已知限制

- 纯前端意味着 API Key 存在浏览器中，请勿在公共电脑使用
- 浏览器直连要求接口允许 CORS；Ollama 需配置 `OLLAMA_ORIGINS`
- PDF 仅 Gemini 支持；图片能力取决于具体模型
- 附件较大时，导出的备份文件也会变大
- 历史超过约 6 万字符预算时，最早的消息不会发送给模型（本地记录仍完整保留）
- 导入会覆盖现有数据；写入失败会自动回滚，附件恢复失败时会单独提示
