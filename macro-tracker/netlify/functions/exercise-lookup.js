const claude = require('../lib/claude');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method Not Allowed' };
  }

  try {
    const { query, weightKg } = JSON.parse(event.body || '{}');
    if (!query) return { statusCode: 400, body: JSON.stringify({ error: 'Missing query' }) };
    const kg = weightKg || 83;

    const prompt = `You are a fitness and exercise calorie database. The user wants to log this workout: "${query}"

Return ONLY a raw JSON object, no markdown, no explanation, just JSON:
{"name":"descriptive exercise name with duration","calories_burned":0,"note":"source or method, e.g. MET value 8.0 for running, 70kg assumed if no weight given"}

Use MET (Metabolic Equivalent of Task) values from ACSM or Compendium of Physical Activities.
Calculate calories as: MET × weight_kg × duration_hours × 1.05
User's actual body weight: ${kg}kg — use this exact value for calorie calculations, do not assume a default weight.
If duration not specified, assume 30 minutes.
Round calories_burned to nearest integer.
In the note field, state the MET value used, the body weight used, and assumed duration if not provided.`;

    const out = await claude.askClaude(claude.FAST, { max_tokens: 1500, messages: [{ role: 'user', content: prompt }] });
    if (!out.data) return { statusCode: 500, body: JSON.stringify({ error: `API error ${out.err}` }) };

    const data = out.data;
    const raw = (data.content || []).map(b => b.text || '').join('').trim();
    const s = raw.indexOf('{'), e = raw.lastIndexOf('}');
    if (s === -1) return { statusCode: 500, body: JSON.stringify({ error: 'No JSON in response' }) };

    const parsed = JSON.parse(raw.slice(s, e + 1));
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(parsed)
    };
  } catch(e) {
    const msg = e.name === 'AbortError' ? 'Request timed out — try again' : e.message;
    return { statusCode: 500, body: JSON.stringify({ error: msg }) };
  }
};

exports.handler = require('./auth').guard(exports.handler); // passcode lock
