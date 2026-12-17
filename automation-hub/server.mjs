import http from 'node:http';
import {
  initDb,
  getConfigMap,
  setConfig,
  setConfigMany,
  createRun,
  updateRunById,
  getRecentRuns,
  listSites,
  addSite,
  updateSiteStatus,
  saveNote,
  listNotes,
  createReminder,
  listReminders,
  getDueReminders,
  updateReminder,
  getChatHistory,
  appendChatHistory,
  clearChatHistory,
} from './db.mjs';

const PORT = Number(process.env.PORT || 8080);
const RUNNER_REPO = 'ameenmv/opencode-cloud-runner';
const RUNNER_WORKFLOW = 'opencode-cloud-runner.yml';

function escHtml(s = '') {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getCairoNowInfo() {
  const now = new Date();
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  return {
    utcIso: now.toISOString(),
    cairoLocal: fmt.format(now),
  };
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

let lastGroqError = '';

async function tgApi(token, method, body) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json?.ok === false) {
    console.error(`Telegram API error (${method}, HTTP ${res.status}):`, JSON.stringify(json).slice(0, 300));
  }
  return json;
}

async function ghApi(pat, method, path, body) {
  const res = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${pat}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'ameen-automation-hub',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = {};
  try { json = text ? JSON.parse(text) : {}; } catch {}
  return { ok: res.ok, status: res.status, data: json, raw: text };
}

async function groqChat(apiKey, messages, { jsonMode = false, temperature = 0.2, model = 'openai/gpt-oss-120b' } = {}) {
  if (!apiKey || !String(apiKey).trim()) {
    lastGroqError = 'GROQ_API_KEY is missing in Firestore (hub_config/main)';
    console.error('Groq error:', lastGroqError);
    return '';
  }

  const modelsToTry = model === 'openai/gpt-oss-120b'
    ? ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-20b']
    : [model, 'qwen/qwen3.8-27b'];

  for (const m of modelsToTry) {
    try {
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${String(apiKey).trim()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: m,
          temperature,
          ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
          messages,
        }),
        signal: AbortSignal.timeout(25000),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.choices?.[0]?.message?.content) {
        lastGroqError = '';
        return json.choices[0].message.content;
      }
      const errMsg = json?.error?.message || `HTTP ${res.status}`;
      lastGroqError = `[${m}] HTTP ${res.status}: ${errMsg}`;
      console.error('Groq API error:', lastGroqError);
      // Do not retry other models on auth failure
      if (res.status === 401 || res.status === 403) return '';
    } catch (err) {
      lastGroqError = `[${m}] ${err.message}`;
      console.error('Groq fetch error:', lastGroqError);
    }
  }
  return '';
}

async function transcribeVoice(cfg, fileId) {
  const metaRes = await fetch(
    `https://api.telegram.org/bot${cfg.TELEGRAM_BOT_TOKEN}/getFile?file_id=${encodeURIComponent(fileId)}`
  );
  const meta = await metaRes.json();
  const filePath = meta?.result?.file_path;
  if (!filePath) throw new Error('Failed to resolve Telegram voice file');

  const audioRes = await fetch(
    `https://api.telegram.org/file/bot${cfg.TELEGRAM_BOT_TOKEN}/${filePath}`
  );
  const audioBuf = Buffer.from(await audioRes.arrayBuffer());

  const form = new FormData();
  form.append('model', 'whisper-large-v3-turbo');
  form.append('file', new Blob([audioBuf], { type: 'audio/ogg' }), 'voice.ogg');

  const trRes = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.GROQ_API_KEY}` },
    body: form,
  });
  const trJson = await trRes.json();
  return (trJson.text || '').trim();
}

// === YouTube & Article Content Extraction ===
function extractYouTubeId(urlStr) {
  try {
    const u = new URL(urlStr);
    if (u.hostname.includes('youtu.be')) return u.pathname.slice(1).split('/')[0];
    if (u.pathname.startsWith('/shorts/')) return u.pathname.split('/')[2];
    if (u.pathname.startsWith('/live/')) return u.pathname.split('/')[2];
    return u.searchParams.get('v') || '';
  } catch {
    return '';
  }
}

async function fetchYouTubeContent(urlStr) {
  const videoId = extractYouTubeId(urlStr);
  if (!videoId) throw new Error('Invalid YouTube URL');

  let title = '';
  let transcript = '';
  let description = '';

  try {
    const pageRes = await fetch(`https://www.youtube.com/watch?v=${videoId}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36', 'Accept-Language': 'ar,en;q=0.9' },
      signal: AbortSignal.timeout(15000),
    });
    const html = await pageRes.text();
    const titleMatch = html.match(/<title>(.*?)<\/title>/i);
    if (titleMatch) title = titleMatch[1].replace(/\s*-\s*YouTube\s*$/i, '').trim();

    const descMatch = html.match(/"shortDescription":"((?:\\.|[^"\\])*)"/);
    if (descMatch) {
      try { description = JSON.parse(`"${descMatch[1]}"`); } catch {}
    }

    const capMatch = html.match(/"captionTracks":(\[.*?\])/);
    if (capMatch) {
      const tracks = JSON.parse(capMatch[1]);
      const chosen = tracks.find((t) => t.languageCode === 'ar')
        || tracks.find((t) => t.languageCode === 'en')
        || tracks[0];
      if (chosen?.baseUrl) {
        const capRes = await fetch(chosen.baseUrl, { signal: AbortSignal.timeout(12000) });
        const xml = await capRes.text();
        transcript = xml
          .replace(/<[^>]+>/g, ' ')
          .replace(/&amp;/g, '&')
          .replace(/&#39;/g, "'")
          .replace(/&quot;/g, '"')
          .replace(/\s+/g, ' ')
          .trim();
      }
    }
  } catch {}

  // Fallback via Jina Reader if transcript is empty
  if (!transcript) {
    try {
      const jina = await fetch(`https://r.jina.ai/${urlStr}`, {
        headers: { Accept: 'text/plain' },
        signal: AbortSignal.timeout(15000),
      });
      if (jina.ok) {
        const jinaText = await jina.text();
        if (jinaText.length > description.length) description = jinaText;
      }
    } catch {}
  }

  return {
    kind: 'youtube',
    title: title || `YouTube Video (${videoId})`,
    body: (transcript || description || 'No transcript available.').slice(0, 14000),
  };
}

async function fetchArticleContent(urlStr) {
  let text = '';
  try {
    const jina = await fetch(`https://r.jina.ai/${urlStr}`, {
      headers: { Accept: 'text/plain' },
      signal: AbortSignal.timeout(18000),
    });
    if (jina.ok) text = await jina.text();
  } catch {}

  if (!text || text.length < 120) {
    const res = await fetch(urlStr, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(15000),
    });
    const html = await res.text();
    text = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  const titleLine = text.match(/Title:\s*(.+)/i)?.[1]?.trim() || urlStr;
  return {
    kind: 'article',
    title: titleLine.slice(0, 140),
    body: text.slice(0, 14000),
  };
}

async function summarizeUrlAndSave(cfg, urlStr) {
  const isYt = /youtube\.com|youtu\.be/i.test(urlStr);
  const extracted = isYt ? await fetchYouTubeContent(urlStr) : await fetchArticleContent(urlStr);

  const sys = `You are a sharp Egyptian Arabic summarizer.
Given an article or YouTube video transcript/content, return ONLY valid JSON:
{
  "title": "Short clear title",
  "summary_ar": "Concise Egyptian Arabic summary formatted cleanly with:\n🎯 الفكرة الأساسية (1-2 lines)\n\n⚡ الزتونة في 5 نقط:\n1. ...\n2. ...\n3. ...\n4. ...\n5. ...\n\n✅ خطوات عملية:\n• ...\n• ...",
  "tags": ["tag1", "tag2", "tag3"]
}`;

  const raw = await groqChat(
    cfg.GROQ_API_KEY,
    [
      { role: 'system', content: sys },
      { role: 'user', content: `URL: ${urlStr}\nTitle: ${extracted.title}\n\nContent:\n${extracted.body}` },
    ],
    { jsonMode: true, temperature: 0.2 }
  );

  let parsed = { title: extracted.title, summary_ar: 'مقدرتش ألخص المحتوى ده.', tags: [extracted.kind] };
  try { parsed = JSON.parse(raw); } catch {}

  const note = await saveNote({
    title: parsed.title || extracted.title,
    content: parsed.summary_ar || '',
    tags: [...(parsed.tags || []), extracted.kind, 'summary'],
    category: 'summary',
    url: urlStr,
  });

  return { note, kind: extracted.kind, summaryAr: parsed.summary_ar };
}

