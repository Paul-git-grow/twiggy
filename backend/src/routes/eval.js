import { Router } from 'express';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { User, DIETS } from '../models/User.js';
import { signToken } from '../lib/auth.js';
import { normalizeAllergens } from '../lib/allergens.js';
import { CITIES, normalizeCity } from '../lib/cities.js';
import { config } from '../config.js';
import { dietField, numberLike } from '../lib/profile.js';

const router = Router();

// Contract: POST /api/eval/token {diet, allergens, city, budget} -> {token}
const evalSchema = z.object({
  diet: dietField,
  allergens: z.preprocess((v) => (v == null ? [] : typeof v === 'string' ? v.split(/[,;]/).map((x) => x.trim()).filter(Boolean) : v), z.array(z.string()).max(20)).default([]),
  // A missing city falls back to Bengaluru; a city that is given but unknown is still a 400.
  city: z.string().optional().transform((c, ctx) => {
    if (c == null || c.trim() === '') return 'Bengaluru';
    const n = normalizeCity(c);
    if (!n) ctx.addIssue({ code: 'custom', message: `city must be one of: ${Object.keys(CITIES).join(', ')}` });
    return n;
  }),
  budget: z.preprocess((v) => (v == null || v === '' ? undefined : v), numberLike.pipe(z.number().positive().max(100000)).optional()).transform((b) => b ?? 500),
});

router.post('/token', async (req, res, next) => {
  try {
    const parsed = evalSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: 'invalid_request', issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
    }
    const { diet, allergens, city, budget } = parsed.data;
    const cityName = normalizeCity(city);
    const id = crypto.randomUUID();
    const user = await User.create({
      email: `eval-${id}@eval.twiggy.local`,
      // Random password nobody knows: eval users authenticate only via the bearer token.
      passwordHash: await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 4),
      name: 'Eval user',
      diet,
      allergens: normalizeAllergens(allergens),
      budget,
      address: { line: `Eval address, ${cityName}`, city: cityName, ...CITIES[cityName] },
      isEval: true,
    });
    res.status(201).json({ token: signToken(user._id, config.evalTokenTtl) });
  } catch (e) {
    next(e);
  }
});

export default router;
