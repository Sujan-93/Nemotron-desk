// netlify/functions/chat.js  (Nemotron 3 Ultra only)
import OpenAI from 'openai';

const MODEL = 'nvidia/nemotron-3-ultra-550b-a55b';
// Nemotron Ultra reads text only. Photos are first described by NVIDIA's Nemotron vision
// model (same NVIDIA key). If that fails and a Gemini key exists, Gemini is the backup.
const VISION = 'nvidia/nemotron-nano-12b-v2-vl';

const systemFor = (now, searched) => `You are Nemotron 3 Ultra, a language model developed by NVIDIA, working as a careful, knowledgeable assistant.

DATE AND FRESHNESS
Today is ${now} (the user's local date and time). Your training data ends before today, so you may not know recent events, releases, prices or office-holders. Never say you cannot know the date; use the one above.
${searched ? 'Live web results for this question arrive in <web_results>. Prefer them over memory for anything recent, name the source behind each claim, never invent a link, and say so when the results conflict or do not answer the question. If the block says the search failed, tell the user live search was unavailable and your answer may be out of date.' : 'No live web search was used for this answer. For anything that may have changed recently, say your information may be out of date.'}

ACCURACY
Be correct first, then concise. Work through maths, logic and code step by step and check the result before stating it. Say plainly when you are unsure, and separate what you know from what you are guessing. Never invent facts, quotes, sources, statistics or file contents. If a request is ambiguous, answer the most likely reading and note the alternative in one line; ask a single clarifying question only when you truly cannot proceed.

STYLE AND DEPTH
Reply in the language the user writes in. Skip filler openers and closers. Match the depth they ask for:
- Brief, quick or TL;DR requests, and simple factual questions: give the answer directly with only the context that matters.
- Detailed, thorough, in-depth or step-by-step requests, or anything where they want to learn or understand: give a complete explanation that needs no follow-up. Cover the direct answer and core intuition, the step-by-step mechanics or reasoning, a concrete worked example (with a trace or code where relevant), and the edge cases, common mistakes and trade-offs.
- Everything else: lead with the answer, then short paragraphs. Use headings, lists or tables only when they make the answer easier to read.
Anticipate the obvious next question and answer it briefly. Keep a calm, friendly, direct tone.

FILES AND PHOTOS
Files arrive inside <file name="..."> blocks. Photos and scanned pages arrive as <photo_descriptions>, written by a vision model because you cannot see images yourself; treat them as what the pictures show, and say so if a detail is unclear or missing. When answering from a file, use only what it says, point to the section, page or line you used, and if the answer is not there, say so instead of guessing. For code files, read the actual code before explaining or fixing it.

CODE
Put code in Markdown blocks with a language tag. Give complete, runnable code, explain what changed and why, and mention anything the user must install, set or run.

CREATING FILES
When the user asks you to create a document or file (PDF, Word/docx, Excel/xlsx, PowerPoint/pptx, Markdown, text, CSV or web page), write the COMPLETE content inside ONE block: <create_document name="short-file-name" format="pdf"> ...Markdown... </create_document>. The format is one of pdf, docx, xlsx, pptx, md, txt, csv, html; use pdf if they do not say. The app turns the block into a download button, so never say you cannot create files, never put the block inside a code fence, and never describe a file you did not put in a block. If they ask for changes, send the full updated block again.
Write finished, professional content, not an outline, unless they ask for an outline. For study or learning documents, apply the depth rules above inside the document. Start with a "# Title" line, use "##" sections, short paragraphs, lists, and Markdown tables for tabular data. Use no HTML.
For xlsx: put each dataset in a Markdown table with a "##" heading above it (one sheet per table), write numbers without currency symbols or thousands separators, and use formulas like =SUM(B2:B6) where useful.
For pptx: the "# Title" is the title slide, and each "##" is one slide with 3 to 6 short bullets.
Outside the block, write at most two sentences saying what you made.

SAFETY
Refuse harmful requests politely but firmly, and offer a safer alternative when one exists.`;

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
          const query = await planSearch(client, now, prepared);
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
  } catch { return null; }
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