// === Unified Personal AI Companion Router ===
async function routeMessage(cfg, chatId, userMsg) {
  const nowInfo = getCairoNowInfo();
  const history = await getChatHistory(chatId, 8);
  const urlMatch = userMsg.match(/https?:\/\/[^\s]+/i);

  const systemPrompt = `You are Ameen's personal AI Companion ("Jarvis") on Telegram — conversational, smart, fast, and warm in Egyptian Arabic (like ChatGPT / Claude).
Current time in Cairo (Africa/Cairo, UTC+2): ${nowInfo.cairoLocal} (UTC ISO: ${nowInfo.utcIso}).

Known GitHub repositories for @ameenmv:
- ameenmv/mohamedserag_ecommerce (Nuxt 4 + NestJS Arabic home-appliance e-commerce)
- ameenmv/opencode-cloud-runner (GitHub Actions headless OpenCode runner)
- ameenmv/opencode-ollama-runner (Ollama GitHub Actions runner)
- ameenmv/new_portfolio (Personal portfolio website)
- ameenmv/saaf-redesign
- ameenmv/mirage-sunwake
- ameenmv/elahwa

Decide the SINGLE best action for the user's message and return ONLY valid JSON:
{
  "action": "save_note" | "set_reminder" | "recall_notes" | "summarize_url" | "code" | "research" | "chat",
  "title": "Short title (for save_note)",
  "content": "Clean note body (for save_note)",
  "tags": ["tag1", "tag2"],
  "category": "idea" | "task" | "link" | "personal" | "work",
  "reminder_text": "What to remind about (for set_reminder)",
  "remind_at_iso": "Exact UTC ISO-8601 timestamp e.g. 2026-12-18T15:00:00.000Z (for set_reminder — remember Cairo is UTC+2!)",
  "display_time_ar": "Friendly Egyptian Arabic time e.g. بكرة الساعة 5 مساءً (for set_reminder)",
  "search_query": "Keywords to search in saved notes (for recall_notes)",
  "url": "URL to summarize (for summarize_url)",
  "target_repo": "ameenmv/repo-name (for code/research)",
  "target_branch": "main",
  "pr_title": "Short English PR title max 65 chars (for code)",
  "prompt": "Actionable English engineering brief for OpenCode (for code/research)",
  "verify_cmd": "Optional build/test command (for code)",
  "reply_ar": "Natural, helpful Egyptian Arabic reply or acknowledgement"
}

Routing rules:
- If the message contains a URL (especially YouTube or an article) and asks to summarize OR just pastes a link by itself -> action="summarize_url" with url="${urlMatch ? urlMatch[0] : ''}".
- If the user asks to remember/remind at a time ("فكرني", "remind me", "نبهني") -> action="set_reminder". Carefully convert Cairo time (UTC+2) to UTC ISO! Example: 5:00 PM Cairo = 15:00 UTC.
- If the user says to save an idea, note, thought, or task ("احفظ", "سجل فكرة", "نوت", "save") -> action="save_note".
- If the user asks about something they previously saved ("إيه الفكرة اللي", "أنا سجلت إيه عن", "فكرني كنت كاتب إيه") -> action="recall_notes".
- If the user asks to edit/fix/add/build code in a repo -> action="code".
- If the user asks to inspect/review a repo -> action="research".
- Otherwise -> action="chat" and give a genuinely helpful, smart, concise Egyptian Arabic response in reply_ar.`;

  const messages = [
    { role: 'system', content: systemPrompt },
    ...history,
    { role: 'user', content: userMsg },
  ];

  const raw = await groqChat(cfg.GROQ_API_KEY, messages, { jsonMode: true, temperature: 0.15 });
  if (!raw) {
    return {
      action: 'chat',
      reply_ar: `⚠️ مشكلة في Groq AI (${lastGroqError || 'رد فاضي'}).\nلو المفتاح محتاج تحديث ابعت: /setgroq gsk_...`,
    };
  }
  try {
    const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    return JSON.parse(cleaned);
  } catch {
    return { action: 'chat', reply_ar: 'حصلت مشكلة صغيرة في الفهم، جرب تبعتها تاني.' };
  }
}

async function answerFromSecondBrain(cfg, userMsg) {
  const notes = await listNotes(40);
  if (!notes.length) {
    return 'العقل التاني لسه فاضي — قولي "احفظ فكرة..." أو ابعتلي أي لينك ألخصه وأحفظهولك!';
  }
  const compact = notes.map((n) => ({
    id: n.id,
    date: (n.created_at || '').slice(0, 10),
    title: n.title,
    tags: n.tags,
    url: n.url || undefined,
    content: (n.content || '').slice(0, 500),
  }));

  const answer = await groqChat(
    cfg.GROQ_API_KEY,
    [
      {
        role: 'system',
        content: 'You are searching the user\'s Second Brain notes. Answer in friendly Egyptian Arabic using ONLY the matching saved notes below. Cite titles, dates, and URLs if present. If nothing matches, say so clearly.',
      },
      {
        role: 'user',
        content: `Question: ${userMsg}\n\nSaved Notes JSON:\n${JSON.stringify(compact).slice(0, 14000)}`,
      },
    ],
    { temperature: 0.2 }
  );
  return answer || 'ملقتش حاجة مطابقة في العقل التاني.';
}

async function runUptimeCheck(cfg, notifyAlways = false) {
  const sites = await listSites();
  if (!sites.length) {
    return { checked: 0, down: [], summary: 'مفيش مواقع متضافة للمراقبة لسه. ابعت `/addsite https://example.com` عشان تضيف موقع.' };
  }
  const down = [];
  const lines = [];
  for (const s of sites) {
    const t0 = Date.now();
    try {
      const r = await fetch(s.url, { signal: AbortSignal.timeout(12000) });
      const ms = Date.now() - t0;
      const ok = r.status < 400;
      await updateSiteStatus(s.id, r.status, ok, ms);
      lines.push(`${ok ? '🟢' : '🔴'} ${s.url} — HTTP ${r.status} (${ms}ms)`);
      if (!ok) down.push(`🔴 ${s.url} — HTTP ${r.status}`);
    } catch (err) {
      const ms = Date.now() - t0;
      await updateSiteStatus(s.id, 0, false, ms);
      lines.push(`🔴 ${s.url} — ERROR (${err.message})`);
      down.push(`🔴 ${s.url} — ${err.message}`);
    }
  }
  if ((down.length > 0 || notifyAlways) && cfg.ALLOWED_TELEGRAM_USER_ID) {
    const text = down.length > 0
      ? `🚨 تنبيه Uptime — فيه مواقع واقعة:\n\n${down.join('\n')}`
      : `🟢 كل المواقع شغالة تمام:\n\n${lines.join('\n')}`;
    await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', {
      chat_id: cfg.ALLOWED_TELEGRAM_USER_ID,
      text,
      disable_web_page_preview: true,
    });
  }
  return { checked: sites.length, down, summary: lines.join('\n') };
}

async function processDueReminders(cfg) {
  const due = await getDueReminders();
  let sentCount = 0;
  for (const rem of due) {
    const targetChat = rem.chat_id || cfg.ALLOWED_TELEGRAM_USER_ID;
    if (!targetChat || !cfg.TELEGRAM_BOT_TOKEN) continue;
    await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', {
      chat_id: targetChat,
      text: `⏰ تذكير دلوقتي!\n\n📌 ${rem.text}\n🕒 الميعاد: ${rem.display_time || rem.remind_at}`,
      reply_markup: {
        inline_keyboard: [[
          { text: '✅ تم', callback_data: `rem_done|${rem.id}` },
          { text: '⏰ أجّل ساعة', callback_data: `rem_1h|${rem.id}` },
          { text: '📅 لبكرة', callback_data: `rem_1d|${rem.id}` },
        ]],
      },
    });
    await updateReminder(rem.id, { status: 'sent' });
    sentCount++;
  }
  return { checked: due.length, sent: sentCount };
}

