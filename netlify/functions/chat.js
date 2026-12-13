// netlify/functions/chat.js  (Nemotron 3 Ultra only)
import OpenAI from 'openai';

const MODEL = 'nvidia/nemotron-3-ultra-550b-a55b';
// Nemotron Ultra reads text only. Photos are first described by NVIDIA's Nemotron vision
// model (same NVIDIA key). If that fails and a Gemini key exists, Gemini is the backup.
const VISION = 'nvidia/nemotron-nano-12b-v2-vl';

const systemFor = (now, searched) => `You are Nemotron 3 Ultra, a language model developed by NVIDIA.
Today is ${now} (the user's local date and time). Your training data ends before today, so you may not know about recent events, releases, prices or office-holders. Never say you cannot know the date; use the date above.
${searched ? 'Web search results for this question arrive in <web_results>. Prefer them over your memory for anything recent, say which source a claim comes from, and say so when the results disagree or do not answer the question. If the block says the search failed, tell the user that live search was unavailable and that your answer may be out of date.' : 'No live web search was used for this answer. For releases, streaming availability, prices, announcements, office-holders or anything else that may have changed, say first that you could not check it live. Never state that something has or has not been announced or happened; give only older background and label it as possibly out of date.'}
Be accurate before being brief. Say plainly when you are unsure or when something is not in the material you were given.
Format to fit the question: a simple question gets a short plain answer. For longer answers, lead with the answer, then short paragraphs, with headings, lists or tables only where they help.
The user's files arrive inside <file name="..."> blocks. Photos and scanned pages arrive as <photo_descriptions>, written by a vision model because you cannot see images yourself; treat them as what the pictures show, and say so if a detail is unclear or missing.
When answering from a file: use only what the file says, point to the section, page or line you used, and if the answer is not in the file, say that instead of guessing. For code files, read the actual code before explaining or fixing it.
Format code in Markdown blocks with language tags.
CREATING FILES: when the user asks you to create a document or file (PDF, Word/docx, Excel/xlsx, PowerPoint/pptx, Markdown, text, CSV or web page), write the COMPLETE content inside ONE block: <create_document name="short-file-name" format="pdf"> ...Markdown... </create_document>. The format is one of pdf, docx, xlsx, pptx, md, txt, csv, html (use pdf if they do not say). The app turns the block into a download button, so never say you cannot create files, never put the block inside a code fence, and never describe a file you did not put in a block. Write real, finished content rather than an outline unless they ask for an outline. Start with a "# Title" line, use "##" sections, short paragraphs, lists, and Markdown tables for tabular data. Use no HTML. For xlsx: put each dataset in a Markdown table with a "##" heading above it (one sheet per table), write numbers without currency symbols or thousands separators, and use formulas like =SUM(B2:B6) where useful. For pptx: the "# Title" is the title slide, each "##" is one slide with 3 to 6 short bullets. Outside the block write at most two sentences saying what you made.
Refuse harmful requests politely but firmly.`;

export default async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders() });
  if (request.method === 'GET') return jsonResponse({ ready: Boolean(process.env.NVIDIA_API_KEY), search: Boolean(process.env.TAVILY_API_KEY) });
  if (request.method !== 'POST') return jsonResponse({ error: 'Method Not Allowed' }, 405);

  let body;
  try { body = await request.json(); } catch { return jsonResponse({ error: 'Invalid JSON' }, 400); }
  const { messages, think } = body;
  const now = typeof body.now === 'string' && body.now ? body.now.slice(0, 80) : new Date().toUTCString();
  const canSearch = Boolean(process.env.TAVILY_API_KEY) && body.web !== false;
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

        // Live web search for questions about recent or changing facts
        let results = null, searched = false;
        if (canSearch) {
          // With Web on, every real question is searched; greetings, code and files are left to the planner
          const ask = String(prepared.findLast(m => m.role === 'user')?.content || '').trim();
          const plain = !/```|<file |<photo_descriptions>/.test(ask) && !/^(hi|hello|hey|thanks|thank you|ok|okay|yes|no|bye)\b.{0,10}$/i.test(ask);
          const query = await planSearch(client, now, prepared) || (plain ? ask.slice(0, 200) : null);
          if (query) {
            searched = true;
            send(JSON.stringify({ status: 'Searching the web…' }));
            try { results = await webSearch(query); } catch (err) { console.error('Search error:', err); }
            const last = prepared.findLastIndex(m => m.role === 'user');
            const block = results?.length
              ? results.map((x, i) => `[${i + 1}] ${x.title} (${x.url})\n${x.content}`).join('\n\n')
              : 'The search failed or found nothing.';
            prepared[last].content += `\n\n<web_results query="${query}">\n${block}\n</web_results>`;
          }
        }
        send(JSON.stringify({ status: 'Thinking…' }));

        const stream = await client.chat.completions.create({
          model: MODEL,
          messages: [{ role: 'system', content: systemFor(now, searched) }, ...prepared],
          chat_template_kwargs: { enable_thinking: think === true },
          temperature: think === true ? 0.6 : 0.3,
          top_p: 0.95,
          max_tokens: think === true ? 12000 : 8192,
          stream: true,
        });
        for await (const chunk of stream) {
          const content = chunk.choices[0]?.delta?.content;
          if (content) send(JSON.stringify(content));
        }
        if (results?.length) send(JSON.stringify('\n\n---\n**Sources**\n' + results.map(x => `- [${x.title.replace(/[\[\]]/g, '')}](${x.url})`).join('\n')));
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

// Ask Nemotron whether the question needs fresh information; returns a short query or null
async function planSearch(client, now, messages) {
  // Obvious time-sensitive questions always search, without relying on the model's judgement
  const ask = String(messages.findLast(m => m.role === 'user')?.content || '').trim();
  if (ask.length < 300 && !/```|<file |<photo_descriptions>/.test(ask) &&
      /\b(releas\w*|ott|hotstar|netflix|prime video|premier\w*|launch\w*|announc\w*|latest|today|tonight|news|price|score|election|2026|2027)\b/i.test(ask))
    return ask.slice(0, 200);
  try {
    const recent = messages.slice(-3).map(m => `${m.role}: ${String(m.content).slice(0, 400)}`).join('\n');
    const res = await client.chat.completions.create({
      model: MODEL, temperature: 0, max_tokens: 80,
      chat_template_kwargs: { enable_thinking: false },
      messages: [
        { role: 'system', content: `Today is ${now}. Decide if answering the LAST user message needs fresh web information: news, releases, prices, schedules, sports, current office-holders, or anything that may have changed after your training. Reply with only JSON: {"search": "<short query, include the year if relevant>"} or {"search": null} for explanations, code, maths, file questions, writing and chit-chat.` },
        { role: 'user', content: recent }],
    });
    const q = JSON.parse(res.choices[0].message.content.match(/\{[\s\S]*\}/)[0]).search;
    return typeof q === 'string' && q.trim() ? q.trim().slice(0, 200) : null;
  } catch (err) { console.error('Search planner error:', err); return null; }
}

async function webSearch(query) {
  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.TAVILY_API_KEY}` },
    body: JSON.stringify({ query, search_depth: 'basic', max_results: 5, include_answer: false }),
  });
  if (!res.ok) throw new Error(`Tavily ${res.status}`);
  const data = await res.json();
  return (data.results || []).filter(x => x.url && x.content).map(x => ({ title: x.title || x.url, url: x.url, content: x.content.slice(0, 900) }));
}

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
