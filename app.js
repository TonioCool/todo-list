'use strict';

(() => {
  // Защита от кликджекинга: страница не работает внутри чужого фрейма.
  if (window.top !== window.self) {
    document.documentElement.classList.add('is-framed');
    return;
  }

  // ================================================================
  // Константы
  // ================================================================

  const KEYS = { tasks: 'todo-list:v2', legacy: 'todo-list:v1', settings: 'todo-list:settings' };
  const LIMITS = { text: 500, notes: 2000, tasks: 1000, search: 100, importBytes: 1024 * 1024, undo: 30 };
  const UNDO_MS = 8000;
  const LEAVE_MS = 1400;
  const RING_LENGTH = 2 * Math.PI * 19;

  const VIEWS = {
    today:     { title: 'Сегодня',       icon: 'calendar', key: '1' },
    scheduled: { title: 'Запланировано', icon: 'clock',    key: '2' },
    all:       { title: 'Все',           icon: 'tray',     key: '3' },
    flagged:   { title: 'С флажком',     icon: 'flag',     key: '4' },
    done:      { title: 'Выполнено',     icon: 'check',    key: '5' },
  };
  const VIEW_IDS = Object.keys(VIEWS);
  const THEMES = ['auto', 'light', 'dark'];
  const ACCENTS = {
    blue: 'Синий', purple: 'Фиолетовый', pink: 'Розовый', red: 'Красный',
    orange: 'Оранжевый', green: 'Зелёный', graphite: 'Графит',
  };
  const PRIORITY_NAMES = ['Нет', 'Низкий', 'Средний', 'Высокий'];

  // Иконки — статичные константы, пользовательские данные сюда не попадают.
  const ICONS = {
    calendar: 'M7 3v3M17 3v3M4 9h16M6 5h12a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z',
    clock: 'M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z',
    tray: 'M3 13h5l2 3h4l2-3h5M5.5 5h13L21 13v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5z',
    flag: 'M5 21V4M5 4h12l-2.5 4.5L17 13H5',
    check: 'M5 12.5l4.5 4.5L19 7',
    info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v6M12 7.5v.01',
    trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
    sliders: 'M4 6h9M17 6h3M15 4v4M4 12h3M11 12h9M9 10v4M4 18h11M19 18h1M17 16v4',
    keyboard: 'M4 6h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1zM7 10h.01M11 10h.01M15 10h.01M8 14h8',
    note: 'M7 4h10a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM9 9h6M9 13h4',
    download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
    upload: 'M12 20V9M7 14l5-5 5 5M5 4h14',
    bang: 'M12 5v9M12 18.5v.01',
  };

  // ================================================================
  // Утилиты: DOM без innerHTML
  // ================================================================

  const $ = (id) => document.getElementById(id);

  function el(tag, props = {}, children = []) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'dataset') Object.assign(node.dataset, value);
      else if (key === 'className' || key === 'textContent' || key === 'type' || key === 'value' ||
               key === 'checked' || key === 'maxLength' || key === 'tabIndex') node[key] = value;
      else node.setAttribute(key, value === true ? '' : String(value));
    }
    for (const child of children) if (child) node.append(child);
    return node;
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';
  function icon(name) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', ICONS[name] || '');
    svg.append(path);
    return svg;
  }

  // ================================================================
  // Валидация и очистка данных
  // ================================================================

  // Управляющие символы, невидимые символы и символы смены направления текста
  // (последние позволяют визуально подменять текст — «Trojan Source»).
  const UNSAFE_INLINE = /[\u0000-\u001F\u007F-\u009F​-‏‪-‮⁠-⁩﻿]/g;
  const UNSAFE_MULTILINE = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F​-‏‪-‮⁠-⁩﻿]/g;

  function cleanText(value, max = LIMITS.text) {
    if (typeof value !== 'string') return '';
    return value.replace(UNSAFE_INLINE, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  }

  function cleanNotes(value) {
    if (typeof value !== 'string') return '';
    return value
      .replace(/\r\n?/g, '\n')
      .replace(UNSAFE_MULTILINE, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
      .slice(0, LIMITS.notes);
  }

  const ID_RE = /^[A-Za-z0-9-]{1,64}$/;
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const MIN_TS = Date.UTC(2000, 0, 1);
  const MAX_TS = Date.UTC(2101, 0, 1);

  const pad = (n) => String(n).padStart(2, '0');
  const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseISO = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d, 12); };
  const todayISO = () => isoDate(new Date());
  function addDaysISO(n) {
    const d = new Date();
    d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() + n);
    return isoDate(d);
  }
  function isValidISO(s) {
    if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
    const d = parseISO(s);
    return isoDate(d) === s && d.getFullYear() >= 2000 && d.getFullYear() <= 2100;
  }
  const dayDiff = (s) => Math.round((parseISO(s) - parseISO(todayISO())) / 86400000);
  const validTs = (v) => (Number.isFinite(v) && v >= MIN_TS && v <= MAX_TS ? Math.floor(v) : null);

  function makeId() {
    if (window.crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  // Любые внешние данные (localStorage, импортируемый файл) считаются недоверенными.
  // Из них собирается НОВЫЙ объект только с известными полями нужного типа —
  // посторонние ключи (в т. ч. __proto__) никуда не копируются.
  function sanitizeTask(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const text = cleanText(raw.text);
    if (!text) return null;
    const done = raw.done === true;
    const priority = Number.isInteger(raw.priority) && raw.priority >= 0 && raw.priority <= 3 ? raw.priority : 0;
    return {
      id: typeof raw.id === 'string' && ID_RE.test(raw.id) ? raw.id : makeId(),
      text,
      notes: cleanNotes(raw.notes),
      done,
      flagged: raw.flagged === true,
      priority,
      due: isValidISO(raw.due) ? raw.due : null,
      createdAt: validTs(raw.createdAt) || Date.now(),
      doneAt: done ? validTs(raw.doneAt) || Date.now() : null,
    };
  }

  function sanitizeList(list, existingIds = new Set()) {
    const ids = new Set(existingIds);
    const result = [];
    for (const raw of list) {
      if (result.length + existingIds.size >= LIMITS.tasks) break;
      const task = sanitizeTask(raw);
      if (!task) continue;
      if (ids.has(task.id)) task.id = makeId();
      ids.add(task.id);
      result.push(task);
    }
    return result;
  }

  const serialize = ({ id, text, notes, done, flagged, priority, due, createdAt, doneAt }) =>
    ({ id, text, notes, done, flagged, priority, due, createdAt, doneAt });

  // ================================================================
  // Хранилище
  // ================================================================

  const storage = (() => {
    try {
      const s = window.localStorage;
      const probe = '__todo_probe__';
      s.setItem(probe, '1');
      s.removeItem(probe);
      return s;
    } catch {
      return null;
    }
  })();

  function readJSON(key) {
    if (!storage) return null;
    try {
      const raw = storage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function loadTasks() {
    let data = readJSON(KEYS.tasks);
    if (data === null) data = readJSON(KEYS.legacy); // миграция с первой версии
    return Array.isArray(data) ? sanitizeList(data) : [];
  }

  let saveErrorShown = false;
  function saveTasks() {
    if (!storage) return;
    try {
      storage.setItem(KEYS.tasks, JSON.stringify(tasks.map(serialize)));
      saveErrorShown = false;
    } catch {
      if (!saveErrorShown) showToast('Не удалось сохранить: хранилище браузера переполнено или недоступно');
      saveErrorShown = true;
    }
  }

  function loadSettings() {
    const raw = readJSON(KEYS.settings);
    const s = raw && typeof raw === 'object' ? raw : {};
    return {
      theme: THEMES.includes(s.theme) ? s.theme : 'auto',
      accent: Object.prototype.hasOwnProperty.call(ACCENTS, s.accent) ? s.accent : 'blue',
      view: VIEW_IDS.includes(s.view) ? s.view : 'today',
    };
  }

  function saveSettings() {
    if (!storage) return;
    try { storage.setItem(KEYS.settings, JSON.stringify(settings)); } catch { /* не критично */ }
  }

  // ================================================================
  // Состояние
  // ================================================================

  let tasks = loadTasks();
  let settings = loadSettings();
  let query = '';
  let editingId = null;
  let detailId = null;
  let newId = null;
  let undoStack = [];
  let toastTimer = 0;
  let lastToday = todayISO();
  const leaving = new Map(); // id → таймер: только что выполненные задачи ненадолго остаются на месте

  const els = {
    content: $('content'),
    tiles: $('tiles'),
    search: $('search'),
    title: $('view-title'),
    subtitle: $('view-subtitle'),
    ring: $('ring'),
    ringLabel: $('ring-label'),
    form: $('add-form'),
    input: $('new-task'),
    addButton: $('add-button'),
    preview: $('add-preview'),
    groups: $('groups'),
    empty: $('empty'),
    emptyText: $('empty-text'),
    footer: $('content-footer'),
    clearDone: $('clear-done'),
    toast: $('toast'),
    toastText: $('toast-text'),
    toastUndo: $('toast-undo'),
    confetti: $('confetti'),
    detail: $('detail'),
    dTitle: $('d-title'),
    dNotes: $('d-notes'),
    dDue: $('d-due'),
    dDueChips: $('d-due-chips'),
    dFlag: $('d-flag'),
    dPriority: $('d-priority'),
    dMeta: $('d-meta'),
    dDelete: $('d-delete'),
    settings: $('settings'),
    themeControl: $('theme-control'),
    themeNote: $('theme-note'),
    accentControl: $('accent-control'),
    shortcuts: $('shortcuts'),
    importFile: $('import-file'),
  };

  const findTask = (id) => tasks.find((t) => t.id === id);

  // ================================================================
  // Изменение данных
  // ================================================================

  function pushUndo() {
    undoStack.push(tasks);
    if (undoStack.length > LIMITS.undo) undoStack.shift();
  }

  // tasks никогда не мутируется: каждое изменение создаёт новый массив,
  // поэтому для отмены достаточно хранить ссылки на прошлые версии.
  function commit(next, undoMessage) {
    if (undoMessage) pushUndo();
    tasks = next;
    saveTasks();
    render();
    if (undoMessage) showToast(undoMessage, true);
  }

  function patchTask(id, patch, options = {}) {
    let changed = false;
    const next = tasks.map((t) => {
      if (t.id !== id) return t;
      changed = true;
      return { ...t, ...patch };
    });
    if (!changed) return;
    if (options.undo) pushUndo();
    tasks = next;
    saveTasks();
    if (options.render !== false) render();
  }

  function undo() {
    const prev = undoStack.pop();
    if (!prev) return false;
    tasks = prev;
    saveTasks();
    hideToast();
    if (detailId && !findTask(detailId)) els.detail.close();
    render();
    return true;
  }

  // ---------- Быстрый ввод: «Купить хлеб завтра !! #флаг» ----------

  const WEEKDAYS = [
    ['вс', 'воскресенье'], ['пн', 'понедельник'], ['вт', 'вторник'], ['ср', 'среда', 'среду'],
    ['чт', 'четверг'], ['пт', 'пятница', 'пятницу'], ['сб', 'суббота', 'субботу'],
  ];
  const RELATIVE = { 'сегодня': 0, 'завтра': 1, 'послезавтра': 2 };

  function parseQuick(input) {
    const words = cleanText(input).split(' ');
    let due = null;
    let priority = 0;
    let flagged = false;
    const rest = [];

    for (let i = 0; i < words.length; i++) {
      const raw = words[i];
      const w = raw.toLowerCase();
      if (!due && Object.prototype.hasOwnProperty.call(RELATIVE, w)) { due = addDaysISO(RELATIVE[w]); continue; }
      if (!due) {
        const wd = WEEKDAYS.findIndex((names) => names.includes(w));
        if (wd !== -1) {
          due = addDaysISO((wd - new Date().getDay() + 7) % 7);
          if (rest.length && /^(в|во)$/i.test(rest[rest.length - 1])) rest.pop();
          continue;
        }
        const m = w.match(/^(\d{1,2})\.(\d{1,2})(?:\.(\d{2}|\d{4}))?$/);
        if (m) {
          const now = new Date();
          let year = m[3] ? Number(m[3].length === 2 ? `20${m[3]}` : m[3]) : now.getFullYear();
          let iso = `${year}-${pad(Number(m[2]))}-${pad(Number(m[1]))}`;
          if (isValidISO(iso) && !m[3] && dayDiff(iso) < 0) iso = `${year + 1}-${pad(Number(m[2]))}-${pad(Number(m[1]))}`;
          if (isValidISO(iso)) { due = iso; continue; }
        }
      }
      if (!priority && /^!{1,3}$/.test(w)) { priority = w.length; continue; }
      if (!flagged && (w === '#флаг' || w === '#flag')) { flagged = true; continue; }
      rest.push(raw);
    }

    const text = rest.join(' ');
    // Если кроме служебных слов ничего нет — считаем весь ввод текстом задачи.
    if (!text) return { text: cleanText(input), due: null, priority: 0, flagged: false };
    return { text, due, priority, flagged };
  }

  function addTask(value) {
    const parsed = parseQuick(value);
    if (!parsed.text) return;
    if (tasks.length >= LIMITS.tasks) {
      showToast(`Максимум ${LIMITS.tasks} задач. Удалите ненужные, чтобы добавить новые.`);
      return;
    }
    const view = currentView();
    const task = {
      id: makeId(),
      text: parsed.text,
      notes: '',
      done: false,
      flagged: parsed.flagged || view === 'flagged',
      priority: parsed.priority,
      due: parsed.due || (view === 'today' || view === 'scheduled' ? todayISO() : null),
      createdAt: Date.now(),
      doneAt: null,
    };
    newId = task.id;
    if (view === 'done' || query) {
      query = '';
      els.search.value = '';
      settings.view = task.due === todayISO() ? 'today' : 'all';
      saveSettings();
    }
    commit([task, ...tasks]);
    els.input.value = '';
    updateComposer();
    // Задача не попала в текущий список — подсказываем, где её искать.
    if (!tasksForView(currentView()).some((t) => t.id === task.id)) {
      const where = task.due ? `«Запланировано» · ${dateLabel(task.due)}` : '«Все»';
      showToast(`Задача добавлена в ${where}`);
    }
  }

  function toggleTask(id) {
    const task = findTask(id);
    if (!task) return;
    const done = !task.done;
    if (done && currentView() !== 'done') {
      clearTimeout(leaving.get(id));
      leaving.set(id, setTimeout(() => { leaving.delete(id); render(); }, LEAVE_MS));
    } else {
      clearTimeout(leaving.get(id));
      leaving.delete(id);
    }
    patchTask(id, { done, doneAt: done ? Date.now() : null });
    if (done) maybeCelebrate();
  }

  function removeTask(id) {
    const task = findTask(id);
    if (!task) return;
    if (editingId === id) editingId = null;
    if (detailId === id) els.detail.close();
    commit(tasks.filter((t) => t.id !== id), `Удалено: «${task.text}»`);
  }

  function clearDone() {
    const count = tasks.filter((t) => t.done).length;
    if (count) commit(tasks.filter((t) => !t.done), `Удалено выполненных: ${count}`);
  }

  function deleteAll() {
    if (!tasks.length) return showToast('Список и так пуст');
    const count = tasks.length;
    els.settings.close();
    commit([], `Удалено задач: ${count}`);
  }

  function moveTask(id, targetId, after) {
    if (id === targetId) return;
    const moving = findTask(id);
    if (!moving) return;
    const rest = tasks.filter((t) => t.id !== id);
    const index = rest.findIndex((t) => t.id === targetId);
    if (index === -1) return;
    rest.splice(index + (after ? 1 : 0), 0, moving);
    tasks = rest;
    saveTasks();
    render();
  }

  // ================================================================
  // Выборки
  // ================================================================

  const currentView = () => (query ? 'search' : settings.view);
  const isVisibleActive = (t) => !t.done || leaving.has(t.id);

  function tasksForView(view) {
    const today = todayISO();
    switch (view) {
      case 'today': return tasks.filter((t) => isVisibleActive(t) && t.due && t.due <= today);
      case 'scheduled': return tasks.filter((t) => isVisibleActive(t) && t.due)
        .sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0));
      case 'flagged': return tasks.filter((t) => isVisibleActive(t) && t.flagged);
      case 'done': return tasks.filter((t) => t.done).sort((a, b) => b.doneAt - a.doneAt);
      case 'search': {
        const q = query.toLowerCase();
        const found = tasks.filter((t) => t.text.toLowerCase().includes(q) || t.notes.toLowerCase().includes(q));
        return [...found.filter((t) => !t.done), ...found.filter((t) => t.done)];
      }
      default: return tasks.filter(isVisibleActive);
    }
  }

  function countFor(view) {
    const today = todayISO();
    switch (view) {
      case 'today': return tasks.filter((t) => !t.done && t.due && t.due <= today).length;
      case 'scheduled': return tasks.filter((t) => !t.done && t.due).length;
      case 'flagged': return tasks.filter((t) => !t.done && t.flagged).length;
      case 'done': return tasks.filter((t) => t.done).length;
      default: return tasks.filter((t) => !t.done).length;
    }
  }

  // Прогресс: какая доля задач этого списка уже выполнена.
  function progressFor(view) {
    const today = todayISO();
    let scope;
    switch (view) {
      case 'today': scope = tasks.filter((t) => t.due && (t.due <= today) && (!t.done || isoDate(new Date(t.doneAt)) === today)); break;
      case 'scheduled': scope = tasks.filter((t) => t.due); break;
      case 'flagged': scope = tasks.filter((t) => t.flagged); break;
      case 'done': return null;
      case 'search': return null;
      default: scope = tasks;
    }
    if (!scope.length) return null;
    return { done: scope.filter((t) => t.done).length, total: scope.length };
  }

  const canReorder = (view) => view === 'all' || view === 'today' || view === 'flagged';

  // ================================================================
  // Форматирование
  // ================================================================

  const plural = new Intl.PluralRules('ru-RU');
  const pluralize = (n, forms) => forms[plural.select(n)] || forms.many;
  const TASK_FORMS = { one: 'задача', few: 'задачи', many: 'задач', other: 'задачи' };
  const fmtWeekday = new Intl.DateTimeFormat('ru-RU', { weekday: 'long' });
  const fmtDay = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' });
  const fmtDayYear = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
  const fmtFull = new Intl.DateTimeFormat('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' });
  const fmtStamp = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);

  function dateLabel(iso) {
    const diff = dayDiff(iso);
    if (diff === 0) return 'Сегодня';
    if (diff === 1) return 'Завтра';
    if (diff === -1) return 'Вчера';
    if (diff > 1 && diff < 7) return capitalize(fmtWeekday.format(parseISO(iso)));
    const d = parseISO(iso);
    return d.getFullYear() === new Date().getFullYear() ? fmtDay.format(d) : fmtDayYear.format(d);
  }

  function remainingText(n) {
    if (!n) return 'Всё сделано';
    return `${plural.select(n) === 'one' ? 'Осталась' : 'Осталось'} ${n} ${pluralize(n, TASK_FORMS)}`;
  }

  // ================================================================
  // Отрисовка
  // ================================================================

  function renderTiles() {
    const current = currentView();
    if (!els.tiles.childElementCount) {
      for (const id of VIEW_IDS) {
        els.tiles.append(el('button', {
          type: 'button',
          className: `tile tile--${id}`,
          dataset: { view: id },
          'aria-keyshortcuts': VIEWS[id].key,
        }, [
          el('span', { className: 'tile__icon' }, [icon(VIEWS[id].icon)]),
          el('span', { className: 'tile__count' }),
          el('span', { className: 'tile__label', textContent: VIEWS[id].title }),
        ]));
      }
    }
    for (const tile of els.tiles.children) {
      const id = tile.dataset.view;
      const count = countFor(id);
      tile.querySelector('.tile__count').textContent = String(count);
      tile.setAttribute('aria-label', `${VIEWS[id].title}: ${count}`);
      if (id === current) tile.setAttribute('aria-current', 'page');
      else tile.removeAttribute('aria-current');
    }
  }

  function renderHeader(view) {
    els.content.dataset.view = view;
    if (view === 'search') {
      els.title.textContent = 'Поиск';
      const n = tasksForView('search').length;
      els.subtitle.textContent = n ? `Найдено: ${n}` : `Ничего не найдено по запросу «${query}»`;
    } else {
      els.title.textContent = VIEWS[view].title;
      if (view === 'today') els.subtitle.textContent = capitalize(fmtFull.format(new Date()));
      else if (view === 'done') {
        const n = countFor('done');
        els.subtitle.textContent = n ? `${n} ${pluralize(n, TASK_FORMS)}` : '';
      } else els.subtitle.textContent = tasks.length ? remainingText(countFor(view)) : '';
    }
    document.title = view === 'search' ? 'Поиск — Задачи' : `${VIEWS[view].title} — Задачи`;

    const progress = progressFor(view);
    els.ring.hidden = !progress;
    if (progress) {
      const ratio = progress.done / progress.total;
      els.ring.style.setProperty('--ring-offset', String(RING_LENGTH * (1 - ratio)));
      els.ringLabel.textContent = `${progress.done}/${progress.total}`;
      els.ring.setAttribute('aria-label', `Выполнено ${progress.done} из ${progress.total}`);
    }
  }

  function groupTasks(view, list) {
    if (view === 'scheduled') {
      const today = todayISO();
      const groups = [];
      const overdue = list.filter((t) => t.due < today);
      if (overdue.length) groups.push({ title: 'Просрочено', overdue: true, items: overdue });
      const byDate = new Map();
      for (const t of list) {
        if (t.due < today) continue;
        if (!byDate.has(t.due)) byDate.set(t.due, []);
        byDate.get(t.due).push(t);
      }
      for (const [due, items] of byDate) groups.push({ title: dateLabel(due), items });
      return groups;
    }
    if (view === 'today') {
      const today = todayISO();
      const overdue = list.filter((t) => t.due < today);
      if (!overdue.length) return [{ items: list }];
      return [
        { title: 'Просрочено', overdue: true, items: overdue },
        { title: 'Сегодня', items: list.filter((t) => t.due >= today) },
      ].filter((g) => g.items.length);
    }
    if (view === 'search') {
      const active = list.filter((t) => !t.done);
      const done = list.filter((t) => t.done);
      return [
        { title: active.length && done.length ? 'Активные' : '', items: active },
        { title: 'Выполненные', items: done },
      ].filter((g) => g.items.length);
    }
    return [{ items: list }];
  }

  function renderItem(task, view) {
    const today = todayISO();
    const classes = ['item'];
    if (task.done) classes.push('is-done');
    if (leaving.has(task.id)) classes.push('is-leaving');
    if (task.id === newId) classes.push('is-new');
    if (task.priority) classes.push(`is-priority-${task.priority}`);

    const line = el('div', { className: 'item__line' });
    if (task.priority) {
      line.append(el('span', {
        className: 'item__priority',
        textContent: '!'.repeat(task.priority),
        title: `Приоритет: ${PRIORITY_NAMES[task.priority].toLowerCase()}`,
      }));
    }
    if (task.id === editingId) {
      line.append(el('input', {
        type: 'text', className: 'item__edit', value: task.text, maxLength: LIMITS.text,
        enterkeyhint: 'done', 'aria-label': 'Изменить задачу', dataset: { role: 'edit' },
      }));
    } else {
      line.append(el('button', {
        type: 'button', className: 'item__text', textContent: task.text, dataset: { role: 'text' },
      }));
    }

    const meta = el('div', { className: 'item__meta' });
    const dateIsObvious = (view === 'scheduled' && task.due >= today) || (view === 'today' && task.due === today);
    if (task.due && !dateIsObvious) {
      const cls = task.due < today ? 'meta meta--overdue' : task.due === today ? 'meta meta--today' : 'meta';
      meta.append(el('span', { className: cls }, [icon('calendar'), document.createTextNode(dateLabel(task.due))]));
    }
    if (task.flagged) meta.append(el('span', { className: 'meta meta--flag', title: 'С флажком' }, [icon('flag')]));
    if (task.notes) {
      const firstLine = task.notes.split('\n')[0].slice(0, 120);
      meta.append(el('span', { className: 'meta meta--notes' }, [icon('note'), document.createTextNode(firstLine)]));
    }
    if (view === 'done' && task.doneAt) {
      meta.append(el('span', { className: 'meta', textContent: `Выполнено ${fmtStamp.format(new Date(task.doneAt))}` }));
    }

    const actions = el('div', { className: 'item__actions' }, [
      el('button', {
        type: 'button', className: 'icon-button icon-button--info', title: 'Подробно',
        'aria-label': `Подробно: ${task.text}`, dataset: { role: 'info' },
      }, [icon('info')]),
      el('button', {
        type: 'button', className: 'icon-button icon-button--delete', title: 'Удалить',
        'aria-label': `Удалить: ${task.text}`, dataset: { role: 'delete' },
      }, [icon('trash')]),
      canReorder(view) && !task.done ? el('button', {
        type: 'button', className: 'icon-button icon-button--grip', title: 'Перетащите, чтобы изменить порядок',
        'aria-label': `Переместить: ${task.text}. Используйте Alt и стрелки`, dataset: { role: 'grip' },
      }, [el('span', { className: 'grip' })]) : null,
    ]);

    return el('li', { className: classes.join(' '), dataset: { id: task.id } }, [
      el('input', {
        type: 'checkbox', className: 'check', checked: task.done,
        'aria-label': `${task.done ? 'Снять отметку' : 'Отметить выполненной'}: ${task.text}`,
        dataset: { role: 'check' },
      }),
      el('div', { className: 'item__body' }, [line, meta]),
      actions,
    ]);
  }

  function emptyMessage(view) {
    if (view === 'search') return 'Ничего не найдено';
    if (!tasks.length) return 'Задач пока нет. Добавьте первую в поле выше.';
    return {
      today: 'На сегодня всё сделано',
      scheduled: 'Нет задач с датой',
      flagged: 'Нет задач с флажком',
      done: 'Выполненных задач пока нет',
      all: 'Все задачи выполнены',
    }[view];
  }

  function render() {
    // Запоминаем фокус, чтобы вернуть его после перерисовки (для клавиатуры и дикторов).
    const active = document.activeElement;
    const activeItem = active && active.closest ? active.closest('.item') : null;
    const focusId = activeItem ? activeItem.dataset.id : null;
    const focusRole = active && active.dataset ? active.dataset.role : null;

    const view = currentView();
    renderTiles();
    renderHeader(view);

    const list = tasksForView(view);
    const frag = document.createDocumentFragment();
    for (const group of groupTasks(view, list)) {
      const section = el('section', { className: 'group' });
      if (group.title) {
        section.append(el('h2', { className: `group__title${group.overdue ? ' group__title--overdue' : ''}` }, [
          document.createTextNode(group.title),
          el('span', { className: 'group__count', textContent: String(group.items.length) }),
        ]));
      }
      const ul = el('ul', { className: 'list' });
      for (const task of group.items) ul.append(renderItem(task, view));
      section.append(ul);
      frag.append(section);
    }
    els.groups.replaceChildren(frag);

    els.empty.hidden = list.length > 0;
    els.emptyText.textContent = emptyMessage(view);
    els.footer.hidden = !(view === 'done' && list.length);

    newId = null;

    if (editingId) {
      const input = els.groups.querySelector('[data-role="edit"]');
      if (input) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
    } else if (focusId && focusRole) {
      focusInItem(focusId, focusRole);
    }
  }

  function findItem(id) {
    for (const li of els.groups.querySelectorAll('.item')) if (li.dataset.id === id) return li;
    return null;
  }

  function focusInItem(id, role) {
    const li = findItem(id);
    const target = li && li.querySelector(`[data-role="${role}"]`);
    if (target) target.focus();
  }

  // ---------- Превью быстрого ввода ----------

  function updateComposer() {
    const value = els.input.value;
    els.addButton.disabled = !cleanText(value);
    const parsed = parseQuick(value);
    const tags = [];
    if (parsed.text && parsed.text !== cleanText(value)) {
      if (parsed.due) tags.push(el('span', { className: 'tag tag--date' }, [icon('calendar'), document.createTextNode(dateLabel(parsed.due))]));
      if (parsed.priority) tags.push(el('span', { className: 'tag', textContent: `${'!'.repeat(parsed.priority)} ${PRIORITY_NAMES[parsed.priority]}` }));
      if (parsed.flagged) tags.push(el('span', { className: 'tag tag--flag' }, [icon('flag'), document.createTextNode('Флажок')]));
    }
    els.preview.replaceChildren(...tags);
  }

  // ================================================================
  // Уведомления и конфетти
  // ================================================================

  function showToast(text, withUndo = false) {
    clearTimeout(toastTimer);
    els.toastText.textContent = text;
    els.toastUndo.hidden = !withUndo;
    els.toast.hidden = false;
    toastTimer = setTimeout(hideToast, UNDO_MS);
  }

  function hideToast() {
    clearTimeout(toastTimer);
    els.toast.hidden = true;
  }

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const CONFETTI_COLORS = ['--blue', '--red', '--orange', '--green', '--purple', '--pink'];

  function maybeCelebrate() {
    const view = currentView();
    if (view !== 'today' && view !== 'all' && view !== 'flagged') return;
    if (countFor(view) !== 0 || reducedMotion.matches) return;
    const pieces = [];
    for (let i = 0; i < 70; i++) {
      const piece = el('span', { className: 'confetti__piece' });
      piece.style.setProperty('--x', `${Math.random() * 100}vw`);
      piece.style.setProperty('--dx', `${(Math.random() - 0.5) * 30}vw`);
      piece.style.setProperty('--r', `${(Math.random() - 0.5) * 1440}deg`);
      piece.style.setProperty('--d', `${1.6 + Math.random() * 1.4}s`);
      piece.style.setProperty('--delay', `${Math.random() * 0.3}s`);
      piece.style.setProperty('--c', `var(${CONFETTI_COLORS[i % CONFETTI_COLORS.length]})`);
      pieces.push(piece);
    }
    els.confetti.replaceChildren(...pieces);
    setTimeout(() => els.confetti.replaceChildren(), 3500);
  }

  // ================================================================
  // Инлайн-редактирование
  // ================================================================

  function startEdit(id) {
    editingId = id;
    render();
  }

  // Перерисовывается только одна строка: клик по другой задаче при этом не теряется.
  function finishEdit(id, value, cancel, refocus) {
    if (editingId !== id) return;
    editingId = null;
    const task = findTask(id);
    if (!task) return render();
    const text = cleanText(value);
    if (!cancel && !text) return removeTask(id);
    let shown = task;
    if (!cancel && text !== task.text) {
      shown = { ...task, text };
      tasks = tasks.map((t) => (t.id === id ? shown : t));
      saveTasks();
    }
    const li = findItem(id);
    if (li) li.replaceWith(renderItem(shown, currentView()));
    if (refocus) focusInItem(id, 'text');
  }

  // ================================================================
  // Лист «Подробно»
  // ================================================================

  function openDetail(id) {
    const task = findTask(id);
    if (!task) return;
    if (editingId) finishEdit(editingId, findItem(editingId)?.querySelector('[data-role="edit"]')?.value ?? '', false, false);
    detailId = id;
    els.dTitle.value = task.text;
    els.dNotes.value = task.notes;
    els.dFlag.checked = task.flagged;
    syncDetailControls(task);
    els.detail.showModal();
    els.dTitle.focus();
  }

  function syncDetailControls(task) {
    els.dDue.value = task.due || '';
    for (const chip of els.dDueChips.children) {
      const v = chip.dataset.due;
      const target = v === 'none' ? null : addDaysISO(Number(v));
      chip.setAttribute('aria-pressed', String(task.due === target));
    }
    for (const btn of els.dPriority.children) {
      const selected = Number(btn.dataset.priority) === task.priority;
      btn.setAttribute('aria-checked', String(selected));
      btn.tabIndex = selected ? 0 : -1;
    }
    const parts = [`Создано ${fmtStamp.format(new Date(task.createdAt))}`];
    if (task.done && task.doneAt) parts.push(`выполнено ${fmtStamp.format(new Date(task.doneAt))}`);
    els.dMeta.textContent = parts.join(' · ');
  }

  function patchDetail(patch) {
    if (!detailId) return;
    patchTask(detailId, patch);
    const task = findTask(detailId);
    if (task) syncDetailControls(task);
  }

  els.dTitle.addEventListener('input', () => {
    const text = cleanText(els.dTitle.value);
    if (text) patchDetail({ text });
  });
  els.dNotes.addEventListener('input', () => patchDetail({ notes: cleanNotes(els.dNotes.value) }));
  els.dDue.addEventListener('change', () => patchDetail({ due: isValidISO(els.dDue.value) ? els.dDue.value : null }));
  els.dFlag.addEventListener('change', () => patchDetail({ flagged: els.dFlag.checked }));
  els.dDueChips.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-due]');
    if (!chip) return;
    patchDetail({ due: chip.dataset.due === 'none' ? null : addDaysISO(Number(chip.dataset.due)) });
  });
  els.dPriority.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-priority]');
    if (btn) patchDetail({ priority: Number(btn.dataset.priority) });
  });
  els.dDelete.addEventListener('click', () => { if (detailId) removeTask(detailId); });
  els.detail.addEventListener('close', () => {
    const id = detailId;
    detailId = null;
    const task = id && findTask(id);
    if (task) {
      // Если поле названия очистили — оставляем последнее непустое название.
      els.dTitle.value = task.text;
      focusInItem(id, 'info');
    }
  });

  // ================================================================
  // Настройки
  // ================================================================

  // Время суток по местным часам: от него зависят фон и тема в режиме «Авто»
  const PHASES = {
    morning: { label: 'утро', dark: false },
    day: { label: 'день', dark: false },
    evening: { label: 'вечер', dark: true },
    night: { label: 'ночь', dark: true },
  };

  function dayPhase(date = new Date()) {
    const h = date.getHours();
    if (h >= 5 && h < 11) return 'morning';
    if (h >= 11 && h < 17) return 'day';
    if (h >= 17 && h < 21) return 'evening';
    return 'night';
  }

  let currentPhase = dayPhase();

  function applySettings() {
    const root = document.documentElement;
    const phase = PHASES[currentPhase];
    const dark = settings.theme === 'dark' || (settings.theme === 'auto' && phase.dark);
    root.dataset.phase = currentPhase;
    root.dataset.theme = dark ? 'dark' : 'light';
    root.dataset.accent = settings.accent;
    els.themeNote.textContent = settings.theme === 'auto'
      ? `Светлое утром и днём, тёмное вечером и ночью. Сейчас ${phase.label}.`
      : 'Фон всё равно меняется по времени суток.';
    for (const btn of els.themeControl.children) {
      const selected = btn.dataset.themeValue === settings.theme;
      btn.setAttribute('aria-checked', String(selected));
      btn.tabIndex = selected ? 0 : -1;
    }
    for (const sw of els.accentControl.children) {
      const selected = sw.dataset.accent === settings.accent;
      sw.setAttribute('aria-checked', String(selected));
      sw.tabIndex = selected ? 0 : -1;
    }
  }

  for (const [id, name] of Object.entries(ACCENTS)) {
    els.accentControl.append(el('button', {
      type: 'button', className: `swatch swatch--${id}`, role: 'radio',
      'aria-label': name, title: name, dataset: { accent: id },
    }));
  }

  els.themeControl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-theme-value]');
    if (!btn || !THEMES.includes(btn.dataset.themeValue)) return;
    settings.theme = btn.dataset.themeValue;
    saveSettings();
    applySettings();
  });
  els.accentControl.addEventListener('click', (e) => {
    const sw = e.target.closest('[data-accent]');
    if (!sw || !Object.prototype.hasOwnProperty.call(ACCENTS, sw.dataset.accent)) return;
    settings.accent = sw.dataset.accent;
    saveSettings();
    applySettings();
  });

  // Стрелки внутри групп radio-кнопок (тема, акцент, приоритет)
  for (const group of [els.themeControl, els.accentControl, els.dPriority]) {
    group.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
      e.preventDefault();
      const items = [...group.children];
      const i = items.indexOf(document.activeElement);
      const step = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
      const next = items[(Math.max(i, 0) + step + items.length) % items.length];
      next.click();
      next.focus();
    });
  }

  // ---------- Экспорт / импорт ----------

  function exportTasks() {
    const data = { app: 'todo-list', version: 2, exportedAt: new Date().toISOString(), tasks: tasks.map(serialize) };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = el('a', { href: url, download: `tasks-${todayISO()}.json` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`Экспортировано: ${tasks.length} ${pluralize(tasks.length, TASK_FORMS)}`);
  }

  async function importTasks(file) {
    if (!file) return;
    if (file.size > LIMITS.importBytes) return showToast('Файл слишком большой: максимум 1 МБ');
    let data;
    try {
      data = JSON.parse(await file.text());
    } catch {
      return showToast('Не удалось прочитать файл: это не JSON');
    }
    const list = Array.isArray(data) ? data : data && Array.isArray(data.tasks) ? data.tasks : null;
    if (!list) return showToast('В файле нет списка задач');

    const existingIds = new Set(tasks.map((t) => t.id));
    const existingKeys = new Set(tasks.map((t) => `${t.text}\u0000${t.due || ''}`));
    const imported = sanitizeList(list, existingIds).filter((t) => {
      const key = `${t.text}\u0000${t.due || ''}`;
      if (existingKeys.has(key)) return false; // такая задача уже есть
      existingKeys.add(key);
      return true;
    });
    if (!imported.length) return showToast('Новых задач в файле не найдено');
    els.settings.close();
    commit([...tasks, ...imported], `Импортировано: ${imported.length} ${pluralize(imported.length, TASK_FORMS)}`);
  }

  // ================================================================
  // События
  // ================================================================

  function setView(view) {
    if (!VIEW_IDS.includes(view)) return;
    settings.view = view;
    saveSettings();
    if (query) {
      query = '';
      els.search.value = '';
    }
    editingId = null;
    render();
  }

  els.tiles.addEventListener('click', (e) => {
    const tile = e.target.closest('[data-view]');
    if (!tile) return;
    setView(tile.dataset.view);
    // На узком экране плитки стоят над списком — сразу показываем выбранный список.
    if (window.matchMedia('(max-width: 879px)').matches) {
      els.content.scrollIntoView({ behavior: reducedMotion.matches ? 'auto' : 'smooth', block: 'start' });
    }
  });

  els.search.addEventListener('input', () => {
    query = cleanText(els.search.value, LIMITS.search);
    editingId = null;
    render();
  });
  els.search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && els.search.value) {
      e.preventDefault();
      els.search.value = '';
      query = '';
      render();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const first = els.groups.querySelector('[data-role="text"]');
      if (first) first.focus();
    }
  });

  els.form.addEventListener('submit', (e) => {
    e.preventDefault();
    addTask(els.input.value);
    els.input.focus();
  });
  els.input.addEventListener('input', updateComposer);
  els.input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      els.input.value = '';
      updateComposer();
      els.input.blur();
    }
  });

  els.groups.addEventListener('change', (e) => {
    const item = e.target.closest('.item');
    if (item && e.target.dataset.role === 'check') toggleTask(item.dataset.id);
  });

  els.groups.addEventListener('click', (e) => {
    const target = e.target.closest('[data-role]');
    const item = e.target.closest('.item');
    if (!target || !item) return;
    const id = item.dataset.id;
    switch (target.dataset.role) {
      case 'text': startEdit(id); break;
      case 'delete': removeTask(id); break;
      case 'info': openDetail(id); break;
      default: break;
    }
  });

  els.groups.addEventListener('keydown', (e) => {
    const item = e.target.closest('.item');
    if (!item) return;
    const id = item.dataset.id;
    const role = e.target.dataset.role;
    if (role === 'edit') {
      if (e.key === 'Enter') { e.preventDefault(); finishEdit(id, e.target.value, false, true); }
      else if (e.key === 'Escape') { e.preventDefault(); finishEdit(id, e.target.value, true, true); }
      return;
    }
    if (e.key === 'Delete') { e.preventDefault(); removeTask(id); return; }
    if (e.key.toLowerCase() === 'i' && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); openDetail(id); return; }
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      if (!canReorder(currentView())) return;
      const items = [...els.groups.querySelectorAll('.item:not(.is-done)')];
      const i = items.indexOf(item);
      const neighbour = items[i + (e.key === 'ArrowUp' ? -1 : 1)];
      if (!neighbour) return;
      moveTask(id, neighbour.dataset.id, e.key === 'ArrowDown');
      focusInItem(id, role || 'text');
    }
  });

  els.groups.addEventListener('focusout', (e) => {
    if (e.target.dataset.role !== 'edit') return;
    const item = e.target.closest('.item');
    if (!item) return;
    const id = item.dataset.id;
    // Фокус ушёл на кнопку этой же задачи: сохраняем текст без перерисовки строки,
    // иначе клик по кнопке потеряется. Перерисует её собственный обработчик.
    if (e.relatedTarget && item.contains(e.relatedTarget) && editingId === id) {
      const text = cleanText(e.target.value);
      editingId = null;
      if (text) {
        tasks = tasks.map((t) => (t.id === id ? { ...t, text } : t));
        saveTasks();
      }
      return;
    }
    finishEdit(id, e.target.value, false, false);
  });

  // ---------- Перетаскивание (мышь, тачпад, палец) ----------

  let drag = null;

  function clearDropMarks() {
    for (const li of els.groups.querySelectorAll('.drop-before, .drop-after')) li.classList.remove('drop-before', 'drop-after');
  }

  els.groups.addEventListener('pointerdown', (e) => {
    const grip = e.target.closest('[data-role="grip"]');
    if (!grip || e.button !== 0) return;
    const li = grip.closest('.item');
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    drag = { id: li.dataset.id, li, grip, startY: e.clientY, target: null, after: false };
    li.classList.add('is-dragging');
  });

  els.groups.addEventListener('pointermove', (e) => {
    if (!drag) return;
    drag.li.style.setProperty('translate', `0 ${e.clientY - drag.startY}px`);
    const under = document.elementFromPoint(e.clientX, e.clientY);
    const target = under && under.closest ? under.closest('.item:not(.is-dragging):not(.is-done)') : null;
    clearDropMarks();
    if (!target || !els.groups.contains(target)) { drag.target = null; return; }
    const rect = target.getBoundingClientRect();
    drag.after = e.clientY > rect.top + rect.height / 2;
    drag.target = target.dataset.id;
    target.classList.add(drag.after ? 'drop-after' : 'drop-before');
  });

  function endDrag(apply) {
    if (!drag) return;
    const { id, target, after, li } = drag;
    drag = null;
    li.classList.remove('is-dragging');
    li.style.removeProperty('translate');
    clearDropMarks();
    if (apply && target) moveTask(id, target, after);
  }
  els.groups.addEventListener('pointerup', () => endDrag(true));
  els.groups.addEventListener('pointercancel', () => endDrag(false));

  // ---------- Кнопки ----------

  els.clearDone.addEventListener('click', clearDone);
  els.toastUndo.addEventListener('click', undo);
  $('open-settings').addEventListener('click', () => els.settings.showModal());
  $('open-shortcuts').addEventListener('click', () => els.shortcuts.showModal());
  $('export').addEventListener('click', exportTasks);
  $('import').addEventListener('click', () => els.importFile.click());
  $('delete-all').addEventListener('click', deleteAll);
  els.importFile.addEventListener('change', () => {
    const file = els.importFile.files && els.importFile.files[0];
    els.importFile.value = '';
    importTasks(file);
  });

  // Закрытие листов: кнопка «Готово» и клик по затемнённому фону
  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog || e.target.closest('[data-close]')) dialog.close();
    });
  }

  // ---------- Горячие клавиши ----------

  document.addEventListener('keydown', (e) => {
    const t = e.target;
    const typing = t instanceof HTMLTextAreaElement ||
      (t instanceof HTMLInputElement && ['text', 'search', 'date'].includes(t.type)) || t.isContentEditable;
    const mod = e.ctrlKey || e.metaKey;
    const dialogOpen = !!document.querySelector('dialog[open]');

    if (mod && e.key.toLowerCase() === 'k' && !dialogOpen) {
      e.preventDefault();
      els.search.focus();
      els.search.select();
      return;
    }
    if (typing || dialogOpen) return;

    if (mod && !e.shiftKey && e.key.toLowerCase() === 'z') {
      if (undo()) e.preventDefault();
      return;
    }
    if (mod || e.altKey) return;
    if (e.key === 'n' || e.key === 'N' || e.key === 'т' || e.key === '/') {
      e.preventDefault();
      els.input.focus();
    } else if (e.key === '?') {
      e.preventDefault();
      els.shortcuts.showModal();
    } else {
      const view = VIEW_IDS.find((v) => VIEWS[v].key === e.key);
      if (view) { e.preventDefault(); setView(view); }
    }
  });

  // ---------- Синхронизация между вкладками и смена дня ----------

  window.addEventListener('storage', (e) => {
    if (e.key === KEYS.tasks) {
      tasks = loadTasks();
      undoStack = [];
      if (editingId && !findTask(editingId)) editingId = null;
      if (detailId && !findTask(detailId)) els.detail.close();
      render();
    } else if (e.key === KEYS.settings) {
      settings = { ...loadSettings(), view: settings.view };
      applySettings();
    }
  });

  setInterval(() => {
    const phase = dayPhase();
    if (phase !== currentPhase) {
      currentPhase = phase;
      applySettings();
    }
    const today = todayISO();
    if (today !== lastToday) {
      lastToday = today;
      render();
    }
  }, 60 * 1000);

  // ================================================================
  // Запуск
  // ================================================================

  for (const slot of document.querySelectorAll('.icon-slot[data-icon]')) slot.append(icon(slot.dataset.icon));
  applySettings();
  render();
  updateComposer();
  // Переходы фона включаем только после первой отрисовки — без «вспышки» при загрузке
  requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.add('scene-ready')));
  if (!storage) showToast('Хранилище браузера недоступно: задачи не сохранятся после перезагрузки');
})();