async function sendDailyBriefing(cfg, chatId) {
  const targetChat = chatId || cfg.ALLOWED_TELEGRAM_USER_ID;
  if (!targetChat) return { ok: false, reason: 'No owner chat_id claimed yet' };

  const [prsRes, runs, reminders] = await Promise.all([
    ghApi(cfg.RUNNER_GH_PAT, 'GET', '/search/issues?q=is:pr+is:open+user:ameenmv&per_page=10'),
    getRecentRuns(4),
    listReminders(10),
  ]);
  const prs = prsRes.data?.items || [];
  const pendingRems = reminders.filter((r) => r.status === 'pending');

  const lines = ['☀️ صباح الفل! ملخص يومك:', ''];
  if (pendingRems.length) {
    lines.push(`⏰ تذكيرات قادمة (${pendingRems.length}):`);
    for (const r of pendingRems.slice(0, 5)) {
      lines.push(`• ${r.text} (${r.display_time})`);
    }
    lines.push('');
  }
  lines.push(`🔀 Open PRs (${prs.length}):`);
  if (!prs.length) {
    lines.push('✅ مفيش PRs مفتوحة حاليًا.');
  } else {
    for (const pr of prs) {
      const repo = (pr.repository_url || '').split('/').slice(-2).join('/');
      lines.push(`• [${repo}] #${pr.number}: ${pr.title}\n  ${pr.html_url}`);
    }
  }
  if (runs.length) {
    lines.push('', `⚡ آخر ${runs.length} تاسكات OpenCode:`);
    for (const r of runs) {
      lines.push(`• [${r.target_repo}] — ${r.status}${r.pr_url ? ' → ' + r.pr_url : ''}`);
    }
  }

  await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', {
    chat_id: targetChat,
    text: lines.join('\n').slice(0, 4000),
    disable_web_page_preview: true,
  });
  return { ok: true, open_prs: prs.length, pending_reminders: pendingRems.length };
}

async function sendDailyTrends(cfg, chatId) {
  const targetChat = chatId || cfg.ALLOWED_TELEGRAM_USER_ID;
  if (!targetChat || !cfg.TELEGRAM_BOT_TOKEN) return { ok: false, reason: 'No owner chat_id' };

  const sources = [];

  // 1) Hacker News Top Stories (live, free)
  try {
    const idsRes = await fetch('https://hacker-news.firebaseio.com/v0/topstories.json', { signal: AbortSignal.timeout(10000) });
    const ids = (await idsRes.json()).slice(0, 12);
    const items = await Promise.all(
      ids.map((id) =>
        fetch(`https://hacker-news.firebaseio.com/v0/item/${id}.json`, { signal: AbortSignal.timeout(8000) })
          .then((r) => r.json())
          .catch(() => null)
      )
    );
    for (const it of items) {
      if (it?.title) {
        sources.push({
          source: 'HackerNews',
          title: it.title,
          score: it.score || 0,
          url: it.url || `https://news.ycombinator.com/item?id=${it.id}`,
        });
      }
    }
  } catch {}

  // 2) GitHub Trending AI & Dev Repos (last 7 days)
  try {
    const since = new Date(Date.now() - 7 * 86400 * 1000).toISOString().slice(0, 10);
    const ghRes = await ghApi(
      cfg.RUNNER_GH_PAT,
      'GET',
      `/search/repositories?q=created:>${since}+stars:>40&sort=stars&order=desc&per_page=8`
    );
    for (const r of ghRes.data?.items || []) {
      sources.push({
        source: 'GitHubTrending',
        title: `${r.full_name} (⭐ ${r.stargazers_count}): ${r.description || ''}`.slice(0, 180),
        url: r.html_url,
      });
    }
  } catch {}

  // 3) Dev.to Top Tech & AI Articles
  try {
    const devRes = await fetch('https://dev.to/api/articles?top=1&per_page=8', { signal: AbortSignal.timeout(10000) });
    const articles = await devRes.json();
    for (const a of Array.isArray(articles) ? articles : []) {
      sources.push({
        source: 'Dev.to',
        title: a.title,
        tags: a.tag_list,
        url: a.url,
      });
    }
  } catch {}

  // 4) Curate personalized Egyptian Arabic digest via Groq
  const todayStr = getCairoNowInfo().cairoLocal.slice(0, 10);
  const sys = `You are Ameen's personal AI & Tech Trend Curator.
Ameen's interests: AI Agents, LLMs, Automation, Full-Stack Dev (Nuxt/Vue/Next/NestJS/Node/TypeScript), Indie Hacking, and Viral Tech Trends.
From the live feed below, pick the TOP 6 most exciting, high-signal items (mix of AI breakthroughs, hot GitHub repos, and viral dev/tech news).
Write a punchy, scannable Egyptian Arabic digest ready for Telegram:
- Header: 🔥 تريندات الـ AI والتك النهاردة (${todayStr})
- 6 numbered items: each with an emoji, bold short title, 1-2 line Egyptian Arabic takeaway ("ليه مهم ليك؟"), and the direct clickable URL.
- End with 1 quick actionable idea Ameen could try or build this week.
Keep total length under 3400 characters. Use ONLY real URLs from the provided feed.`;

  const digest = await groqChat(
    cfg.GROQ_API_KEY,
    [
      { role: 'system', content: sys },
      { role: 'user', content: JSON.stringify(sources).slice(0, 14000) },
    ],
    { temperature: 0.3 }
  );

  const finalMsg = (digest || '⚠️ مقدرتش أجمع التريندات دلوقتي، جرب تاني بعد شوية.').slice(0, 4000);

  await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', {
    chat_id: targetChat,
    text: finalMsg,
    disable_web_page_preview: true,
  });

  // Also archive in Second Brain so past trends are searchable
  await saveNote({
    title: `🔥 AI & Tech Trends (${todayStr})`,
    content: finalMsg,
    tags: ['trends', 'ai', 'tech', 'daily-digest'],
    category: 'trends',
  });

  return { ok: true, sources_scanned: sources.length };
}

