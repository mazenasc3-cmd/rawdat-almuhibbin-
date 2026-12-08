// مزامنة منشورات صفحة «دار روضة المحبين» على فيسبوك عبر Graph API.
// تُقرأ الصفحة بمفتاح صفحة طويل الأمد من متغيّرات البيئة، وتُحفظ آخر المنشورات في Redis مع كاش قصير.
const U = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const T = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const PAGE = process.env.FB_PAGE_ID;
const TOKEN = process.env.FB_PAGE_TOKEN;
const VER = process.env.FB_GRAPH_VERSION || 'v21.0';
const LIMIT = Math.min(Math.max(Number(process.env.FB_POSTS_LIMIT) || 12, 1), 25);
const TTL = Math.max(Number(process.env.FB_CACHE_SECONDS) || 300, 30) * 1000;
const KEY = 'rm:fb:posts';

const kv = async (cmds) => {
  if (!U || !T) return null;
  const r = await fetch(U + '/pipeline', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + T },
    body: JSON.stringify(cmds),
  });
  if (!r.ok) throw new Error('storage ' + r.status);
  return (await r.json()).map((x) => x.result);
};

let mem = { at: 0, posts: null };

const short = (s, n = 900) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};

function mapPost(p) {
  const att = (p.attachments && p.attachments.data && p.attachments.data[0]) || null;
  const sub = att && att.subattachments && att.subattachments.data && att.subattachments.data[0];
  const img =
    p.full_picture ||
    (att && att.media && att.media.image && att.media.image.src) ||
    (sub && sub.media && sub.media.image && sub.media.image.src) ||
    '';
  const text = p.message || (att && (att.title || att.description)) || '';
  return {
    id: p.id,
    text: short(text),
    img,
    link: p.permalink_url || '',
    ts: Date.parse(p.created_time) || 0,
  };
}

async function fetchPosts() {
  const url =
    `https://graph.facebook.com/${VER}/${encodeURIComponent(PAGE)}/posts` +
    '?fields=id,message,created_time,permalink_url,full_picture,attachments{media,title,description,subattachments}' +
    `&limit=${LIMIT}&access_token=${encodeURIComponent(TOKEN)}`;
  const r = await fetch(url, { headers: { accept: 'application/json' } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) {
    const raw = String((j.error && j.error.message) || 'graph ' + r.status);
    throw new Error(raw.split(TOKEN || '\u0000').join('***').slice(0, 180));
  }
  return (j.data || [])
    .map(mapPost)
    .filter((p) => p.id && (p.text || p.img))
    .sort((a, b) => b.ts - a.ts);
}

async function readCache() {
  if (mem.posts && Date.now() - mem.at < TTL) return { posts: mem.posts, at: mem.at, fresh: true };
  const res = await kv([['GET', KEY]]).catch(() => null);
  if (!res || !res[0]) return null;
  try {
    const o = JSON.parse(res[0]);
    if (!o || !Array.isArray(o.posts)) return null;
    mem = { at: o.at || 0, posts: o.posts };
    return { posts: o.posts, at: o.at || 0, fresh: Date.now() - (o.at || 0) < TTL };
  } catch (e) {
    return null;
  }
}

async function writeCache(posts) {
  const at = Date.now();
  mem = { at, posts };
  await kv([['SET', KEY, JSON.stringify({ at, posts })]]).catch(() => {});
  return at;
}

export default async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const configured = !!(PAGE && TOKEN);
  if (!configured) return res.status(200).json({ configured: false, posts: [] });

  try {
    const force = req.method === 'POST';
    if (force) {
      const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
      const AP = process.env.ADMIN_PASSWORD;
      if (!(b.who === 'admin' && AP && b.pass === AP)) return res.status(401).json({ error: 'auth' });
    }

    const cached = await readCache();
    if (cached && cached.fresh && !force) {
      return res.json({ configured: true, posts: cached.posts, updatedAt: cached.at, cached: true });
    }

    try {
      const posts = await fetchPosts();
      const at = await writeCache(posts);
      return res.json({ configured: true, posts, updatedAt: at });
    } catch (e) {
      // لو الشبكة أو المفتاح وقع، نرجّع آخر نسخة محفوظة بدل ما القسم يفرغ.
      if (cached) {
        return res.json({ configured: true, posts: cached.posts, updatedAt: cached.at, stale: true, warning: e.message });
      }
      return res.status(502).json({ configured: true, posts: [], error: 'fb-fetch', message: e.message });
    }
  } catch (e) {
    return res.status(500).json({ error: String(e.message || e) });
  }
};
