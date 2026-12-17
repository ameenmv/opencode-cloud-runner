import { Firestore } from '@google-cloud/firestore';

const databaseId = process.env.FIRESTORE_DATABASE_ID || 'automation-hub-db';
const db = new Firestore({ databaseId });

export async function initDb() {
  await db.collection('hub_meta').doc('status').set(
    { startedAt: new Date().toISOString() },
    { merge: true }
  );
}

export async function getConfigMap() {
  const snap = await db.collection('hub_config').doc('main').get();
  return snap.exists ? snap.data() : {};
}

export async function setConfig(key, value) {
  await db.collection('hub_config').doc('main').set(
    { [key]: value, updatedAt: new Date().toISOString() },
    { merge: true }
  );
}

export async function setConfigMany(obj) {
  await db.collection('hub_config').doc('main').set(
    { ...obj, updatedAt: new Date().toISOString() },
    { merge: true }
  );
}

// === OpenCode Runs ===
export async function createRun({ chatId, targetRepo, targetBranch, mode, prompt, originalText }) {
  const id = String(Date.now());
  await db.collection('hub_runs').doc(id).set({
    id,
    chat_id: String(chatId || ''),
    target_repo: targetRepo,
    target_branch: targetBranch || 'main',
    mode: mode || 'implement',
    prompt,
    original_text: originalText || '',
    status: 'dispatched',
    model: '',
    verify_status: 'pending',
    pr_url: '',
    pr_number: null,
    run_url: '',
    summary: '',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
  return id;
}

export async function updateRunById(id, fields) {
  if (!id) return;
  const clean = { updated_at: new Date().toISOString() };
  for (const [k, v] of Object.entries(fields)) {
    if (v !== undefined && v !== null) clean[k] = v;
  }
  await db.collection('hub_runs').doc(String(id)).set(clean, { merge: true });
}

export async function getRecentRuns(limit = 12) {
  const snap = await db.collection('hub_runs').orderBy('created_at', 'desc').limit(limit).get();
  return snap.docs.map((d) => d.data());
}

// === Uptime Sites ===
export async function listSites() {
  const snap = await db.collection('hub_sites').get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function addSite(url) {
  const docId = Buffer.from(url).toString('base64url').slice(0, 120);
  await db.collection('hub_sites').doc(docId).set(
    { url, last_ok: true, added_at: new Date().toISOString() },
    { merge: true }
  );
}

export async function updateSiteStatus(id, statusCode, ok, latencyMs) {
  await db.collection('hub_sites').doc(String(id)).set(
    {
      last_status: statusCode,
      last_ok: ok,
      last_latency_ms: latencyMs,
      last_checked_at: new Date().toISOString(),
    },
    { merge: true }
  );
}

// === Second Brain (Notes, Ideas, Links, Summaries) ===
export async function saveNote({ title, content, tags = [], category = 'idea', url = '' }) {
  const id = String(Date.now());
  const doc = {
    id,
    title: String(title || 'Note').slice(0, 140),
    content: String(content || '').slice(0, 4000),
    tags: Array.isArray(tags) ? tags.map((t) => String(t).toLowerCase().trim()).filter(Boolean).slice(0, 8) : [],
    category: String(category || 'idea'),
    url: String(url || ''),
    created_at: new Date().toISOString(),
  };
  await db.collection('hub_notes').doc(id).set(doc);
  return doc;
}

export async function listNotes(limit = 40) {
  const snap = await db.collection('hub_notes').orderBy('created_at', 'desc').limit(limit).get();
  return snap.docs.map((d) => d.data());
}

export async function deleteNote(id) {
  await db.collection('hub_notes').doc(String(id)).delete();
}

// === Smart Reminders ===
export async function createReminder({ chatId, text, remindAtIso, displayTime = '' }) {
  const id = String(Date.now());
  const doc = {
    id,
    chat_id: String(chatId || ''),
    text: String(text || '').slice(0, 500),
    remind_at: remindAtIso,
    display_time: displayTime || remindAtIso,
    status: 'pending', // pending | sent | done
    created_at: new Date().toISOString(),
  };
  await db.collection('hub_reminders').doc(id).set(doc);
  return doc;
}

export async function listReminders(limit = 25) {
  const snap = await db.collection('hub_reminders').orderBy('remind_at', 'asc').limit(limit).get();
  return snap.docs.map((d) => d.data());
}

export async function getDueReminders() {
  const nowIso = new Date().toISOString();
  const snap = await db.collection('hub_reminders').where('status', '==', 'pending').get();
  return snap.docs
    .map((d) => d.data())
    .filter((r) => r.remind_at && r.remind_at <= nowIso);
}

export async function updateReminder(id, fields) {
  await db.collection('hub_reminders').doc(String(id)).set(
    { ...fields, updated_at: new Date().toISOString() },
    { merge: true }
  );
}

// === Multi-turn Chat Memory (ChatGPT / Claude style) ===
export async function getChatHistory(chatId, limit = 10) {
  const snap = await db.collection('hub_memory').doc(String(chatId)).get();
  if (!snap.exists) return [];
  const msgs = snap.data().messages || [];
  return msgs.slice(-limit);
}

export async function appendChatHistory(chatId, userText, assistantText) {
  const history = await getChatHistory(chatId, 12);
  history.push(
    { role: 'user', content: String(userText || '').slice(0, 1200) },
    { role: 'assistant', content: String(assistantText || '').slice(0, 1500) }
  );
  await db.collection('hub_memory').doc(String(chatId)).set({
    messages: history.slice(-14),
    updated_at: new Date().toISOString(),
  });
}

export async function clearChatHistory(chatId) {
  await db.collection('hub_memory').doc(String(chatId)).set({
    messages: [],
    updated_at: new Date().toISOString(),
  });
}
