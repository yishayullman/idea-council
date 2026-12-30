// Vercel serverless proxy: keeps the model key on the server.
// Env: GROQ_API_KEY (required), GROQ_MODEL (optional)
module.exports = async function handler(req, res) {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-headers', 'content-type');
  res.setHeader('access-control-allow-methods', 'POST,OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });

  const key = process.env.GROQ_API_KEY;
  if (!key) return res.status(501).json({ error: 'no server key configured' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  const messages = body && body.messages;
  if (!Array.isArray(messages) || !messages.length) return res.status(400).json({ error: 'messages required' });

  const model = body.model || process.env.GROQ_MODEL || 'openai/gpt-oss-120b';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 55000);

  async function ask(useJsonMode) {
    return await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body: JSON.stringify(Object.assign({
        model,
        messages,
        temperature: typeof body.temperature === 'number' ? body.temperature : 0.85,
        max_tokens: body.max_tokens || 2000
      }, (body.json === false || !useJsonMode) ? {} : { response_format: { type: 'json_object' } }))
    });
  }

  try {
    let r = await ask(true);
    let text = await r.text();
    // Groq can reject json_object mode when the model's own output fails validation; retry without it.
    if (!r.ok && /Failed to validate JSON|failed_generation/i.test(text)) {
      r = await ask(false);
      text = await r.text();
    }
    let j = {};
    try { j = JSON.parse(text); } catch (e) {}
    if (!r.ok) {
      const retry = r.headers.get('retry-after');
      if (retry) res.setHeader('retry-after', retry);
      return res.status(r.status).json({ error: (j.error && j.error.message) || text.slice(0, 300) });
    }
    const out = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
    return res.status(200).json({ text: out, model });
  } catch (e) {
    return res.status(500).json({ error: String((e && e.message) || e) });
  } finally {
    clearTimeout(timer);
  }
};
