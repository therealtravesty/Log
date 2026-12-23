// POST /api/lift-lookup
// { query?: "chest press machine", imageData?: base64, mediaType?: "image/jpeg", known?: ["Bench Press", ...] }
// → { name, muscle_group, equipment, note }
//
// Turns a description or a photo of a gym machine into a standard exercise name.
// `known` is the list of exercises already in the log, so the same lift keeps
// the same name every time (progress charts group by name).

async function fetchWithTimeout(url, options, ms = 22000) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), ms);
  try { return await fetch(url, { ...options, signal: controller.signal }); }
  finally { clearTimeout(id); }
}

const json = (statusCode, body) => ({ statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Use POST' });

  try {
    const body = JSON.parse(event.body || '{}');
    const { query, known } = body;
    // Names the user already said it isn't ("Not it? Look it up")
    const notThese = (Array.isArray(body.exclude) ? body.exclude : []).map(s => String(s).slice(0, 80)).slice(0, 5);
    // One photo (imageData) or up to 3 (images: [{ data, mediaType }])
    const imgs = (Array.isArray(body.images) ? body.images : body.imageData ? [{ data: body.imageData, mediaType: body.mediaType }] : [])
      .filter(i => i && i.data).slice(0, 3);
    const imageData = imgs.length > 0;
    if (!query && !imageData) return json(400, { error: 'Describe the exercise or add a photo' });
    if (imgs.reduce((a, i) => a + i.data.length, 0) > 5.5 * 1024 * 1024) return json(413, { error: 'Photos too large — try fewer' });

    const knownList = (Array.isArray(known) ? known : []).map(s => String(s).slice(0, 80))
      .filter(k => !notThese.some(x => x.toLowerCase() === k.toLowerCase())).slice(0, 150);

    const photoSteps = `${imgs.length > 1 ? `There are ${imgs.length} photos of the same equipment (e.g. the machine and its placard).` : 'The photo shows gym equipment, possibly with an instruction placard.'}${query ? ` The user adds: "${query}" (trust this over your own guess).` : ''}
Work it out in this order before naming anything:
1. Read any placard, label or sticker text. If it names the exercise or shows a diagram of the movement, that decides it.
2. Look at how a person sits or stands on it: upright seat, reclined seat, lying flat, kneeling, standing.
3. Look at where it touches the body: pads on the chest or over the shoulders, handles beside the head, a foot platform, a pad behind the ankles or on the thighs, a back pad.
4. Then name the exercise those clues point to. Common mix-ups to avoid:
   - Ab crunch machine (seated upright, pads on the chest or handles by the head, you curl the torso forward) vs leg press (reclined seat with a large foot platform you push with your legs). No foot platform means it is not a leg press.
   - Torso rotation machine (seat with a chest pad, you twist side to side) vs ab crunch.
   - Leg extension (pad on the front of the shins, seated) vs seated leg curl (pad behind the ankles, a second pad on the thighs).
   - Hip abductor/adductor (seated, pads on the outer or inner knees) vs leg press.
   - Chest press vs shoulder press (handles at chest height vs at shoulder height pressing up) vs seated row (chest pad, handles you pull).
   - Pec deck fly vs rear delt fly (the same machine; facing the pad = rear delt).
   - Belt squat (stand on two platforms, a belt around the hips hooks by chain or strap to a plate-loaded lever or weight stack) vs hip thrust (lying back against a bench pad) vs sled push (no belt, you push handles across the floor).
If the machine does more than one exercise, give the most likely one as "name" and the others as "alternatives".`;

    const instructions = `You identify strength-training exercises for a workout log.
${imageData ? photoSteps : `The user did this exercise: "${query}".`}

${knownList.length ? `Exercises already in their log:\n${knownList.map(n => `- ${n}`).join('\n')}\nIf it is clearly the same exercise as one of these (same movement and equipment), return that EXACT name so their history stays together. Never pick one of these just because it is in the list. A variation is a different exercise: iso-lateral or single-arm, wide or close grip, incline or decline, a plate-loaded machine vs a selectorized one. If the description names a variation that a logged name doesn't, give the variation its own name (e.g. "Iso-Lateral Wide Chest Press").` : ''}
${notThese.length ? `The user said it is NOT: ${notThese.map(n => `"${n}"`).join(', ')}. Don't return those names.` : ''}

Otherwise use a standard gym name in Title Case with the equipment when it matters, e.g. "Incline Dumbbell Press", "Lat Pulldown", "Seated Cable Row", "Ab Crunch Machine", "Torso Rotation Machine", "Pec Deck Fly". No brand names, sets, reps or weights in the name.

Think through the steps silently. Your reply must be ONLY the JSON below, no other text and no markdown:
{"name":"...","muscle_group":"one of: Chest, Back, Shoulders, Biceps, Triceps, Legs, Glutes, Core, Full Body","equipment":"Machine | Cable | Barbell | Dumbbell | Bodyweight | Kettlebell | Other","note":"one short sentence naming the clue that decided it (placard text, foot platform, chest pad...)","alternatives":[${imageData ? '{"name":"...","muscle_group":"..."}' : ''}]}
${imageData ? 'Give up to 2 alternatives: the next most likely exercises for this equipment. Use [] if you are sure.' : 'Use [] for alternatives.'}`;

    const content = imageData
      ? [...imgs.map(i => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType || 'image/jpeg', data: i.data } })), { type: 'text', text: instructions }]
      : instructions;

    // Photos go to the stronger vision model; typed names stay on the fast one
    const models = imageData ? ['claude-sonnet-5-5', 'claude-haiku-4-5-20251001'] : ['claude-haiku-4-5-20251001'];
    let res;
    // Stay inside the 26s function limit: ~15s for the photo model, the rest for the fallback
    const budgets = imageData ? [15000, 9000] : [22000];
    let lastErr;
    for (let i = 0; i < models.length; i++) {
      try {
        res = await fetchWithTimeout('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({ model: models[i], max_tokens: 1200, messages: [{ role: 'user', content }] }),
        }, budgets[i]);
        if (res.ok) break;
      } catch (e) { lastErr = e; res = null; }
    }
    if (!res) throw lastErr || new Error('Lookup failed');
    if (!res.ok) return json(500, { error: `API error ${res.status}: ${(await res.text()).slice(0, 200)}` });

    const data = await res.json();
    const raw = (data.content || []).map(b => b.text || '').join('').trim();
    // Take the last complete {...} in the reply, in case any reasoning text came before it
    let parsed = null;
    for (let e = raw.lastIndexOf('}'); e !== -1 && !parsed; e = raw.lastIndexOf('}', e - 1)) {
      for (let st = raw.lastIndexOf('{', e); st !== -1; st = raw.lastIndexOf('{', st - 1)) {
        try { const o = JSON.parse(raw.slice(st, e + 1)); if (o && o.name) { parsed = o; break; } } catch {}
      }
    }
    if (!parsed) return json(500, { error: data.stop_reason === 'max_tokens' ? 'Lookup ran long — try again or type the name' : 'Could not identify that — try describing it' });
    if (!parsed.name) return json(500, { error: 'Could not identify that — try describing it' });

    // Snap to an existing name when the model returned it with different casing/spacing
    const norm = t => String(t).toLowerCase().replace(/[^a-z0-9]/g, '');
    const match = knownList.find(k => norm(k) === norm(parsed.name));
    if (match) parsed.name = match;

    return json(200, {
      name: String(parsed.name).slice(0, 80),
      muscle_group: parsed.muscle_group || '',
      equipment: parsed.equipment || '',
      note: parsed.note || '',
      alternatives: (Array.isArray(parsed.alternatives) ? parsed.alternatives : [])
        .filter(a => a && a.name && norm(a.name) !== norm(parsed.name)).slice(0, 2)
        .map(a => ({ name: String(knownList.find(k => norm(k) === norm(a.name)) || a.name).slice(0, 80), muscle_group: a.muscle_group || '' })),
    });
  } catch (e) {
    return json(500, { error: e.name === 'AbortError' ? 'Request timed out — try again' : e.message });
  }
};

exports.handler = require('./auth').guard(exports.handler); // passcode lock
