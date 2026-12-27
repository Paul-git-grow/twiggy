// Run from the backend folder:  node scripts/check-groq.mjs
// Checks the Groq key, the model, and that Groq accepts Twiggy's real tool schemas.
import 'dotenv/config';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildMcpServer } from '../src/mcp/server.js';
import { toOpenAITools } from '../src/genie/agent.js';

const key = process.env.GROQ_API_KEY;
const model = process.env.GROQ_MODEL || 'openai/gpt-oss-120b';
const H = { 'content-type': 'application/json', authorization: `Bearer ${key}` };
const line = (ok, msg) => console.log(`${ok ? 'OK  ' : 'FAIL'}  ${msg}`);

if (!key) { line(false, 'GROQ_API_KEY is empty. Put it in backend/.env and run again.'); process.exit(1); }
line(true, `key found (${key.slice(0, 4)}…${key.slice(-3)}), model "${model}"`);

const models = await fetch('https://api.groq.com/openai/v1/models', { headers: H });
if (!models.ok) { line(false, `list models -> HTTP ${models.status}: ${(await models.text()).slice(0, 200)}`); process.exit(1); }
const ids = (await models.json()).data.map((m) => m.id).sort();
line(true, `key works. ${ids.length} models available`);
line(ids.includes(model), `model "${model}" is ${ids.includes(model) ? '' : 'NOT '}in the list`);
console.log('      candidates:', ids.filter((i) => /llama|gpt-oss|qwen|kimi/i.test(i) && !/whisper|guard|tts/i.test(i)).join(', '));

const extra = model.startsWith('openai/gpt-oss') ? { reasoning_effort: 'low', include_reasoning: false } : {};
const chat = (body) => fetch('https://api.groq.com/openai/v1/chat/completions', { method: 'POST', headers: H, body: JSON.stringify({ model, ...extra, ...body }) });

let r = await chat({ messages: [{ role: 'user', content: 'Say hi in 3 words.' }], max_tokens: 20 });
line(r.ok, `plain chat -> HTTP ${r.status}${r.ok ? '' : ' ' + (await r.text()).slice(0, 300)}`);

const [a, b] = InMemoryTransport.createLinkedPair();
const server = buildMcpServer({ _id: 'x', diet: 'veg', allergens: [] }, {});
const client = new Client({ name: 'check', version: '1' });
await Promise.all([server.connect(b), client.connect(a)]);
const tools = toOpenAITools((await client.listTools()).tools);
r = await chat({
  messages: [{ role: 'system', content: 'You order food using tools.' }, { role: 'user', content: 'find veg food under 300 rupees' }],
  tools, tool_choice: 'auto', max_tokens: 200,
});
const txt = await r.text();
if (!r.ok) line(false, `chat with Twiggy tools -> HTTP ${r.status}: ${txt.slice(0, 500)}`);
else {
  const call = JSON.parse(txt).choices?.[0]?.message?.tool_calls?.[0];
  line(!!call, call ? `tool call works: ${call.function.name}(${call.function.arguments})` : 'accepted the tools but the model answered with text (not a tool call)');
}
await client.close(); await server.close();
