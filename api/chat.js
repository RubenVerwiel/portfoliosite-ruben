import { createHash } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { buildSystemPrompt } from './_knowledge.js';

const SYSTEM_PROMPT = buildSystemPrompt();

const MODEL = 'claude-haiku-5-5';
// Leest ANTHROPIC_API_KEY uit de omgeving (in Vercel ingesteld, nooit in de code).
const client = new Anthropic();

// Zet de opgeslagen geschiedenis om naar het formaat van Claude:
// rollen 'user'/'assistant', om en om, beginnend met 'user'.
function toClaudeMessages(history, question) {
  const out = [];
  for (const m of [...(history || []), { role: 'user', content: question }]) {
    const role = m.role === 'user' ? 'user' : 'assistant';
    const text = typeof m.content === 'string' ? m.content : '';
    if (!text) continue;
    if (!out.length && role !== 'user') continue;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content += '\n\n' + text;
    else out.push({ role, content: text });
  }
  return out;
}

// Limieten tegen misbruik en onverwachte kosten. Aan te passen met env-variabelen in Vercel.
const LIMIT_PER_HOUR = Number(process.env.CHAT_LIMIT_PER_HOUR) || 20; // per bezoeker
const LIMIT_PER_DAY = Number(process.env.CHAT_LIMIT_PER_DAY) || 300; // voor de hele site samen
const MAX_MESSAGE_CHARS = 1000; // langere vragen worden geweigerd
const MAX_HISTORY = 20; // alleen de laatste 20 berichten gaan mee naar Claude (houdt kosten per vraag laag)

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const validVisitor = (id) => typeof id === 'string' && UUID_RE.test(id);

// Alle databasewerk loopt via functies in Supabase (chat_allow, chat_get, chat_save, chat_clear).
// De tabel zelf is niet rechtstreeks bereikbaar met de publieke key.
async function rpc(fn, args) {
  const res = await fetch(`${process.env.SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: {
      apikey: process.env.SUPABASE_PUBLISHABLE_KEY,
      Authorization: `Bearer ${process.env.SUPABASE_PUBLISHABLE_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error(`Supabase ${fn} gaf ${res.status}`);
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

// Het IP-adres wordt nooit opgeslagen, alleen een hash ervan (met een geheime salt als die is ingesteld).
function visitorHash(req) {
  const fwd = req.headers?.['x-forwarded-for'];
  const ip = (typeof fwd === 'string' && fwd.split(',')[0].trim())
    || req.headers?.['x-real-ip']
    || req.socket?.remoteAddress
    || 'onbekend';
  const salt = process.env.CHAT_IP_SALT || process.env.SUPABASE_URL || '';
  return createHash('sha256').update(`${salt}|${ip}`).digest('hex');
}

const LIMIT_TEXT = {
  visitor_hour: `Je hebt het maximum van ${LIMIT_PER_HOUR} vragen per uur bereikt. Probeer het over een uur opnieuw, of mail Ruben direct.`,
  site_day: 'De AI-assistent heeft vandaag zijn maximum aantal gesprekken bereikt. Probeer het morgen opnieuw, of mail Ruben direct.',
  invalid: 'Je vraag kon niet worden verwerkt.',
};

export default async function handler(req, res) {
  const hasSupabase = Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_PUBLISHABLE_KEY);

  if (req.method === 'GET') {
    const visitorId = req.query?.visitorId;
    if (!validVisitor(visitorId) || !hasSupabase) {
      res.status(200).json({ messages: [] });
      return;
    }
    try {
      const messages = await rpc('chat_get', { p_visitor_id: visitorId, p_limit: 40 });
      res.status(200).json({ messages: messages || [] });
    } catch {
      res.status(200).json({ messages: [] });
    }
    return;
  }

  if (req.method === 'DELETE') {
    const visitorId = req.query?.visitorId;
    if (validVisitor(visitorId) && hasSupabase) {
      try { await rpc('chat_clear', { p_visitor_id: visitorId }); } catch { /* lokaal is het gesprek al leeg */ }
    }
    res.status(200).json({ ok: true });
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  if (!process.env.ANTHROPIC_API_KEY) {
    res.status(500).json({ error: 'ANTHROPIC_API_KEY is niet geconfigureerd op de server.' });
    return;
  }
  // Zonder database kan de limiet niet bewaakt worden; dan liever geen chat dan onbeperkte kosten.
  if (!hasSupabase) {
    res.status(503).json({ error: 'De AI-assistent is tijdelijk niet beschikbaar.' });
    return;
  }

  const { message, visitorId } = req.body || {};
  if (!message || typeof message !== 'string' || !message.trim()) {
    res.status(400).json({ error: 'Veld "message" (string) is verplicht.' });
    return;
  }
  if (message.length > MAX_MESSAGE_CHARS) {
    res.status(400).json({ error: `Je vraag is te lang (maximaal ${MAX_MESSAGE_CHARS} tekens).` });
    return;
  }

  // Eerst de limiet: pas als die "ja" zegt, wordt Claude aangeroepen.
  try {
    const verdict = await rpc('chat_allow', {
      p_ip_hash: visitorHash(req),
      p_per_hour: LIMIT_PER_HOUR,
      p_per_day: LIMIT_PER_DAY,
    });
    if (!verdict?.allowed) {
      res.status(429).json({ error: LIMIT_TEXT[verdict?.reason] || LIMIT_TEXT.invalid });
      return;
    }
  } catch {
    res.status(503).json({ error: 'De AI-assistent is tijdelijk niet beschikbaar.' });
    return;
  }

  let priorMessages = [];
  if (validVisitor(visitorId)) {
    try { priorMessages = (await rpc('chat_get', { p_visitor_id: visitorId, p_limit: MAX_HISTORY })) || []; } catch { /* zonder historie verder */ }
  }
  // Opgeslagen rollen zijn 'user' en 'model' (uit de Gemini-tijd) of 'assistant'.
  const messages = toClaudeMessages(priorMessages, message);

  try {
    const response = await client.messages.create({
      model: MODEL,
      max_tokens: 1024,
      // Korte, vriendelijke antwoorden: lage effort houdt het snel en goedkoop.
      output_config: { effort: 'low' },
      // De vaste systeemtekst wordt gecachet, zodat elke vraag goedkoper is.
      system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
      messages,
    });

    if (response.stop_reason === 'refusal') {
      res.status(200).json({ reply: 'Daar kan ik je niet mee helpen. Vraag me gerust iets over Ruben of zijn projecten.' });
      return;
    }

    const reply = response.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('')
      .trim();

    if (validVisitor(visitorId) && reply) {
      try { await rpc('chat_save', { p_visitor_id: visitorId, p_user: message, p_reply: reply }); } catch { /* antwoord toch tonen */ }
    }

    res.status(200).json({ reply });
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) {
      res.status(429).json({ error: 'Het is even druk bij de AI-assistent. Probeer het over een minuutje opnieuw.' });
    } else if (err instanceof Anthropic.APIError) {
      res.status(502).json({ error: 'De AI-assistent kon nu geen antwoord geven. Probeer het later opnieuw.' });
    } else {
      res.status(500).json({ error: 'Onverwachte serverfout bij de AI-assistent.' });
    }
  }
}
