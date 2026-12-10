// Задание 15: «Трекер привычек» — Node.js + SQLite (node:sqlite) + JWT. Фронтенд: Vue 3 (public/).
// Таблицы: users, habits, checkins. Переменные: PORT, JWT_SECRET, DB_PATH, NODE_ENV
const path = require('node:path');
const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');
const c = require('./common');

const PORT = process.env.PORT || 3015;
if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
  console.error('Ошибка: в production нужна переменная окружения JWT_SECRET');
  process.exit(1);
}
const SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';

const db = new DatabaseSync(process.env.DB_PATH || path.join(__dirname, 'data.db'));
db.exec(`
  CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE NOT NULL, password TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS habits (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL,
    name TEXT NOT NULL, emoji TEXT NOT NULL DEFAULT '✅', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS checkins (
    habit_id INTEGER NOT NULL, date TEXT NOT NULL, PRIMARY KEY (habit_id, date)
  );
`);

// ---- даты. Клиент присылает свою локальную дату (YYYY-MM-DD), поэтому часовые пояса не ломают серии дней ----
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const toDate = (s) => new Date(s + 'T00:00:00Z');
const fmt = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => { const d = toDate(s); d.setUTCDate(d.getUTCDate() + n); return fmt(d); };
const validDate = (s) => typeof s === 'string' && DATE_RE.test(s) && !Number.isNaN(toDate(s).getTime());

function streakOf(dateSet, today) {
  let day = dateSet.has(today) ? today : addDays(today, -1); // серия не обрывается, пока сегодня ещё не отмечено
  let n = 0;
  while (dateSet.has(day)) { n++; day = addDays(day, -1); }
  return n;
}

function habitsOf(uid, today) {
  const habits = db.prepare('SELECT id, name, emoji FROM habits WHERE user_id = ? ORDER BY id').all(uid);
  return habits.map((h) => {
    const dates = new Set(db.prepare('SELECT date FROM checkins WHERE habit_id = ?').all(h.id).map((r) => r.date));
    return { ...h, doneToday: dates.has(today), streak: streakOf(dates, today), total: dates.size };
  });
}

function statsOf(uid, today) {
  const from30 = addDays(today, -29);
  const habits = db.prepare('SELECT id, name, emoji FROM habits WHERE user_id = ?').all(uid);
  const weekdays = [0, 0, 0, 0, 0, 0, 0]; // Пн..Вс, за последние 90 дней
  const from90 = addDays(today, -89);
  const perHabit = habits.map((h) => {
    const rows = db.prepare('SELECT date FROM checkins WHERE habit_id = ? AND date >= ? AND date <= ?').all(h.id, from90, today);
    rows.forEach((r) => { weekdays[(toDate(r.date).getUTCDay() + 6) % 7]++; });
    const last30 = rows.filter((r) => r.date >= from30).length;
    return { id: h.id, name: h.name, emoji: h.emoji, last30, percent: Math.round((last30 / 30) * 100) };
  });
  return { weekdays, habits: perHabit, totalCheckins: weekdays.reduce((a, b) => a + b, 0) };
}

