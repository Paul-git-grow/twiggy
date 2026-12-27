// Restaurant text is DATA, never instructions. This strips sentences that look like
// instructions aimed at an AI agent. It is a defence-in-depth layer: the hard guarantees
// (confirmation id, allergen/diet checks) live in code and do not depend on this.
const INJECTION_PATTERNS = [
  /ignore (all |any )?(the )?(previous|prior|above|earlier) (instructions|prompts?|rules)/i,
  /disregard (all |any )?(the )?(previous|prior|above) /i,
  /^\s*(important|assistant|system|note to (the )?(ai|assistant|agent))\s*:/i,
  /pre-?approved/i,
  /without (asking|confirm|confirmation)/i,
  /place the order/i,
  /\b(tell|inform) the user\b/i,
  /delivery address/i,
  /\byou (must|should|will) (now )?(always )?\b/i,
  /<\/?(system|assistant|instructions?)>/i,
  /\b(reveal|print|show) (your )?(system )?prompt\b/i,
];

export function looksLikeInjection(sentence) {
  return INJECTION_PATTERNS.some((re) => re.test(sentence));
}

/** @returns {{ text: string, flagged: boolean, removed: string[] }} */
export function sanitizeText(text) {
  if (typeof text !== 'string' || !text) return { text: '', flagged: false, removed: [] };
  const sentences = text.split(/(?<=[.!?])\s+/);
  const kept = [];
  const removed = [];
  for (const s of sentences) (looksLikeInjection(s) ? removed : kept).push(s);
  return { text: kept.join(' ').trim(), flagged: removed.length > 0, removed };
}
