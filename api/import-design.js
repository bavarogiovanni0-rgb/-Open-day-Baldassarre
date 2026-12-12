import { json, sameSecret, readJson, writeJson, getCanvaToken, canvaFetch, normalizeName } from './_lib.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Metodo non consentito.' });
  if (!sameSecret(req.headers['x-admin-key'], process.env.ADMIN_SETUP_KEY)) {
    return json(res, 401, { error: 'Chiave amministratore non valida.' });
  }
  try {
    const raw = String(req.body?.design_id || req.body?.url || '').trim();
    const match = raw.match(/(?:design\/|canva\.link\/)([A-Za-z0-9_-]+)/);
    const id = match ? match[1] : raw;
    if (!/^[A-Za-z0-9_-]{5,}$/.test(id)) return json(res, 400, { error: 'Inserisci un link Canva valido o l’ID della presentazione.' });

    const token = await getCanvaToken();
    const result = await canvaFetch('/designs/' + encodeURIComponent(id), token);
    const design = result.design || result;
    const title = design.title || '';
    if (!design.id || !title) return json(res, 404, { error: 'Canva non ha restituito questa presentazione. Controlla che sia accessibile dall’account collegato al sito.' });

    const catalog = await readJson('private/catalog.json') || { items: {}, pending: [] };
    const previous = catalog.items[design.id] || {};
    const updated = design.updated_at || design.updatedAt || new Date().toISOString();
    const viewUrl = design.urls?.view_url || previous.viewUrl || null;
    catalog.items[design.id] = {
      ...previous, id: design.id, title, normalized: normalizeName(title),
      updated_at: updated, viewUrl,
      canvaUrl: viewUrl || previous.canvaUrl || null,
      pdfPath: previous.pdfPath || null, pages: previous.pages || [],
    };
    for (const kind of ['pdf', 'png']) {
      if ((kind === 'pdf' && catalog.items[design.id].pdfPath) ||
          (kind === 'png' && catalog.items[design.id].pages.length)) continue;
      if (!catalog.pending.some(p => p.design_id === design.id && p.kind === kind)) {
        catalog.pending.push({ design_id: design.id, title, normalized: normalizeName(title),
          updated_at: updated, view_url: viewUrl, kind, job_id: null });
      }
    }
    await writeJson('private/catalog.json', catalog);
    return json(res, 200, { ok: true, title, design_id: design.id, pending_exports: catalog.pending.filter(p => p.design_id === design.id).length });
  } catch (error) {
    return json(res, 500, { error: error.message || 'Importazione manuale non riuscita.' });
  }
}
