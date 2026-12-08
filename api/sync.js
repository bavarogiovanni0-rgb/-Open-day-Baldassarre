import { put } from '@vercel/blob';
import { json, sameSecret, readJson, writeJson, getCanvaToken, canvaFetch, normalizeName, isStudentTitle } from './_lib.js';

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
  const requestedName = normalizeName(req.query?.name || new URL(req.url, 'https://local.invalid').searchParams.get('name'));

  try {
    const token = await getCanvaToken();
    const catalog = await readJson('private/catalog.json') || { items: {}, pending: [] };
    const seen = new Set();
    let continuation = null;
    let pageCount = 0;
    do {
      const query = new URLSearchParams({ ownership: 'owned', sort_by: 'modified_descending', limit: '100' });
      if (continuation) query.set('continuation', continuation);
      const data = await canvaFetch('/designs?' + query.toString(), token);
      const designs = data.items || data.designs || [];
      for (const design of designs) {
        const id = design.id || design.design_id;
        const title = design.title || '';
        if (!id || !isStudentTitle(title)) continue;
        if (requestedName && normalizeName(title) !== requestedName) continue;
        seen.add(id);
        const previous = catalog.items[id];
        const updated = design.updated_at || design.updatedAt || '';
        if (previous && previous.updated_at === updated) continue;
        if (catalog.pending.some(p => p.design_id === id)) continue;
        catalog.pending.push({ design_id: id, title, normalized: normalizeName(title), updated_at: updated, kind: 'pdf', job_id: null });
        catalog.pending.push({ design_id: id, title, normalized: normalizeName(title), updated_at: updated, kind: 'png', job_id: null });
      }
      continuation = data.continuation || null;
      pageCount++;
    } while (continuation && pageCount < 10);

    // When an administrator requests one title, process only that title's export jobs.
    const unrelatedPending = requestedName
      ? catalog.pending.filter(item => item.normalized !== requestedName)
      : [];
    const workPending = requestedName
      ? catalog.pending.filter(item => item.normalized === requestedName)
      : catalog.pending;

    // Create at most two export jobs per run, so a large Canva account is processed gradually.
    let created = 0;
    for (const item of workPending) {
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

    const remaining = [...unrelatedPending];
    let completed = 0;
    let checked = 0;
    for (const item of workPending) {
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
          updated_at: item.updated_at, pdfPath: null, pages: [],
        };
        if (item.kind === 'pdf') current.pdfPath = result.paths[0];
        if (item.kind === 'png') current.pages = result.paths;
        current.title = item.title;
        current.normalized = item.normalized;
        current.updated_at = item.updated_at;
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
      pending_exports: requestedName ? remaining.filter(item => item.normalized === requestedName).length : remaining.length,
      export_jobs_started: created, exports_completed: completed, synced_at: catalog.synced_at,
    });
  } catch (error) {
    return json(res, 500, { error: error.message || 'Errore durante la sincronizzazione.' });
  }
}
