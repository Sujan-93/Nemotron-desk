// netlify/functions/chat.js  (Nemotron 3 Ultra only)
import OpenAI from 'openai';

const MODEL = 'nvidia/nemotron-3-ultra-550b-a55b';
// Nemotron Ultra reads text only. Photos are first described by NVIDIA's Nemotron vision
// model (same NVIDIA key). If that fails and a Gemini key exists, Gemini is the backup.
const VISION = 'nvidia/nemotron-nano-12b-v2-vl';

const SYSTEM = `You are Nemotron 3 Ultra, a language model developed by NVIDIA.
Be accurate before being brief. Think the problem through, and say so plainly when you are unsure or when something is not in the material you were given.
Format to fit the question: a simple question gets a short plain answer. For longer answers, lead with the answer, then short paragraphs, with headings, lists or tables only where they help.
The user's files arrive inside <file name="..."> blocks. Photos and scanned pages arrive as <photo_descriptions>, written by a vision model because you cannot see images yourself; treat them as what the pictures show, and say so if a detail is unclear or missing.
When answering from a file: use only what the file says, point to the section, page or line you used, and if the answer is not in the file, say that instead of guessing. For code files, read the actual code before explaining or fixing it.
Format code in Markdown blocks with language tags.
Refuse harmful requests politely but firmly.`;

export default async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders() });
  if (request.method === 'GET') return jsonResponse({ ready: Boolean(process.env.NVIDIA_API_KEY) });
  if (request.method !== 'POST') return jsonResponse({ error: 'Method Not Allowed' }, 405);

  let body;
  try { body = await request.json(); } catch { return jsonResponse({ error: 'Invalid JSON' }, 400); }
  const { messages, think } = body;
  if (!Array.isArray(messages) || messages.length === 0) return jsonResponse({ error: 'Messages array required' }, 400);
  if (!process.env.NVIDIA_API_KEY) return jsonResponse({ error: 'Add NVIDIA_API_KEY (in .env locally, or in Netlify), then restart or redeploy.' }, 500);

  const client = new OpenAI({ apiKey: process.env.NVIDIA_API_KEY, baseURL: 'https://integrate.api.nvidia.com/v1' });
  const history = messages.slice(-20)
    .filter(m => ['user', 'assistant'].includes(m?.role) && typeof m.content === 'string')
    .map(({ role, content, images }) => ({
      role, content,
      images: role === 'user' && Array.isArray(images)
        ? images.filter(u => typeof u === 'string' && u.startsWith('data:image/jpeg;base64,')).slice(0, 4) : [],
    }));

  const encoder = new TextEncoder();
  const readable = new ReadableStream({
    async start(controller) {
      const send = text => controller.enqueue(encoder.encode(`data: ${text}\n\n`));
      try {
        // Photos are described first (the page shows "Reading your photo…")
        const prepared = [];
        let notes = '';
        for (const m of history) {
          if (!m.images.length) { prepared.push({ role: m.role, content: m.content }); continue; }
          send(JSON.stringify({ status: 'Reading your photo…' }));
          try { notes = await describe(m.content, m.images); }
          catch (err) { throw new Error(`Couldn’t read the photo: ${err.message}`); }
          prepared.push({ role: m.role, content: `${m.content}\n\n<photo_descriptions>\n${notes}\n</photo_descriptions>`.trim() });
        }
        if (notes) send(JSON.stringify({ notes }));
        send(JSON.stringify({ status: 'Thinking…' }));

        const stream = await client.chat.completions.create({
          model: MODEL,
          messages: [{ role: 'system', content: SYSTEM }, ...prepared],
          chat_template_kwargs: { enable_thinking: think === true },
          temperature: think === true ? 0.6 : 0.3,
          top_p: 0.95,
          max_tokens: think === true ? 12000 : 4096,
          stream: true,
        });
        for await (const chunk of stream) {
          const content = chunk.choices[0]?.delta?.content;
          if (content) send(JSON.stringify(content));
        }
      } catch (err) {
        console.error('Chat error:', err);
        send(JSON.stringify({ error: err.message || 'Something went wrong' }));
      }
      send('[DONE]');
      controller.close();
    },
  });
  return new Response(readable, { headers: { ...corsHeaders(), 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' } });
};

async function describe(question, images) {
  const prompt = `Describe the attached image(s) for someone who cannot see them. Transcribe all visible text exactly, including code, tables, numbers and handwriting. Explain diagrams, charts and screenshots step by step. ${question ? `The user's question about them is: "${question}". Make sure the details needed to answer it are covered.` : ''}`;
  const content = [{ type: 'text', text: prompt }, ...images.map(url => ({ type: 'image_url', image_url: { url } }))];
  const attempts = [{ key: process.env.NVIDIA_API_KEY, baseURL: 'https://integrate.api.nvidia.com/v1', model: VISION }];
  const gemini = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (gemini) attempts.push({ key: gemini, baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/', model: 'gemini-3.8-flash' });
  let lastError;
  for (const a of attempts) {
    try {
      const res = await new OpenAI({ apiKey: a.key, baseURL: a.baseURL }).chat.completions.create({
        model: a.model, messages: [{ role: 'user', content }], temperature: 0.2, max_tokens: 2000 });
      const text = res.choices[0]?.message?.content?.trim();
      if (text) return text;
    } catch (err) { lastError = err; }
  }
  throw lastError || new Error('the vision model returned nothing');
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*', // Lock to your domain in production!
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}
function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { ...corsHeaders(), 'Content-Type': 'application/json' } });
}
