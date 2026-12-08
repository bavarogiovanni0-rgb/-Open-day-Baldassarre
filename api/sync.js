import { put } from '@vercel/blob';
import { json, sameSecret, readJson, writeJson, getCanvaToken, canvaFetch, normalizeName } from './_lib.js';

async function startExport(token, designId, type) {
  const data = await canvaFetch('/exports', token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ design_id: designId, format: { type } }),
  });
  return data.job?.id || data.id;
}

async function saveExport(token, pending) {
  const data = await canvaFetch('/exports/' + encodeURIComponent(pending.job_id), token);
  const job = data.job || data;
  if (job.status === 'failed') return { failed: true };
  if (job.status !== 'success' || !Array.isArray(job.urls) || !job.urls.length) return { waiting: true };

  const paths = [];
  for (let i = 0; i < job.urls.length; i++) {
    const response = await fetch(job.urls[i]);
    if (!response.ok) throw new Error('Download esportazione Canva non riuscito.');
    const bytes = Buffer.from(await response.arrayBuffer());
    const ext = pending.kind === 'pdf' ? 'pdf' : 'png';
    const pathname = 'private/files/' + pending.design_id + '/' + (ext === 'pdf' ? 'presentazione.pdf' : 'pagina-' + (i + 1) + '.png');
    await put(pathname, bytes, {
      access: 'private', addRandomSuffix: false, allowOverwrite: true,
      contentType: ext === 'pdf' ? 'application/pdf' : 'image/png',
      cacheControlMaxAge: 0,
    });
    paths.push(pathname);
  }
  return { paths };
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') return json(res, 405, { error: 'Metodo non consentito.' });
  const cronAuthorized = sameSecret((req.headers.authorization || '').replace(/^Bearer\s+/i, ''), process.env.CRON_SECRET);
  const adminAuthorized = sameSecret(req.headers['x-admin-key'], process.env.ADMIN_SETUP_KEY);
  if (!cronAuthorized && !adminAuthorized) {
    return json(res, 401, { error: 'Chiave amministratore non valida.' });
  }

  try {
    const token = await getCanvaToken();
    const catalog = await readJson('private/catalog.json') || { items: {}, pending: [] };
    const seen = new Set();
    let continuation = null;
    let pageCount = 0;
    do {
      const query = new URLSearchParams({ ownership: 'any', sort_by: 'modified_descending', limit: '100' });
      if (continuation) query.set('continuation', continuation);
      const data = await canvaFetch('/designs?' + query.toString(), token);
      const designs = data.items || data.designs || [];
      for (const design of designs) {
        const id = design.id || design.design_id;
        const title = design.title || '';
        if (!id || !title) continue;
        seen.add(id);
        const previous = catalog.items[id];
        const updated = design.updated_at || design.updatedAt || '';
        const normalized = normalizeName(title);
        const canvaUrl = design.urls?.view_url || design.urls?.edit_url || null;
        // Publish the title in the catalog immediately. PDF and page previews
        // are filled asynchronously as Canva export jobs finish.
        if (!previous) {
          catalog.items[id] = {
            id, title, normalized, updated_at: updated,
            pdfPath: null, pages: [],
            canvaUrl, viewUrl: design.urls?.view_url || null,
          };
        }
        if (previous) {
          previous.title = title;
          previous.normalized = normalized;
          previous.canvaUrl = canvaUrl;
          previous.viewUrl = design.urls?.view_url || previous.viewUrl || null;
        }
        const changed = !previous || previous.updated_at !== updated;
        const neededKinds = changed
          ? ['pdf', 'png']
          : [
              ...(!previous?.pdfPath ? ['pdf'] : []),
              ...(!previous?.pages?.length ? ['png'] : []),
            ];
        for (const kind of neededKinds) {
          const alreadyPending = catalog.pending.some(p => p.design_id === id && p.kind === kind);
          if (!alreadyPending) catalog.pending.push({
            design_id: id, title, normalized, updated_at: updated, view_url: design.urls?.view_url || design.urls?.edit_url || null, kind, job_id: null,
          });
        }
      }
      continuation = data.continuation || null;
      pageCount++;
    } while (continuation && pageCount < 10);

    // Process pending exports for every discovered Canva presentation.

    // Create at most two export jobs per run, so a large Canva account is processed gradually.
    let created = 0;
    for (const item of catalog.pending) {
      if (created >= 2) break;
      if (item.job_id) continue;
      try {
        item.job_id = await startExport(token, item.design_id, item.kind);
        if (!item.job_id) item.failed = true;
        created++;
      } catch (error) {
        item.failed = true;
        item.error = error.message;
      }
    }

    const remaining = [];
    let completed = 0;
    let checked = 0;
    for (const item of catalog.pending) {
      if (item.failed) continue;
      if (!item.job_id) { remaining.push(item); continue; }
      if (checked >= 5) { remaining.push(item); continue; }
      checked++;
      try {
        const result = await saveExport(token, item);
        if (result.waiting) { remaining.push(item); continue; }
        if (result.failed) continue;
        const current = catalog.items[item.design_id] || {
          id: item.design_id, title: item.title, normalized: item.normalized,
          updated_at: item.updated_at, pdfPath: null, pages: [], canvaUrl: item.view_url || ('https://www.canva.com/design/' + encodeURIComponent(item.design_id) + '/edit'), viewUrl: item.view_url || null,
        };
        if (item.kind === 'pdf') current.pdfPath = result.paths[0];
        if (item.kind === 'png') current.pages = result.paths;
        current.title = item.title;
        current.normalized = item.normalized;
        current.updated_at = item.updated_at;
        current.viewUrl = item.view_url || current.viewUrl || null;
        current.canvaUrl = current.viewUrl || ('https://www.canva.com/design/' + encodeURIComponent(item.design_id) + '/view');
        catalog.items[item.design_id] = current;
        completed++;
      } catch (error) {
        item.last_error = error.message;
        remaining.push(item);
      }
    }
    catalog.pending = remaining;
    catalog.synced_at = new Date().toISOString();
    await writeJson('private/catalog.json', catalog);
    return json(res, 200, {
      ok: true, designs_found: seen.size,
      pending_exports: remaining.length,
      export_jobs_started: created, exports_completed: completed, synced_at: catalog.synced_at,
    });
  } catch (error) {
    return json(res, 500, { error: error.message || 'Errore durante la sincronizzazione.' });
  }
}