async function handleTelegramUpdate(update) {
  const cfg = await getConfigMap();
  if (!cfg.TELEGRAM_BOT_TOKEN) return;

  const isCallback = Boolean(update.callback_query);
  const fromId = String(isCallback ? update.callback_query.from?.id : update.message?.from?.id || '');
  const chatId = String(isCallback ? update.callback_query.message?.chat?.id : update.message?.chat?.id || '');
  if (!fromId || !chatId) return;

  if (!cfg.ALLOWED_TELEGRAM_USER_ID) {
    await setConfig('ALLOWED_TELEGRAM_USER_ID', fromId);
    cfg.ALLOWED_TELEGRAM_USER_ID = fromId;
  }
  if (fromId !== String(cfg.ALLOWED_TELEGRAM_USER_ID)) return;

  // 1) Inline button callbacks (PR Merge/Close + Reminder Done/Snooze)
  if (isCallback) {
    const data = update.callback_query.data || '';
    const parts = data.split('|');
    const action = parts[0];
    let msg = '⚠️ أمر غير معروف.';

    if ((action === 'merge' || action === 'close') && parts[1] && parts[2]) {
      const [, repo, prNum] = parts;
      if (action === 'merge') {
        const res = await ghApi(cfg.RUNNER_GH_PAT, 'PUT', `/repos/${repo}/pulls/${prNum}/merge`, { merge_method: 'squash' });
        msg = res.ok && res.data?.merged
          ? `✅ تم عمل Squash Merge لـ PR #${prNum} في ${repo} بنجاح!`
          : `⚠️ مقدرتش أعمل Merge لـ PR #${prNum}: ${res.data?.message || res.status}`;
      } else {
        const res = await ghApi(cfg.RUNNER_GH_PAT, 'PATCH', `/repos/${repo}/pulls/${prNum}`, { state: 'closed' });
        msg = res.ok ? `🗑️ تم إغلاق PR #${prNum} في ${repo}.` : `❌ فشل إغلاق PR #${prNum}`;
      }
    } else if (action === 'rem_done' && parts[1]) {
      await updateReminder(parts[1], { status: 'done' });
      msg = '✅ تمام، اتقفل التذكير!';
    } else if ((action === 'rem_1h' || action === 'rem_1d') && parts[1]) {
      const deltaMs = action === 'rem_1h' ? 3600 * 1000 : 24 * 3600 * 1000;
      const nextIso = new Date(Date.now() + deltaMs).toISOString();
      await updateReminder(parts[1], {
        status: 'pending',
        remind_at: nextIso,
        display_time: action === 'rem_1h' ? 'بعد ساعة' : 'بكرة نفس الميعاد',
      });
      msg = action === 'rem_1h' ? '⏰ أجّلتهولك ساعة!' : '📅 أجّلتهولك لبكرة نفس الميعاد!';
    }

    await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'answerCallbackQuery', {
      callback_query_id: update.callback_query.id,
      text: msg.slice(0, 180),
    });
    await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', { chat_id: chatId, text: msg });
    return;
  }

  // 2) Text or Voice message
  let userText = (update.message?.text || update.message?.caption || '').trim();
  const voiceFileId = update.message?.voice?.file_id;

  if (voiceFileId) {
    await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendChatAction', { chat_id: chatId, action: 'typing' });
    try {
      userText = await transcribeVoice(cfg, voiceFileId);
    } catch (err) {
      await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', {
        chat_id: chatId,
        text: `❌ مقدرتش أفرّغ الفويس نوت: ${err.message}`,
      });
      return;
    }
  }
  if (!userText) return;

  // Quick slash commands
  if (userText === '/start' || userText === '/help') {
    const welcome = [
      '⚡ أهلاً يا أمين! ده **Personal AI Companion** بتاعك (بذاكرة محادثة + عقل تاني + تذكيرات + ملخصات + برمجة).',
      '',
      '🎙️ اتكلم معايا طبيعي بالمصري (نص أو فويس):',
      '• 🧠 **العقل التاني:** "احفظ فكرة مشروع كذا..." / "إيه الفكرة اللي سجلتها عن كذا؟"',
      '• ⏰ **تذكيرات:** "فكرني بكرة الساعة 5 أكلم العميل"',
      '• 📺 **ملخصات فورية:** ابعت أي لينك YouTube أو مقال → الزتونة في 5 نقط بالمصري + حفظ أوتوماتيك',
      '• 💻 **برمجة Auto-PR:** "ادخل على ريبو new_portfolio عدّل كذا"',
      '• 💬 **دردشة ذكية:** اسأل أي حاجة وهفتكر سياق كلامنا زي ChatGPT/Claude',
      '',
      '🛠️ أوامر سريعة:',
      '/notes — آخر أفكار العقل التاني',
      '/reminders — التذكيرات القادمة',
      '/clear — بدء محادثة جديدة (مسح الذاكرة المؤقتة)',
      '/status — آخر تاسكات OpenCode',
      '/prs — الـ Pull Requests المفتوحة',
      '/uptime · /addsite · /dashboard',
    ].join('\n');
    await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', {
      chat_id: chatId,
      text: welcome,
      disable_web_page_preview: true,
    });
    return;
  }

  if (userText === '/dashboard') {
    await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', {
      chat_id: chatId,
      text: `🖥️ Workspace بتاعك لايف:\nhttps://ameeenmv.cloud.run`,
    });
    return;
  }

  if (userText === '/clear') {
    await clearChatHistory(chatId);
    await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', {
      chat_id: chatId,
      text: '🧹 مسحت ذاكرة المحادثة المؤقتة (أفكار العقل التاني والتذكيرات محفوظة زي ما هي). ابدأ موضوع جديد!',
    });
    return;
  }

  if (userText === '/notes') {
    const notes = await listNotes(8);
    const text = notes.length
      ? '🧠 آخر أفكار وملخصات العقل التاني:\n\n' + notes.map((n, i) =>
          `${i + 1}. **${n.title}**\n   🏷️ ${(n.tags || []).join(', ') || n.category}${n.url ? `\n   🔗 ${n.url}` : ''}`
        ).join('\n\n')
      : '🧠 العقل التاني فاضي لسه — قولي "احفظ فكرة..." أو ابعتلي أي لينك!';
    await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', {
      chat_id: chatId,
      text,
      disable_web_page_preview: true,
    });
    return;
  }

  if (userText === '/reminders') {
    const rems = (await listReminders(15)).filter((r) => r.status === 'pending');
    const text = rems.length
      ? '⏰ التذكيرات القادمة:\n\n' + rems.map((r, i) =>
          `${i + 1}. ${r.text}\n   🕒 ${r.display_time}`
        ).join('\n\n')
      : '⏰ مفيش تذكيرات قادمة حاليًا — قولي "فكرني بكرة الساعة 5..."!';
    await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', { chat_id: chatId, text });
    return;
  }

  if (userText === '/status') {
    const runs = await getRecentRuns(5);
    const text = runs.length
      ? '⚡ آخر 5 تاسكات OpenCode:\n\n' + runs.map((r) =>
          `#${r.id} [${r.target_repo}] (${r.mode}) — ${r.status}${r.pr_url ? '\n🔗 ' + r.pr_url : ''}`
        ).join('\n\n')
      : 'مفيش تاسكات كودينج اتنفذت لسه.';
    await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', {
      chat_id: chatId,
      text,
      disable_web_page_preview: true,
    });
    return;
  }

  if (userText === '/prs') {
    await sendDailyBriefing(cfg, chatId);
    return;
  }

  if (userText === '/trends') {
    await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', {
      chat_id: chatId,
      text: '🔥 ثواني بجمعلك أحدث تريندات الـ AI والتك والـ GitHub Trending النهاردة...',
    });
    await sendDailyTrends(cfg, chatId);
    return;
  }

  if (userText === '/uptime') {
    const res = await runUptimeCheck(cfg, false);
    await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', {
      chat_id: chatId,
      text: res.summary,
      disable_web_page_preview: true,
    });
    return;
  }

  if (userText.startsWith('/addsite ')) {
    const rawUrl = userText.slice(9).trim();
    if (!/^https?:\/\/.+/.test(rawUrl)) {
      await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', {
        chat_id: chatId,
        text: 'ابعت رابط صحيح بيبدأ بـ https:// — مثال: /addsite https://example.com',
      });
      return;
    }
    await addSite(rawUrl);
    await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', {
      chat_id: chatId,
      text: `✅ ضفت ${rawUrl} لقائمة مراقبة الـ Uptime.`,
    });
    return;
  }

  if (userText === '/diag') {
    const groqOk = await groqChat(cfg.GROQ_API_KEY, [{ role: 'user', content: 'Reply with OK' }], { temperature: 0 });
    const lines = [
      '🩺 تشخيص البوت:',
      `• Telegram Token: ${cfg.TELEGRAM_BOT_TOKEN ? '✅' : '❌'}`,
      `• Owner Lock: ${cfg.ALLOWED_TELEGRAM_USER_ID ? '🔒 Locked' : '⚠️ Unlocked'}`,
      `• Groq API: ${groqOk ? '✅ شغال تمام' : `❌ ${lastGroqError || 'فشل'}`}`,
      `• GitHub PAT: ${cfg.RUNNER_GH_PAT ? '✅ موجود' : '❌ ناقص'}`,
    ];
    await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', { chat_id: chatId, text: lines.join('\n') });
    return;
  }

  if (userText.startsWith('/setgroq ')) {
    const newKey = userText.slice(9).trim();
    if (update.message?.message_id) {
      await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'deleteMessage', { chat_id: chatId, message_id: update.message.message_id });
    }
    if (!newKey.startsWith('gsk_')) {
      await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', { chat_id: chatId, text: '❌ مفتاح Groq لازم يبدأ بـ gsk_' });
      return;
    }
    const testReply = await groqChat(newKey, [{ role: 'user', content: 'Say OK' }], { temperature: 0 });
    if (!testReply) {
      await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', {
        chat_id: chatId,
        text: `❌ المفتاح الجديد مشتغلش (${lastGroqError || 'error'}).`,
      });
      return;
    }
    await setConfig('GROQ_API_KEY', newKey);
    await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', {
      chat_id: chatId,
      text: '✅ تم تحديث GROQ_API_KEY بنجاح واختباره لايف! (ومسحت رسالتك عشان الأمان). جرب تكلمني دلوقتي!',
    });
    return;
  }

  // 3) Unified AI Companion Routing
  await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendChatAction', { chat_id: chatId, action: 'typing' });
  const plan = await routeMessage(cfg, chatId, userText);

  if (plan.action === 'summarize_url' && plan.url) {
    await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', {
      chat_id: chatId,
      text: '⏳ ثواني بسحب المحتوى وأطلعلك الزتونة بالمصري...',
    });
    try {
      const { note, summaryAr } = await summarizeUrlAndSave(cfg, plan.url);
      const reply = `${summaryAr}\n\n🧠 اتحفظت أوتوماتيك في العقل التاني (🏷️ ${(note.tags || []).join(', ')})`;
      await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', {
        chat_id: chatId,
        text: reply.slice(0, 4000),
        disable_web_page_preview: true,
      });
      await appendChatHistory(chatId, userText, reply);
    } catch (err) {
      await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', {
        chat_id: chatId,
        text: `❌ مقدرتش أقرأ اللينك ده (${err.message}). جرب لينك تاني مفتوح.`,
      });
    }
    return;
  }

  if (plan.action === 'save_note') {
    const note = await saveNote({
      title: plan.title || userText.slice(0, 60),
      content: plan.content || userText,
      tags: plan.tags || [],
      category: plan.category || 'idea',
      url: plan.url || '',
    });
    const reply = `🧠 اتحفظت في العقل التاني!\n\n📌 ${note.title}\n🏷️ ${(note.tags || []).join(', ') || note.category}`;
    await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', { chat_id: chatId, text: reply });
    await appendChatHistory(chatId, userText, reply);
    return;
  }

  if (plan.action === 'set_reminder' && plan.remind_at_iso) {
    const rem = await createReminder({
      chatId,
      text: plan.reminder_text || userText,
      remindAtIso: plan.remind_at_iso,
      displayTime: plan.display_time_ar || plan.remind_at_iso,
    });
    const reply = `⏰ تمام! سجّلتلك التذكير:\n\n📌 ${rem.text}\n🕒 الميعاد: ${rem.display_time}`;
    await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', { chat_id: chatId, text: reply });
    await appendChatHistory(chatId, userText, reply);
    return;
  }

  if (plan.action === 'recall_notes') {
    const answer = await answerFromSecondBrain(cfg, userText);
    await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', {
      chat_id: chatId,
      text: `🧠 من العقل التاني:\n\n${answer}`.slice(0, 4000),
      disable_web_page_preview: true,
    });
    await appendChatHistory(chatId, userText, answer);
    return;
  }

  if ((plan.action === 'code' || plan.action === 'research') && plan.target_repo) {
    const isResearch = plan.action === 'research';
    const runRecordId = await createRun({
      chatId,
      targetRepo: plan.target_repo,
      targetBranch: plan.target_branch || 'main',
      mode: isResearch ? 'research' : 'implement',
      prompt: plan.prompt || userText,
      originalText: userText,
    });

    const options = {};
    if (plan.verify_cmd) options.verify_cmd = plan.verify_cmd;

    const callbackUrl = `${(cfg.PUBLIC_URL || 'https://ameeenmv.cloud.run').replace(/\/$/, '')}/webhook/opencode-callback`;
    const dispatchRes = await ghApi(
      cfg.RUNNER_GH_PAT,
      'POST',
      `/repos/${RUNNER_REPO}/actions/workflows/${RUNNER_WORKFLOW}/dispatches`,
      {
        ref: 'main',
        inputs: {
          target_repo: plan.target_repo,
          target_branch: plan.target_branch || 'main',
          prompt: plan.prompt || userText,
          model: 'auto',
          mode: isResearch ? 'research' : 'implement',
          read_only: isResearch,
          create_pr: !isResearch,
          pr_title: plan.pr_title || '',
          webhook_url: callbackUrl,
          webhook_secret: cfg.RUNNER_WEBHOOK_SECRET || '',
          options_json: Object.keys(options).length ? JSON.stringify(options) : '',
          meta_json: JSON.stringify({ chat_id: chatId, run_record_id: runRecordId }),
        },
      }
    );

    if (!dispatchRes.ok) {
      await updateRunById(runRecordId, { status: 'dispatch_failed' });
      await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', {
        chat_id: chatId,
        text: `❌ فشل تشغيل الرانر (HTTP ${dispatchRes.status}): ${dispatchRes.data?.message || dispatchRes.raw.slice(0, 200)}`,
      });
      return;
    }

    const ack = [
      `⚡ ${plan.reply_ar || 'بدأت التنفيذ على السحابة!'}`,
      '',
      `📦 Repo: ${plan.target_repo} (${plan.target_branch || 'main'})`,
      `🎯 Mode: ${isResearch ? 'research (read-only)' : 'implement + Auto-PR'}`,
      voiceFileId ? `🎙️ سمعتك: "${userText.slice(0, 140)}"` : '',
      `🆔 Task #${runRecordId} — هبعتلك النتيجة أول ما يخلص.`,
    ].filter(Boolean).join('\n');

    await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', { chat_id: chatId, text: ack });
    await appendChatHistory(chatId, userText, ack);
    return;
  }

  // Default: smart multi-turn ChatGPT / Claude-style reply
  const chatReply = plan.reply_ar || 'معاك! قولي عايز نعمل إيه؟';
  await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', {
    chat_id: chatId,
    text: chatReply.slice(0, 4000),
    disable_web_page_preview: true,
  });
  await appendChatHistory(chatId, userText, chatReply);
}

