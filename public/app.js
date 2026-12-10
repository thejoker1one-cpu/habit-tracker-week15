if (window.Vue) {
const { createApp, ref, reactive, computed, onMounted, onBeforeUnmount } = Vue;

// ---------- утилиты ----------
const pad = (n) => String(n).padStart(2, '0');
// локальная дата пользователя (не UTC!) — так серии дней не ломаются из-за часовых поясов
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

const auth = reactive({ token: localStorage.getItem('token'), email: localStorage.getItem('email') });
const route = ref(location.hash.slice(1) || '/habits');
window.addEventListener('hashchange', () => { route.value = location.hash.slice(1) || '/habits'; });
const go = (p) => { location.hash = p; };

function logout() {
  auth.token = null; auth.email = null;
  localStorage.removeItem('token'); localStorage.removeItem('email');
  go('/login');
}

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth.token) headers.Authorization = 'Bearer ' + auth.token;
  const res = await fetch('/api' + path, { ...options, headers });
  if (res.status === 401 && auth.token) { logout(); throw new Error('Сессия истекла — войдите снова'); }
  const data = res.status === 204 ? null : await res.json();
  if (!res.ok) throw new Error((data && data.error) || 'Ошибка запроса');
  return data;
}

// ---------- страницы ----------
const LoginPage = {
  template: `
    <div class="card narrow">
      <h2>{{ mode === 'login' ? 'Вход' : 'Регистрация' }}</h2>
      <form @submit.prevent="submit">
        <input v-model="email" type="email" placeholder="Email" required>
        <input v-model="password" type="password" placeholder="Пароль (мин. 6 символов)" required>
        <p class="err" v-if="error">{{ error }}</p>
        <button :disabled="busy">{{ busy ? '...' : (mode === 'login' ? 'Войти' : 'Создать аккаунт') }}</button>
      </form>
      <p class="link" @click="mode = mode === 'login' ? 'register' : 'login'">
        {{ mode === 'login' ? 'Нет аккаунта? Зарегистрироваться' : 'Уже есть аккаунт? Войти' }}
      </p>
    </div>`,
  setup() {
    const mode = ref('login'), email = ref(''), password = ref(''), error = ref(''), busy = ref(false);
    async function submit() {
      error.value = ''; busy.value = true;
      try {
        if (mode.value === 'register') {
          await api('/auth/register', { method: 'POST', body: JSON.stringify({ email: email.value, password: password.value }) });
        }
        const r = await api('/auth/login', { method: 'POST', body: JSON.stringify({ email: email.value, password: password.value }) });
        auth.token = r.token; auth.email = r.email;
        localStorage.setItem('token', r.token); localStorage.setItem('email', r.email);
        go('/habits');
      } catch (e) { error.value = e.message; } finally { busy.value = false; }
    }
    return { mode, email, password, error, busy, submit };
  },
};

const HabitsPage = {
  template: `
    <div>
      <div class="card">
        <h2>Сегодня</h2>
        <form class="inline" @submit.prevent="add">
          <input v-model="emoji" class="emoji" maxlength="4" title="Эмодзи">
          <input v-model="name" placeholder="Новая привычка (например, «Пить воду»)">
          <button>Добавить</button>
        </form>
        <p class="err" v-if="error">{{ error }}</p>
      </div>
      <p v-if="loading" class="muted">Загрузка...</p>
      <p v-else-if="!habits.length" class="muted">Привычек пока нет — добавьте первую!</p>
      <div class="habit" v-for="h in habits" :key="h.id" :class="{ done: h.doneToday }">
        <div class="hinfo">
          <span class="he">{{ h.emoji }}</span>
          <div>
            <div class="hname">{{ h.name }}</div>
            <div class="muted">🔥 Серия: {{ h.streak }} дн. · всего {{ h.total }}</div>
          </div>
        </div>
        <div class="hbtns">
          <button :class="h.doneToday ? 'secondary' : ''" @click="toggle(h)">{{ h.doneToday ? 'Отменить' : 'Выполнено ✓' }}</button>
          <button class="danger" @click="remove(h)">🗑</button>
        </div>
      </div>
    </div>`,
  setup() {
    const habits = ref([]), loading = ref(true), error = ref(''), name = ref(''), emoji = ref('✅');
    async function load() {
      try { habits.value = await api('/habits?today=' + todayStr()); error.value = ''; }
      catch (e) { error.value = e.message; } finally { loading.value = false; }
    }
    async function add() {
      if (!name.value.trim()) return;
      try {
        await api('/habits', { method: 'POST', body: JSON.stringify({ name: name.value, emoji: emoji.value }) });
        name.value = ''; await load();
      } catch (e) { error.value = e.message; }
    }
    async function toggle(h) {
      try {
        if (h.doneToday) await api(`/habits/${h.id}/checkins/${todayStr()}`, { method: 'DELETE' });
        else await api(`/habits/${h.id}/checkins`, { method: 'POST', body: JSON.stringify({ date: todayStr() }) });
        await load();
      } catch (e) { error.value = e.message; }
    }
    async function remove(h) {
      if (!confirm(`Удалить «${h.name}»?`)) return;
      try { await api('/habits/' + h.id, { method: 'DELETE' }); await load(); } catch (e) { error.value = e.message; }
    }
    onMounted(load);
    return { habits, loading, error, name, emoji, add, toggle, remove };
  },
};

