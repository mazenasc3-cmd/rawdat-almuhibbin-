// روابط الصور الخارجية (فيسبوك وأمثالها) تنتهي صلاحيتها بعد فترة فتصبح الصورة مكسورة.
// هنا نحفظ الصورة نفسها وقت الحفظ بدل الرابط، فتبقى ظاهرة دائمًا.
const MAX_INLINE = 550 * 1024;
const TIMEOUT = 8000;

export async function snapshotImage(url) {
  const u = String(url || '').trim();
  if (!/^https?:\/\//i.test(u)) return { value: u, skipped: true };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT);
  try {
    const r = await fetch(u, { signal: ctrl.signal, redirect: 'follow', headers: { accept: 'image/*' } });
    if (!r.ok) return { value: u, skipped: true };

    const type = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!type.startsWith('image/')) return { value: u, skipped: true };

    const len = Number(r.headers.get('content-length') || 0);
    if (len > MAX_INLINE) return { value: u, tooLarge: true };

    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > MAX_INLINE) return { value: u, tooLarge: true };

    return { value: `data:${type};base64,${buf.toString('base64')}`, inlined: true };
  } catch (e) {
    return { value: u, skipped: true };
  } finally {
    clearTimeout(timer);
  }
}