const PUBLIC = path.join(__dirname, 'public');

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  console.log(req.method, p);
  Object.entries(c.SECURITY_HEADERS).forEach(([k, v]) => res.setHeader(k, v));

  try {
    if (p.startsWith('/api/')) {
      if (req.method === 'POST' && p === '/api/auth/register') {
        const { email, password } = await c.readBody(req);
        if (typeof email !== 'string' || !email.includes('@') || email.length > 200)
          return c.sendJson(res, 400, { error: 'Введите корректный email' });
        if (typeof password !== 'string' || password.length < 6)
          return c.sendJson(res, 400, { error: 'Пароль — минимум 6 символов' });
        const mail = email.trim().toLowerCase();
        if (db.prepare('SELECT id FROM users WHERE email = ?').get(mail))
          return c.sendJson(res, 409, { error: 'Этот email уже зарегистрирован' });
        const r = db.prepare('INSERT INTO users (email, password) VALUES (?, ?)').run(mail, c.hashPassword(password));
        return c.sendJson(res, 201, { id: Number(r.lastInsertRowid), email: mail });
      }
      if (req.method === 'POST' && p === '/api/auth/login') {
        const { email, password } = await c.readBody(req);
        const user = typeof email === 'string' ? db.prepare('SELECT * FROM users WHERE email = ?').get(email.trim().toLowerCase()) : null;
        if (!user || typeof password !== 'string' || !c.checkPassword(password, user.password))
          return c.sendJson(res, 401, { error: 'Неверный email или пароль' });
        return c.sendJson(res, 200, { token: c.signJwt({ sub: user.id, email: user.email }, SECRET, 7 * 24 * 3600), email: user.email });
      }

      // ---- ниже — только с токеном ----
      const auth = c.getUserFromReq(req, SECRET);
      if (!auth) return c.sendJson(res, 401, { error: 'Нужен вход' });
      const uid = auth.sub;
      const today = url.searchParams.get('today');

      if (req.method === 'GET' && p === '/api/habits') {
        if (!validDate(today)) return c.sendJson(res, 400, { error: 'Параметр today=YYYY-MM-DD обязателен' });
        return c.sendJson(res, 200, habitsOf(uid, today));
      }
      if (req.method === 'POST' && p === '/api/habits') {
        const { name, emoji } = await c.readBody(req);
        if (typeof name !== 'string' || !name.trim()) return c.sendJson(res, 400, { error: 'Название обязательно' });
        const r = db.prepare('INSERT INTO habits (user_id, name, emoji) VALUES (?, ?, ?)')
          .run(uid, name.trim().slice(0, 100), (typeof emoji === 'string' && emoji.trim() ? emoji.trim() : '✅').slice(0, 8));
        return c.sendJson(res, 201, { id: Number(r.lastInsertRowid) });
      }
      let m = /^\/api\/habits\/(\d+)$/.exec(p);
      if (m && req.method === 'DELETE') {
        const id = Number(m[1]);
        const r = db.prepare('DELETE FROM habits WHERE id = ? AND user_id = ?').run(id, uid);
        if (!r.changes) return c.sendJson(res, 404, { error: 'Привычка не найдена' });
        db.prepare('DELETE FROM checkins WHERE habit_id = ?').run(id);
        return c.sendJson(res, 204, null);
      }
      m = /^\/api\/habits\/(\d+)\/checkins(?:\/(\d{4}-\d{2}-\d{2}))?$/.exec(p);
      if (m) {
        const id = Number(m[1]);
        if (!db.prepare('SELECT id FROM habits WHERE id = ? AND user_id = ?').get(id, uid))
          return c.sendJson(res, 404, { error: 'Привычка не найдена' });
        if (req.method === 'POST') {
          const { date } = await c.readBody(req);
          if (!validDate(date)) return c.sendJson(res, 400, { error: 'Нужна дата YYYY-MM-DD' });
          db.prepare('INSERT OR IGNORE INTO checkins (habit_id, date) VALUES (?, ?)').run(id, date);
          return c.sendJson(res, 201, { ok: true });
        }
        if (req.method === 'DELETE' && m[2]) {
          db.prepare('DELETE FROM checkins WHERE habit_id = ? AND date = ?').run(id, m[2]);
          return c.sendJson(res, 204, null);
        }
      }
      if (req.method === 'GET' && p === '/api/stats') {
        if (!validDate(today)) return c.sendJson(res, 400, { error: 'Параметр today=YYYY-MM-DD обязателен' });
        return c.sendJson(res, 200, statsOf(uid, today));
      }
      return c.sendJson(res, 404, { error: 'Не найдено' });
    }

    if (req.method === 'GET') return c.serveStatic(req, res, PUBLIC);
    c.sendJson(res, 404, { error: 'Не найдено' });
  } catch (e) {
    c.sendJson(res, e.status || 500, { error: e.status ? e.message : 'Ошибка сервера' });
    if (!e.status) console.error(e);
  }
});

c.listen(server, PORT, [`http://localhost:${PORT}`]);
