// Live-feed van het AI-koninkrijk — de poortwachter.
//
// POST  (vanaf het koninkrijk op Ruben's Mac)
//   Header:  x-kingdom-token: <geheime sleutel uit de .env van het koninkrijk>
//   Body:    { "events": [{ "building": "bootverhuur", "kind": "scout_vond", "n": 3 }], "mode": "test" }
//   Een lege events-lijst werkt als hartslag ("ik ben online").
//
// GET   (vanaf de site)  → laatste gebeurtenissen, status en aantal van vandaag.
//
// Alleen vaste combinaties van gebouw + gebeurtenis komen door. Alle andere velden
// (namen, mails, teksten, bedragen) worden weggegooid, hier én nog eens in de database.

const ALLOWED = {
  bootverhuur: ['scout_zoekt', 'scout_vond', 'creator_video', 'sales_pitch'],
  airbnb: ['scout_zoekt', 'scout_vond', 'creator_video', 'sales_pitch'],
  koetshuis: ['scout_zoekt', 'scout_vond', 'creator_video', 'sales_pitch'],
  rechtshuis: ['toets_ok', 'toets_tegen'],
  kasteel: ['koning_check'],
  uitkijktoren: ['duif', 'wacht'],
  ruben: ['goedgekeurd'],
  kelder: ['deal', 'factuur'],
};
const MODES = ['test', 'zelf', 'live'];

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

// Houdt alleen toegestane velden over: { building, kind, n? }.
export function cleanEvents(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const e of list.slice(0, 20)) {
    if (!e || typeof e !== 'object') continue;
    const { building, kind } = e;
    if (!ALLOWED[building] || !ALLOWED[building].includes(kind)) continue;
    const clean = { building, kind };
    if (kind === 'scout_vond' && Number.isInteger(e.n) && e.n >= 0) clean.n = Math.min(e.n, 999);
    out.push(clean);
  }
  return out;
}

export default async function handler(req, res) {
  const hasSupabase = Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_PUBLISHABLE_KEY);

  if (req.method === 'GET') {
    if (!hasSupabase) {
      res.status(200).json({ available: false });
      return;
    }
    try {
      const feed = await rpc('kingdom_feed', { p_limit: 20 });
      res.setHeader('Cache-Control', 'public, s-maxage=5, stale-while-revalidate=10');
      res.status(200).json({ available: true, ...feed });
    } catch {
      res.status(200).json({ available: false });
    }
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const token = req.headers?.['x-kingdom-token'];
  if (!hasSupabase || typeof token !== 'string' || token.length < 24 || token.length > 200) {
    res.status(401).json({ ok: false });
    return;
  }

  const body = req.body || {};
  const events = cleanEvents(body.events);
  const mode = MODES.includes(body.mode) ? body.mode : null;

  try {
    const result = await rpc('kingdom_push', { p_token: token, p_events: events, p_mode: mode });
    if (!result?.ok) {
      res.status(401).json({ ok: false });
      return;
    }
    res.status(200).json({ ok: true, accepted: result.accepted });
  } catch {
    res.status(500).json({ ok: false });
  }
}
