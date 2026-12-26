const LIBRARY_KEY = 'watchlog.v1';
const REPO_KEY = 'watchlog.gh';

export function createMemoryStorage(initial = {}) {
  const data = { ...initial };
  return {
    getItem(key) {
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
    },
    setItem(key, value) {
      data[key] = String(value);
    },
    removeItem(key) {
      delete data[key];
    }
  };
}

function readRaw(backend, key) {
  try {
    return { ok: true, value: backend.getItem(key) };
  } catch {
    return { ok: false };
  }
}

export function createStore(backend, key = LIBRARY_KEY) {
  let blocked = false;
  let corruptRaw = null;
  let lastWritten = null;

  function load() {
    const raw = readRaw(backend, key);
    if (!raw.ok) return { ok: false, reason: 'unavailable', items: [], blocked: false };
    if (raw.value == null) return { ok: true, reason: 'empty', items: [], blocked: false };
    let parsed;
    try {
      parsed = JSON.parse(raw.value);
    } catch {
      blocked = true;
      corruptRaw = raw.value;
      return { ok: false, reason: 'corrupt', items: [], blocked: true, raw: raw.value };
    }
    const items = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.items) ? parsed.items : null);
    if (!items || items.some(item => !item || typeof item !== 'object' || Array.isArray(item))) {
      blocked = true;
      corruptRaw = raw.value;
      return { ok: false, reason: 'corrupt', items: [], blocked: true, raw: raw.value };
    }
    lastWritten = JSON.stringify(items);
    blocked = false;
    corruptRaw = null;
    return { ok: true, reason: 'ok', items, blocked: false };
  }

  function save(items) {
    if (blocked) return { ok: false, error: 'corrupt' };
    if (!Array.isArray(items) || items.some(item => !item || typeof item !== 'object' || typeof item.id !== 'string')) {
      return { ok: false, error: 'invalid' };
    }
    const serial = JSON.stringify(items);
    if (serial === lastWritten) return { ok: true, skipped: true };
    try {
      backend.setItem(key, serial);
    } catch (error) {
      const quota = error && (error.name === 'QuotaExceededError' || error.code === 22 || error.code === 1014);
      return { ok: false, error: quota ? 'quota' : 'unavailable' };
    }
    const check = readRaw(backend, key);
    if (!check.ok || check.value !== serial) return { ok: false, error: 'unavailable' };
    lastWritten = serial;
    return { ok: true };
  }

  return {
    load,
    save,
    corruptRaw: () => corruptRaw,
    isBlocked: () => blocked,
    allowOverwrite() {
      blocked = false;
      corruptRaw = null;
    }
  };
}

export function loadRepo(backend) {
  const raw = readRaw(backend, REPO_KEY);
  if (!raw.ok || raw.value == null) return '';
  try {
    const parsed = JSON.parse(raw.value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return '';
    const repo = typeof parsed.repo === 'string' ? parsed.repo : '';
    if ('token' in parsed || 'pat' in parsed || 'password' in parsed) {
      try { backend.setItem(REPO_KEY, JSON.stringify({ repo })); } catch { /* keep going */ }
    }
    return repo;
  } catch {
    return '';
  }
}

export function saveRepo(backend, repo) {
  try {
    backend.setItem(REPO_KEY, JSON.stringify({ repo }));
    return true;
  } catch {
    return false;
  }
}

export function forgetRepo(backend) {
  try {
    backend.removeItem(REPO_KEY);
    return true;
  } catch {
    return false;
  }
}

export { LIBRARY_KEY, REPO_KEY };