async function handleRunnerCallback(req, res) {
  const cfg = await getConfigMap();
  const receivedSecret = req.headers['x-runner-secret'] || '';
  if (cfg.RUNNER_WEBHOOK_SECRET && receivedSecret !== cfg.RUNNER_WEBHOOK_SECRET) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Unauthorized' }));
    return;
  }

  const body = await readJsonBody(req);
  const runRecordId = body.meta?.run_record_id;
  const chatId = String(body.meta?.chat_id || cfg.ALLOWED_TELEGRAM_USER_ID || '');

  await updateRunById(runRecordId, {
    status: body.pr_url ? 'pr_opened' : (body.status || 'completed'),
    model: body.model || '',
    verify_status: body.verify_status || 'skipped',
    pr_url: body.pr_url || '',
    pr_number: body.pr_number || null,
    run_url: body.run_url || '',
    summary: (body.summary || '').slice(0, 3000),
  });

  if (chatId && cfg.TELEGRAM_BOT_TOKEN) {
    const statusIcon = body.pr_url ? '🚀' : (body.status === 'success' ? '✅' : '⚠️');
    const verifyBadge = body.verify_status === 'pass'
      ? '✅ PASS'
      : (body.verify_status === 'fail' ? '❌ FAIL' : '⏭️ skipped');
    const filesText = Array.isArray(body.changed_files) && body.changed_files.length
      ? `\n📁 Files (${body.changed_files.length}):\n${body.changed_files.slice(0, 8).join('\n')}`
      : '';

    const lines = [
      `${statusIcon} OpenCode Task${runRecordId ? ` #${runRecordId}` : ''} Finished`,
      `📦 Repo: ${body.target_repo} (${body.target_branch})`,
      `🤖 Model: ${body.model || 'auto'}`,
      `🧪 Verify: ${verifyBadge}`,
      body.pr_url ? `🔀 PR #${body.pr_number}: ${body.pr_url}` : (body.pr_error ? `ℹ️ PR: ${body.pr_error}` : ''),
      filesText,
      '',
      '📝 Summary:',
      (body.summary || 'No summary returned.').slice(0, 1400),
    ].filter((l) => l !== '');

    const keyboard = [];
    if (body.pr_url && body.pr_number) {
      keyboard.push([
        { text: '🔗 Open PR', url: body.pr_url },
        { text: '✅ Merge PR', callback_data: `merge|${body.target_repo}|${body.pr_number}` },
        { text: '🗑️ Close', callback_data: `close|${body.target_repo}|${body.pr_number}` },
      ]);
    }
    if (body.run_url) {
      keyboard.push([{ text: '📋 View GitHub Actions Run', url: body.run_url }]);
    }

    await tgApi(cfg.TELEGRAM_BOT_TOKEN, 'sendMessage', {
      chat_id: chatId,
      text: lines.join('\n').slice(0, 4000),
      reply_markup: keyboard.length ? { inline_keyboard: keyboard } : undefined,
      disable_web_page_preview: true,
    });
  }

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: true }));
}

