import crypto from 'node:crypto';
import { json, sameSecret, writeJson, REDIRECT_URI } from './_lib.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Metodo non consentito.' });
  if (!sameSecret(req.headers['x-admin-key'], process.env.ADMIN_SETUP_KEY)) {
    return json(res, 401, { error: 'Chiave amministratore non valida.' });
  }
  const clientId = process.env.CANVA_CLIENT_ID;
  if (!clientId || !process.env.CANVA_CLIENT_SECRET) {
    return json(res, 500, { error: 'Prima configura CANVA_CLIENT_ID e CANVA_CLIENT_SECRET su Vercel.' });
  }

  const state = crypto.randomBytes(32).toString('hex');
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  await writeJson('private/oauth/state-' + state + '.json', {
    verifier, created_at: Date.now()
  });

  const url = new URL('https://www.canva.com/api/oauth/authorize');
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', REDIRECT_URI);
  url.searchParams.set('scope', 'design:meta:read design:content:read');
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');

  res.setHeader('Set-Cookie', 'canva_oauth_state=' + state + '; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=600');
  return json(res, 200, { authorize_url: url.toString() });
}
