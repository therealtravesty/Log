// One place for which Claude models Lōg uses and how they're called.
// Each list is tried in order: the next model is used when one is retired (404),
// refuses the request format (400), or is overloaded/erroring (429, 5xx).
const SMART = ['claude-sonnet-5-6', 'claude-sonnet-5-5', 'claude-haiku-5-5']; // food, photos, coach
const FAST = ['claude-haiku-5-5', 'claude-haiku-4-5-20251001'];              // typed exercise/lift names

// Newer models think before answering, and that counts toward max_tokens and the
// time limit. Low effort keeps lookups quick. Haiku 4.5 has no effort setting.
const settings = model => (/haiku-4/.test(model) ? {} : { output_config: { effort: 'low' } });

// Returns { data, model } or { status, err }. Throws AbortError when time runs out.
// totalMs covers all attempts together, so fallbacks stay inside Netlify's 26s limit.
// slowMs: give up on a slow model after this long and jump to the last (fastest) one.
async function askClaude(models, body, { totalMs = 20000, slowMs = totalMs } = {}) {
  const end = Date.now() + totalMs;
  let last = { status: 0, err: 'no model available' };
  for (let i = 0; i < models.length; i++) {
    const model = models[i], isLast = i === models.length - 1;
    const left = end - Date.now();
    if (left < 1000) break;
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), isLast ? left : Math.min(left, slowMs));
    try {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model, ...settings(model), ...body }),
        signal: ctl.signal,
      });
      if (res.ok) return { data: await res.json(), model };
      last = { status: res.status, err: `${res.status}: ${(await res.text()).slice(0, 300)}` };
      console.warn(`${model} failed, ${last.err}`);
      if (![400, 404, 429].includes(res.status) && res.status < 500) break; // e.g. bad key: same for every model
    } catch (e) {
      if (isLast || end - Date.now() < 4000) throw e;
      if (e.name === 'AbortError') i = models.length - 2; // too slow → fastest model
    } finally { clearTimeout(t); }
  }
  return last;
}

module.exports = { SMART, FAST, askClaude };