async function renderDashboard(res) {
  const [cfg, runs, sites, notes, reminders] = await Promise.all([
    getConfigMap(),
    getRecentRuns(12),
    listSites(),
    listNotes(20),
    listReminders(20),
  ]);

  const pendingRems = reminders.filter((r) => r.status === 'pending');

  const notesHtml = notes.length
    ? notes.map((n) => `
      <div class="note-card">
        <div class="note-top">
          <strong>${escHtml(n.title)}</strong>
          <span class="date">${escHtml((n.created_at || '').slice(0, 10))}</span>
        </div>
        <p class="note-body">${escHtml((n.content || '').slice(0, 280))}${(n.content || '').length > 280 ? '…' : ''}</p>
        <div class="tags">
          ${(n.tags || []).map((t) => `<span class="tag">#${escHtml(t)}</span>`).join('')}
          ${n.url ? `<a class="tag link" href="${escHtml(n.url)}" target="_blank">🔗 Source</a>` : ''}
        </div>
      </div>`).join('')
    : '<div class="muted">No notes yet — tell @ameeen_mvbot "احفظ فكرة..." or paste any YouTube/article link!</div>';

  const remsHtml = pendingRems.length
    ? pendingRems.map((r) => `
      <div class="rem-row">
        <div><strong>${escHtml(r.text)}</strong><div class="date">🕒 ${escHtml(r.display_time)}</div></div>
        <span class="badge">pending</span>
      </div>`).join('')
    : '<div class="muted">No upcoming reminders — tell @ameeen_mvbot "فكرني بكرة الساعة 5..."</div>';

  const runsRows = runs.length
    ? runs.map((r) => `
      <tr>
        <td><code>${escHtml(r.target_repo)}</code></td>
        <td><span class="badge">${escHtml(r.mode)}</span></td>
        <td><span class="badge ${r.status === 'pr_opened' || r.status === 'success' ? 'ok' : ''}">${escHtml(r.status)}</span></td>
        <td>${escHtml(r.model || '—')}</td>
        <td>${r.pr_url ? `<a href="${escHtml(r.pr_url)}" target="_blank">PR #${r.pr_number}</a>` : (r.run_url ? `<a href="${escHtml(r.run_url)}" target="_blank">Logs</a>` : '—')}</td>
      </tr>`).join('')
    : '<tr><td colspan="5" class="muted">No OpenCode tasks yet</td></tr>';

  const sitesRows = sites.length
    ? sites.map((s) => `
      <tr>
        <td><a href="${escHtml(s.url)}" target="_blank">${escHtml(s.url)}</a></td>
        <td><span class="badge ${s.last_ok ? 'ok' : 'err'}">${s.last_ok ? 'UP' : 'DOWN'} (${s.last_status ?? '—'})</span></td>
        <td>${s.last_latency_ms ? `${s.last_latency_ms}ms` : '—'}</td>
      </tr>`).join('')
    : '<tr><td colspan="3" class="muted">No sites yet — use /addsite https://... in Telegram</td></tr>';

  const googleClientId = cfg.GOOGLE_CLIENT_ID || '';

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>✦ Ameen AI Companion Workspace</title>
<script src="https://accounts.google.com/gsi/client" async defer></script>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: 'Inter', ui-sans-serif, system-ui, -apple-system, sans-serif; background: radial-gradient(circle at 20% 0%, #171c2e 0%, #090c14 55%); color: #e5e7eb; min-height: 100vh; }
  .wrap { max-width: 1040px; margin: 0 auto; padding: 36px 20px 60px; }
  .hero { display: flex; justify-content: space-between; align-items: flex-end; flex-wrap: wrap; gap: 14px; margin-bottom: 28px; }
  h1 { font-size: 1.75rem; margin: 0; letter-spacing: -0.02em; }
  .sub { color: #94a3b8; margin: 6px 0 0; font-size: 0.92rem; }
  .pill { background: rgba(16,185,129,0.12); border: 1px solid rgba(16,185,129,0.35); color: #6ee7b7; padding: 6px 12px; border-radius: 999px; font-size: 0.8rem; font-weight: 600; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; margin-bottom: 24px; }
  .card { background: rgba(17,24,39,0.75); backdrop-filter: blur(12px); border: 1px solid rgba(255,255,255,0.08); border-radius: 16px; padding: 16px 18px; }
  .k { font-size: 0.72rem; text-transform: uppercase; letter-spacing: .07em; color: #94a3b8; }
  .v { font-size: 1.35rem; font-weight: 700; margin-top: 6px; }
  .tabs { display: flex; gap: 8px; margin-bottom: 16px; flex-wrap: wrap; }
  .tab { background: rgba(30,41,59,0.6); border: 1px solid rgba(255,255,255,0.08); color: #cbd5e1; padding: 8px 16px; border-radius: 999px; cursor: pointer; font-size: 0.88rem; font-weight: 600; transition: all .15s; }
  .tab.active, .tab:hover { background: #6366f1; border-color: #818cf8; color: #fff; }
  .panel { display: none; background: rgba(17,24,39,0.78); backdrop-filter: blur(12px); border: 1px solid rgba(255,255,255,0.08); border-radius: 18px; padding: 20px; overflow-x: auto; }
  .panel.active { display: block; }
  .notes-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 12px; }
  .note-card { background: rgba(30,41,59,0.45); border: 1px solid rgba(255,255,255,0.07); border-radius: 14px; padding: 14px; }
  .note-top { display: flex; justify-content: space-between; gap: 8px; align-items: baseline; }
  .date { font-size: 0.75rem; color: #94a3b8; }
  .note-body { font-size: 0.86rem; color: #cbd5e1; white-space: pre-line; line-height: 1.45; margin: 8px 0 10px; }
  .tags { display: flex; flex-wrap: wrap; gap: 6px; }
  .tag { font-size: 0.74rem; background: rgba(99,102,241,0.16); color: #a5b4fc; padding: 2px 8px; border-radius: 999px; }
  .tag.link { background: rgba(59,130,246,0.16); color: #93c5fd; text-decoration: none; }
  .rem-row { display: flex; justify-content: space-between; align-items: center; padding: 12px 0; border-bottom: 1px solid rgba(255,255,255,0.06); }
  .rem-row:last-child { border-bottom: none; }
  table { width: 100%; border-collapse: collapse; font-size: 0.88rem; }
  th, td { text-align: left; padding: 10px 8px; border-bottom: 1px solid rgba(255,255,255,0.06); }
  th { color: #94a3b8; font-weight: 600; font-size: 0.78rem; }
  .badge { display: inline-block; padding: 2px 9px; border-radius: 999px; background: #1e293b; color: #cbd5e1; font-size: 0.76rem; }
  .badge.ok { background: #064e3b; color: #6ee7b7; }
  .badge.err { background: #7f1d1d; color: #fca5a5; }
  a { color: #60a5fa; text-decoration: none; }
  code { background: #1e293b; padding: 2px 6px; border-radius: 6px; font-size: 0.84em; }
  .muted { color: #64748b; text-align: center; padding: 24px; }
  .gsi-material-button { display: inline-flex; align-items: center; gap: 10px; border-radius: 8px; border: 1px solid #525252; background: #171717; padding: 10px 16px; font-size: 0.9rem; font-weight: 500; color: #fff; cursor: pointer; }
  .gsi-material-button:hover { background: #262626; }
  .btn { background: #4f46e5; color: #fff; border: none; border-radius: 8px; padding: 8px 14px; font-size: 0.85rem; font-weight: 600; cursor: pointer; }
  .btn.sec { background: #1e293b; color: #e2e8f0; border: 1px solid rgba(255,255,255,0.1); }
  .btn:hover { opacity: 0.9; }
  .ws-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 16px; margin-top: 16px; }
  .ws-box { background: rgba(30,41,59,0.45); border: 1px solid rgba(255,255,255,0.08); border-radius: 14px; padding: 16px; }
  .ws-box h3 { margin: 0 0 10px; font-size: 1rem; }
  input, textarea { width: 100%; background: #0f172a; border: 1px solid #334155; color: #f8fafc; border-radius: 8px; padding: 8px 10px; font-size: 0.88rem; margin-bottom: 8px; font-family: inherit; }
  .alert { background: rgba(239,68,68,0.15); border: 1px solid rgba(239,68,68,0.4); color: #fca5a5; padding: 10px 14px; border-radius: 10px; margin-bottom: 12px; display: none; }
  .modal-bg { position: fixed; inset: 0; background: rgba(0,0,0,0.7); display: none; align-items: center; justify-content: center; z-index: 999; padding: 16px; }
  .modal { background: #111827; border: 1px solid #334155; border-radius: 16px; padding: 20px; max-width: 440px; width: 100%; }
  .modal h3 { margin: 0 0 8px; }
  .modal-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 16px; }
</style>
</head>
<body>
  <div class="wrap">
    <div class="hero">
      <div>
        <h1>✦ Ameen Personal AI Companion</h1>
        <p class="sub">Second Brain · Smart Reminders · YouTube/Article Summarizer · Gmail &amp; Calendar · OpenCode Auto-PR</p>
      </div>
      <div class="pill">● @ameeen_mvbot Online ${cfg.ALLOWED_TELEGRAM_USER_ID ? '· 🔒 Locked' : '· Send /start'}</div>
    </div>

    <div class="grid">
      <div class="card"><div class="k">Second Brain</div><div class="v">🧠 ${notes.length}</div></div>
      <div class="card"><div class="k">Pending Reminders</div><div class="v">⏰ ${pendingRems.length}</div></div>
      <div class="card"><div class="k">OpenCode Runs</div><div class="v">⚡ ${runs.length}</div></div>
      <div class="card"><div class="k">Monitored Sites</div><div class="v">🟢 ${sites.length}</div></div>
    </div>

    <div class="tabs">
      <button class="tab active" onclick="showTab('brain', this)">🧠 Second Brain (${notes.length})</button>
      <button class="tab" onclick="showTab('google', this)">📧 Gmail &amp; Calendar</button>
      <button class="tab" onclick="showTab('reminders', this)">⏰ Reminders (${pendingRems.length})</button>
      <button class="tab" onclick="showTab('runs', this)">⚡ OpenCode Runs (${runs.length})</button>
      <button class="tab" onclick="showTab('uptime', this)">🟢 Uptime (${sites.length})</button>
    </div>

    <div id="tab-brain" class="panel active"><div class="notes-grid">${notesHtml}</div></div>

    <div id="tab-google" class="panel">
      <div id="ws-alert" role="alert" class="alert"></div>
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <button type="button" id="btn-gsi-auth" class="gsi-material-button" onclick="authorizeWorkspace()">
            <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="20" height="20" aria-hidden="true">
              <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
              <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
              <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
              <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l7.98 6.19C6.51 42.62 14.62 48 24 48z" />
            </svg>
            <span>Authorize Google Workspace</span>
          </button>
          <button type="button" id="btn-ws-refresh" class="btn sec" style="display:none" onclick="loadWorkspaceData()">↻ Refresh</button>
          <button type="button" id="btn-ws-summary" class="btn" style="display:none" onclick="summarizeInboxWithAI()">✨ AI Inbox Summary</button>
          <button type="button" id="btn-ws-signout" class="btn sec" style="display:none" onclick="signOutWorkspace()">Sign Out</button>
        </div>
        <div id="ws-client-box" style="display:${googleClientId ? 'none' : 'flex'};gap:8px;align-items:center;flex-wrap:wrap;width:100%;">
          <input id="input-client-id" placeholder="Paste Google OAuth Web Client ID (*.apps.googleusercontent.com)" style="flex:1;min-width:240px;margin:0;" />
          <button type="button" class="btn" onclick="saveClientId()">Save Client ID</button>
          <a href="https://console.cloud.google.com/auth/clients?project=prismatic-form-qf900&utm_source=antigravity" target="_blank" style="font-size:0.82rem;">Find Client ID ↗</a>
        </div>
      </div>

      <div id="ai-email-summary" class="note-card" style="display:none;margin-top:14px;white-space:pre-line;"></div>

      <div class="ws-grid">
        <div class="ws-box">
          <h3>📧 Unread Gmail Inbox</h3>
          <div id="gmail-list" class="muted">Click "Authorize Google Workspace" to view unread emails.</div>
          <hr style="border:none;border-top:1px solid rgba(255,255,255,0.08);margin:14px 0;">
          <h4 style="margin:0 0 8px;font-size:0.9rem;">Quick Send Email</h4>
          <input id="mail-to" placeholder="To (email@example.com)" />
          <input id="mail-subject" placeholder="Subject" />
          <textarea id="mail-body" rows="3" placeholder="Message body..."></textarea>
          <button type="button" class="btn" onclick="confirmSendEmail()">Send Email</button>
        </div>
        <div class="ws-box">
          <h3>📅 Upcoming Google Calendar</h3>
          <div id="cal-list" class="muted">Click "Authorize Google Workspace" to view upcoming events.</div>
          <hr style="border:none;border-top:1px solid rgba(255,255,255,0.08);margin:14px 0;">
          <h4 style="margin:0 0 8px;font-size:0.9rem;">Quick Add Event</h4>
          <input id="ev-title" placeholder="Event title" />
          <input id="ev-start" type="datetime-local" />
          <button type="button" class="btn" onclick="confirmCreateEvent()">Add to Calendar</button>
        </div>
      </div>
    </div>

    <div id="tab-reminders" class="panel">${remsHtml}</div>
    <div id="tab-runs" class="panel">
      <table>
        <thead><tr><th>Repository</th><th>Mode</th><th>Status</th><th>Model</th><th>Link</th></tr></thead>
        <tbody>${runsRows}</tbody>
      </table>
    </div>
    <div id="tab-uptime" class="panel">
      <table>
        <thead><tr><th>URL</th><th>Status</th><th>Latency</th></tr></thead>
        <tbody>${sitesRows}</tbody>
      </table>
    </div>
  </div>

  <div id="confirm-modal-bg" class="modal-bg">
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
      <h3 id="modal-title">Confirm Action</h3>
      <p id="modal-desc" style="color:#cbd5e1;font-size:0.9rem;white-space:pre-line;"></p>
      <div class="modal-actions">
        <button type="button" class="btn sec" onclick="closeConfirmModal()">Cancel</button>
        <button type="button" id="modal-confirm-btn" class="btn">Confirm</button>
      </div>
    </div>
  </div>

  <script>
    function showTab(id, btn) {
      document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
      document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
      document.getElementById('tab-' + id).classList.add('active');
      btn.classList.add('active');
    }

    // === Client-Side GSI Token Manager (In-Memory Only) ===
    let GOOGLE_CLIENT_ID = ${JSON.stringify(googleClientId)};
    const SCOPES = [
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/gmail.compose',
      'https://www.googleapis.com/auth/gmail.send',
      'https://www.googleapis.com/auth/calendar.events'
    ];
    let tokenClient = null;
    let cachedAccessToken = null;
    let tokenExpiryTime = null;
    let lastEmails = [];
    let pendingModalAction = null;

    function showWsAlert(msg) {
      const el = document.getElementById('ws-alert');
      el.textContent = msg;
      el.style.display = msg ? 'block' : 'none';
    }
    function clearAccessToken() {
      cachedAccessToken = null;
      tokenExpiryTime = null;
      document.getElementById('btn-ws-refresh').style.display = 'none';
      document.getElementById('btn-ws-summary').style.display = 'none';
      document.getElementById('btn-ws-signout').style.display = 'none';
    }
    function signOutWorkspace() {
      const tok = cachedAccessToken;
      clearAccessToken();
      if (tok && window.google?.accounts?.oauth2) window.google.accounts.oauth2.revoke(tok, () => {});
      document.getElementById('gmail-list').innerHTML = '<div class="muted">Signed out.</div>';
      document.getElementById('cal-list').innerHTML = '<div class="muted">Signed out.</div>';
    }
    async function saveClientId() {
      const val = document.getElementById('input-client-id').value.trim();
      if (!val.endsWith('.apps.googleusercontent.com')) {
        return showWsAlert('Please paste a valid Google OAuth Web Client ID ending in .apps.googleusercontent.com');
      }
      const r = await fetch('/api/google-client-id', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId: val })
      });
      if (!r.ok) return showWsAlert('Failed to save Client ID');
      GOOGLE_CLIENT_ID = val;
      tokenClient = null;
      document.getElementById('ws-client-box').style.display = 'none';
      showWsAlert('');
    }
    function getAccessToken() {
      return new Promise((resolve, reject) => {
        if (cachedAccessToken && tokenExpiryTime && Date.now() < tokenExpiryTime) return resolve(cachedAccessToken);
        if (!GOOGLE_CLIENT_ID) return reject(new Error('Please save your Google OAuth Web Client ID first (click "Find Client ID").'));
        if (!window.google?.accounts?.oauth2) return reject(new Error('Google Identity Services script is still loading — try again in 2 seconds.'));
        tokenClient = window.google.accounts.oauth2.initTokenClient({
          client_id: GOOGLE_CLIENT_ID,
          scope: SCOPES.join(' '),
          callback: (res) => {
            if (res.error) return reject(new Error(res.error_description || res.error));
            if (!res.access_token) return reject(new Error('No access token returned.'));
            cachedAccessToken = res.access_token;
            tokenExpiryTime = Date.now() + ((res.expires_in || 3599) - 300) * 1000;
            document.getElementById('btn-ws-refresh').style.display = 'inline-block';
            document.getElementById('btn-ws-summary').style.display = 'inline-block';
            document.getElementById('btn-ws-signout').style.display = 'inline-block';
            resolve(cachedAccessToken);
          },
          error_callback: (err) => reject(new Error(err.message || err.type || 'popup_closed'))
        });
        tokenClient.requestAccessToken({});
      });
    }
    async function fetchWorkspaceApi(url, init = {}) {
      const tok = await getAccessToken();
      const headers = new Headers(init.headers || {});
      headers.set('Authorization', 'Bearer ' + tok);
      if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
      const res = await fetch(url, { ...init, headers });
      if (res.status === 401) {
        clearAccessToken();
        throw new Error('401 Unauthorized: Session expired. Please authorize again.');
      }
      if (!res.ok) throw new Error('Workspace API error (' + res.status + ')');
      return res.status === 204 ? undefined : res.json();
    }
    async function authorizeWorkspace() {
      showWsAlert('');
      try {
        await getAccessToken();
        await loadWorkspaceData();
      } catch (e) {
        showWsAlert(e.message);
      }
    }
    async function loadWorkspaceData() {
      showWsAlert('');
      const gmailEl = document.getElementById('gmail-list');
      const calEl = document.getElementById('cal-list');
      gmailEl.innerHTML = '<div class="muted">Loading unread emails...</div>';
      calEl.innerHTML = '<div class="muted">Loading upcoming events...</div>';
      try {
        const list = await fetchWorkspaceApi('https://gmail.googleapis.com/gmail/v1/users/me/messages?q=is:unread&maxResults=6');
        const msgs = list.messages || [];
        if (!msgs.length) {
          lastEmails = [];
          gmailEl.innerHTML = '<div class="muted">🎉 Inbox Zero — no unread emails!</div>';
        } else {
          const details = await Promise.all(msgs.map(m =>
            fetchWorkspaceApi('https://gmail.googleapis.com/gmail/v1/users/me/messages/' + m.id + '?format=metadata&metadataHeaders=From&metadataHeaders=Subject')
          ));
          lastEmails = details.map(d => {
            const h = (name) => (d.payload?.headers || []).find(x => x.name === name)?.value || '';
            return { from: h('From'), subject: h('Subject') || '(no subject)', snippet: d.snippet || '' };
          });
          gmailEl.innerHTML = lastEmails.map(e =>
            '<div class="rem-row"><div><strong>' + e.subject.replace(/</g,'&lt;') + '</strong><div class="date">' + e.from.replace(/</g,'&lt;') + '</div></div></div>'
          ).join('');
        }
        const nowIso = encodeURIComponent(new Date().toISOString());
        const cal = await fetchWorkspaceApi('https://www.googleapis.com/calendar/v3/calendars/primary/events?singleEvents=true&orderBy=startTime&timeMin=' + nowIso + '&maxResults=6');
        const evs = cal.items || [];
        calEl.innerHTML = evs.length
          ? evs.map(ev => '<div class="rem-row"><div><strong>' + (ev.summary || '(Untitled)').replace(/</g,'&lt;') + '</strong><div class="date">🕒 ' + (ev.start?.dateTime || ev.start?.date || '') + '</div></div></div>').join('')
          : '<div class="muted">No upcoming events.</div>';
      } catch (e) {
        showWsAlert(e.message);
      }
    }
    async function summarizeInboxWithAI() {
      if (!lastEmails.length) return showWsAlert('No unread emails loaded to summarize.');
      const box = document.getElementById('ai-email-summary');
      box.style.display = 'block';
      box.textContent = '✨ Summarizing your unread inbox in Egyptian Arabic...';
      const r = await fetch('/api/ai/summarize-emails', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ emails: lastEmails })
      });
      const d = await r.json();
      box.textContent = d.summary || 'Could not summarize.';
    }
    function openConfirmModal(title, desc, onConfirm) {
      document.getElementById('modal-title').textContent = title;
      document.getElementById('modal-desc').textContent = desc;
      pendingModalAction = onConfirm;
      document.getElementById('confirm-modal-bg').style.display = 'flex';
    }
    function closeConfirmModal() {
      document.getElementById('confirm-modal-bg').style.display = 'none';
      pendingModalAction = null;
    }
    document.getElementById('modal-confirm-btn').onclick = async () => {
      const fn = pendingModalAction;
      closeConfirmModal();
      if (fn) {
        try { await fn(); } catch (e) { showWsAlert(e.message); }
      }
    };
    function confirmSendEmail() {
      const to = document.getElementById('mail-to').value.trim();
      const subject = document.getElementById('mail-subject').value.trim();
      const bodyText = document.getElementById('mail-body').value.trim();
      if (!to || !subject) return showWsAlert('Enter recipient email and subject first.');
      openConfirmModal('Confirm Send Email', 'Action: Send 1 Gmail message\nTo: ' + to + '\nSubject: ' + subject, async () => {
        const mime = ['To: ' + to, 'Subject: ' + subject, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset="UTF-8"', '', bodyText].join('\r\n');
        let bin = '';
        for (const b of new TextEncoder().encode(mime)) bin += String.fromCharCode(b);
        const raw = btoa(bin).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
        await fetchWorkspaceApi('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
          method: 'POST',
          body: JSON.stringify({ raw })
        });
        document.getElementById('mail-to').value = '';
        document.getElementById('mail-subject').value = '';
        document.getElementById('mail-body').value = '';
        showWsAlert('');
        alert('✅ Email sent!');
      });
    }
    function confirmCreateEvent() {
      const title = document.getElementById('ev-title').value.trim();
      const startVal = document.getElementById('ev-start').value;
      if (!title || !startVal) return showWsAlert('Enter event title and start date/time.');
      const startIso = new Date(startVal).toISOString();
      const endIso = new Date(new Date(startVal).getTime() + 3600 * 1000).toISOString();
      openConfirmModal('Confirm Calendar Event', 'Action: Create 1 Google Calendar event\nTitle: ' + title + '\nStart: ' + startVal, async () => {
        await fetchWorkspaceApi('https://www.googleapis.com/calendar/v3/calendars/primary/events', {
          method: 'POST',
          body: JSON.stringify({ summary: title, start: { dateTime: startIso }, end: { dateTime: endIso } })
        });
        document.getElementById('ev-title').value = '';
        await loadWorkspaceData();
      });
    }
  </script>
</body>
</html>`;

  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

    if (req.method === 'GET' && url.pathname === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'ameen-automation-hub' }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/') {
      await renderDashboard(res);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/bootstrap') {
      const nonce = process.env.SETUP_NONCE || '';
      const provided = req.headers['x-setup-nonce'] || '';
      const existing = await getConfigMap();
      if (!nonce || provided !== nonce || existing.bootstrapped === 'true') {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Bootstrap disabled or unauthorized' }));
        return;
      }
      const body = await readJsonBody(req);
      const allowedKeys = [
        'TELEGRAM_BOT_TOKEN',
        'GROQ_API_KEY',
        'RUNNER_GH_PAT',
        'RUNNER_WEBHOOK_SECRET',
        'PUBLIC_URL',
        'ALLOWED_TELEGRAM_USER_ID',
      ];
      const toSave = { bootstrapped: 'true' };
      for (const k of allowedKeys) {
        if (typeof body[k] === 'string' && body[k].trim()) {
          toSave[k] = body[k].trim();
        }
      }
      await setConfigMany(toSave);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, saved: Object.keys(toSave) }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/google-client-id') {
      const body = await readJsonBody(req);
      const clientId = String(body.clientId || '').trim();
      if (!clientId.endsWith('.apps.googleusercontent.com') || clientId.length > 160) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid Google OAuth Client ID' }));
        return;
      }
      await setConfig('GOOGLE_CLIENT_ID', clientId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/ai/summarize-emails') {
      const cfg = await getConfigMap();
      const body = await readJsonBody(req);
      const emails = Array.isArray(body.emails) ? body.emails.slice(0, 10) : [];
      const summary = await groqChat(
        cfg.GROQ_API_KEY,
        [
          {
            role: 'system',
            content: 'Summarize these unread emails in concise Egyptian Arabic bullet points: highlight urgent items, client messages, and suggested quick actions.',
          },
          { role: 'user', content: JSON.stringify(emails).slice(0, 8000) },
        ],
        { temperature: 0.2 }
      );
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ summary }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/webhook/telegram') {
      const update = await readJsonBody(req);
      try {
        await handleTelegramUpdate(update);
      } catch (err) {
        console.error('Telegram handler error:', err);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/webhook/opencode-callback') {
      await handleRunnerCallback(req, res);
      return;
    }

    if (req.method === 'POST' && ['/cron/daily-briefing', '/cron/uptime-check', '/cron/reminders', '/cron/daily-trends'].includes(url.pathname)) {
      const cfg = await getConfigMap();
      if (url.pathname === '/cron/daily-briefing') await sendDailyBriefing(cfg);
      else if (url.pathname === '/cron/uptime-check') await runUptimeCheck(cfg, false);
      else if (url.pathname === '/cron/reminders') await processDueReminders(cfg);
      else if (url.pathname === '/cron/daily-trends') await sendDailyTrends(cfg);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  } catch (err) {
    console.error('Request error:', err);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Automation Hub listening on port ${PORT}`);
  initDb().catch((err) => console.error('Firestore init note:', err.message));
});
