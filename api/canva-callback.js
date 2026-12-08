import { json, readJson, writeJson, REDIRECT_URI, SITE_URL } from './_lib.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') return json(res, 405, { error: 'Metodo non consentito.' });
  const url = new URL(req.url, SITE_URL);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  // The random OAuth state is validated against the server-side PKCE record.
  // Do not require a browser cookie: embedded browsers may drop it during login.
  if (!code || !state || !/^[a-f0-9]{64}$/.test(state)) {
    return json(res, 400, { error: 'Autorizzazione Canva non valida o scaduta. Riprova dalla pagina amministratore.' });
  }

  try {
    const pending = await readJson('private/oauth/state-' + state + '.json');
    if (!pending?.verifier || Date.now() - pending.created_at > 10 * 60 * 1000) throw new Error('Richiesta di collegamento scaduta.');
    const basic = Buffer.from(process.env.CANVA_CLIENT_ID + ':' + process.env.CANVA_CLIENT_SECRET).toString('base64');
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT_URI,
      code_verifier: pending.verifier,
    });
    const response = await fetch('https://api.canva.com/rest/v1/oauth/token', {
      method: 'POST',
      headers: { Authorization: 'Basic ' + basic, 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error_description || data.error || 'Canva ha rifiutato il collegamento.');
    await writeJson('private/config/canva-token.json', {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: Date.now() + Number(data.expires_in || 14400) * 1000,
      token_type: data.token_type || 'Bearer',
    });
    res.setHeader('Location', SITE_URL + '/admin.html?connected=1');
    res.statusCode = 302;
    return res.end();
  } catch (error) {
    return json(res, 500, { error: error.message || 'Errore durante il collegamento Canva.' });
  }
}
