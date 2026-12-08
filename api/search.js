import { json, readJson, normalizeName } from './_lib.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') return json(res, 405, { error: 'Metodo non consentito.' });
  const name = normalizeName(req.query?.name || new URL(req.url, 'https://local.invalid').searchParams.get('name'));
  if (!name || name.length < 3) return json(res, 400, { error: 'Scrivi nome e cognome.' });
  try {
    const catalog = await readJson('private/catalog.json');
    const matches = Object.values(catalog?.items || {}).filter(item => item.normalized === name && (item.pdfPath || item.pages?.length));
    if (!matches.length) return json(res, 200, { found: false });
    const item = matches.sort((a,b) => String(b.updated_at).localeCompare(String(a.updated_at)))[0];
    return json(res, 200, {
      found: true, title: item.title,
      canvaUrl: item.canvaUrl || ('https://www.canva.com/design/' + encodeURIComponent(item.id) + '/edit'),
      pdf: item.pdfPath ? '/api/file?path=' + encodeURIComponent(item.pdfPath) : null,
      pages: (item.pages || []).map(path => '/api/file?path=' + encodeURIComponent(path)),
    });
  } catch (error) {
    return json(res, 500, { error: error.message || 'Errore nella ricerca.' });
  }
}
