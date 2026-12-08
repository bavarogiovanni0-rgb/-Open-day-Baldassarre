import { json, readPrivateFile } from './_lib.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') return json(res, 405, { error: 'Metodo non consentito.' });
  const url = new URL(req.url, 'https://local.invalid');
  const pathname = url.searchParams.get('path') || '';
  if (!pathname.startsWith('private/files/') || pathname.includes('..') || pathname.includes('\\')) {
    return json(res, 400, { error: 'Percorso non valido.' });
  }
  try {
    const file = await readPrivateFile(pathname);
    if (!file || file.statusCode !== 200 || !file.stream) return json(res, 404, { error: 'File non trovato.' });
    res.statusCode = 200;
    res.setHeader('Content-Type', file.blob?.contentType || 'application/octet-stream');
    res.setHeader('Cache-Control', 'private, max-age=60');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (file.blob?.contentType === 'application/pdf') {
      res.setHeader('Content-Disposition', 'attachment; filename="presentazione.pdf"');
    }
    return res.end(Buffer.from(await new Response(file.stream).arrayBuffer()));
  } catch (error) {
    return json(res, 500, { error: 'Impossibile leggere il file.' });
  }
}