const StatsPage = {
  template: `
    <div>
      <div class="card">
        <h2>Отметки по дням недели (90 дней)</h2>
        <p v-if="error" class="err">{{ error }}</p>
        <div class="bars" v-if="stats">
          <div class="bar" v-for="(n, i) in stats.weekdays" :key="i">
            <div class="fill" :style="{ height: (max ? n / max * 100 : 0) + '%' }"></div>
            <span class="num">{{ n }}</span><span class="lbl">{{ days[i] }}</span>
          </div>
        </div>
      </div>
      <div class="card" v-if="stats">
        <h2>Выполнение за 30 дней</h2>
        <p class="muted" v-if="!stats.habits.length">Нет привычек.</p>
        <div v-for="h in stats.habits" :key="h.id" class="prog">
          <div>{{ h.emoji }} {{ h.name }} — <b>{{ h.percent }}%</b> ({{ h.last30 }}/30)</div>
          <div class="track"><div class="progfill" :style="{ width: h.percent + '%' }"></div></div>
        </div>
      </div>
    </div>`,
  setup() {
    const stats = ref(null), error = ref('');
    const days = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
    const max = computed(() => (stats.value ? Math.max(...stats.value.weekdays) : 0));
    onMounted(async () => {
      try { stats.value = await api('/stats?today=' + todayStr()); } catch (e) { error.value = e.message; }
    });
    return { stats, error, days, max };
  },
};

const AboutPage = {
  template: `
    <div class="card">
      <h2>О приложении</h2>
      <p>Трекер привычек: отмечайте выполненные дела каждый день и растите серию 🔥.</p>
      <p class="muted">Стек: Vue 3 · Node.js · SQLite · JWT. Финальный проект, неделя 15.</p>
    </div>`,
};

const pages = { '/login': LoginPage, '/habits': HabitsPage, '/stats': StatsPage, '/about': AboutPage };

// ---------- приложение ----------
createApp({
  setup() {
    const current = computed(() => {
      const r = route.value;
      if (r !== '/login' && r !== '/about' && !auth.token) { setTimeout(() => go('/login'), 0); return LoginPage; } // защита маршрутов
      if (r === '/login' && auth.token) { setTimeout(() => go('/habits'), 0); }
      return pages[r] || HabitsPage;
    });
    return { current, auth, route, logout };
  },
  template: `
    <header>
      <b>🔥 Привычки</b>
      <nav>
        <template v-if="auth.token">
          <a href="#/habits" :class="{ on: route === '/habits' }">Привычки</a>
          <a href="#/stats" :class="{ on: route === '/stats' }">Статистика</a>
        </template>
        <a href="#/about" :class="{ on: route === '/about' }">О приложении</a>
        <a v-if="auth.token" href="#" @click.prevent="logout">Выйти ({{ auth.email }})</a>
        <a v-else href="#/login">Войти</a>
      </nav>
    </header>
    <main><component :is="current" :key="route"></component></main>`,
}).mount('#app');
}
