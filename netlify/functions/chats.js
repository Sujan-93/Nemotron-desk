// Saves and loads chats in Netlify Database (Postgres)
import { createHash } from 'node:crypto';
import { getDatabase } from '@netlify/database';

const reply = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

export default async (request) => {
  const key = request.headers.get('x-owner-key') || '';
  if (key.length < 32) return reply({ error: 'Missing owner key' }, 401);
  const owner = createHash('sha256').update(key).digest('hex'); // the raw key is never stored
  const param = new URL(request.url).searchParams.get('id');
  const id = Number(param);
  if (param !== null && !Number.isSafeInteger(id)) return reply({ error: 'Bad chat id' }, 400);

  try {
    const { pool } = getDatabase();

    if (request.method === 'GET' && param === null) {
      const { rows } = await pool.query('SELECT id, title, pinned FROM chats WHERE owner = $1 ORDER BY pinned DESC, id DESC LIMIT 200', [owner]);
      return reply(rows.map(r => ({ id: Number(r.id), title: r.title, pinned: r.pinned })));
    }
    if (param === null) return reply({ error: 'Chat id required' }, 400);

    if (request.method === 'GET') {
      const { rows } = await pool.query(
        'SELECT role, content, names, files, notes FROM messages WHERE owner = $1 AND chat_id = $2 ORDER BY position', [owner, id]);
      return reply(rows.map(r => ({ ...r, notes: r.notes ?? undefined })));
    }
    if (request.method === 'DELETE') {
      await pool.query('DELETE FROM chats WHERE owner = $1 AND id = $2', [owner, id]);
      return reply({ ok: true });
    }
    if (request.method === 'PATCH') {
      const { pinned } = await request.json();
      await pool.query('UPDATE chats SET pinned = $3 WHERE owner = $1 AND id = $2', [owner, id, pinned === true]);
      return reply({ ok: true });
    }
    if (request.method !== 'PUT') return reply({ error: 'Method Not Allowed' }, 405);

    const { title, messages } = await request.json();
    if (typeof title !== 'string' || !Array.isArray(messages)) return reply({ error: 'Bad chat' }, 400);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO chats (owner, id, title) VALUES ($1, $2, $3)
         ON CONFLICT (owner, id) DO UPDATE SET title = $3, updated_at = now()`, [owner, id, title.slice(0, 100)]);
      await client.query('DELETE FROM messages WHERE owner = $1 AND chat_id = $2', [owner, id]);
      for (const [i, m] of messages.entries()) {
        await client.query(
          `INSERT INTO messages (owner, chat_id, position, role, content, names, files, notes)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [owner, id, i, m.role, String(m.content), JSON.stringify(m.names || []), JSON.stringify(m.files || []), m.notes || null]);
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    return reply({ ok: true });
  } catch (err) {
    console.error('Database error:', err);
    return reply({ error: 'Database error' }, 500);
  }
};
