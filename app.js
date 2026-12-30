/* DayToDay Chat Site + PIN-Locked Synced Entries + 3-Line Menu Drawer */

const CFG = window.SITE_CONFIG || {};
const LS_KEYS = {
  theme: 'daytoday_site_theme',
  entries: 'daytoday_site_entries_cache',
  customParties: 'daytoday_site_custom_parties',
  chatHistory: 'daytoday_site_chat_history',
  chatSessionsPrefix: 'daytoday_site_chat_sessions_',
  pendingQueue: 'daytoday_site_pending_queue',
  pinHash: 'daytoday_site_pin_hash',
  geminiKey: 'daytoday_site_gemini_key'
};

const AUTO_LOCK_SECONDS = 55;

// Strictly in-memory so Entries & History lock & hide again on EVERY refresh and after 55s!
let entriesUnlocked = false;
let entries = [];
let customParties = [];
let chatMessages = [];
let chatSessions = [];
let currentSessionId = null;
let viewingSavedHistory = false;
let activeVaultTab = 'entries';
let autoLockInterval = null;
let autoLockSecondsLeft = 0;
let pendingQueue = [];
let currentUser = null;
let firebaseReady = false;
let db = null;
let entriesUnsubscribe = null;
let historyUnsubscribe = null;
let pinDocUnsubscribes = [];
let pinResetUnsubscribes = [];
let activeGoogleSubUid = localStorage.getItem('daytoday_site_google_sub') || null;
let cloudPinHash = null;
let cloudPinLoadedForUid = null;
let pinResetApprovedByApp = false;
let activePinResetRequestId = '';
let syncedCloudGeminiKey = '';
let pinMode = 'verify';
let pinCreateFirst = '';
let editingEntryId = null;
let editingEntryType = 'expense';
let entriesTypeFilter = 'all';
let cachedGeminiModel = 'gemini-3.5-flash-lite';
let recognition = null;
let voiceListening = false;

function hideWaveLoader() {
  const el = document.getElementById('waveLoaderScreen');
  if (el && !el.classList.contains('hidden')) {
    el.classList.add('hidden');
  }
}

document.addEventListener('DOMContentLoaded', () => {
  initTheme();
  loadLocalState();
  entriesUnlocked = false;
  chatMessages = [];
  currentSessionId = null;
  viewingSavedHistory = false;
  applyEntriesLockUi();
  renderChatMessages();
  refreshPinModeUi();
  refreshMenuSubtitles();
  initFirebaseApp();
  setTimeout(initGoogleSignInButton, 800);
  setTimeout(hideWaveLoader, 1650);
});
window.addEventListener('load', () => setTimeout(hideWaveLoader, 1450));

function initTheme() {
  const saved = localStorage.getItem(LS_KEYS.theme) || 'dark';
  applyTheme(saved);
}

function applyTheme(theme) {
  const t = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', t);
  localStorage.setItem(LS_KEYS.theme, t);
  const ico = document.getElementById('themeToggleIcon');
  if (ico) ico.className = t === 'light' ? 'ti ti-moon' : 'ti ti-sun';
  const topIco = document.getElementById('topThemeIcon');
  if (topIco) topIco.className = t === 'light' ? 'ti ti-moon' : 'ti ti-sun';
  const sub = document.getElementById('menuThemeSub');
  if (sub) sub.textContent = t === 'light' ? 'Light Mode (tap for Dark)' : 'Dark Mode (tap for Light)';
}

function toggleTheme() {
  const cur = document.documentElement.getAttribute('data-theme') || 'dark';
  applyTheme(cur === 'dark' ? 'light' : 'dark');
}

function updateComposerActionUi() {
  const inp = document.getElementById('chatInput');
  const hasText = Boolean(inp && inp.value.trim().length > 0);
  const bars = document.getElementById('composerWaveBars');
  const arrow = document.getElementById('composerSendArrow');
  if (bars) bars.style.display = hasText ? 'none' : 'inline-flex';
  if (arrow) arrow.style.display = hasText ? 'inline-block' : 'none';
}

function handleComposerPrimaryAction() {
  const inp = document.getElementById('chatInput');
  if (inp && inp.value.trim()) {
    sendChatMessage();
  } else {
    toggleVoiceInput();
  }
}

function toggleComposerPlusMenu() {
  const menu = document.getElementById('composerPlusMenu');
  if (!menu) return;
  menu.style.display = menu.style.display === 'none' ? 'flex' : 'none';
}

function closeComposerPlusMenu() {
  const menu = document.getElementById('composerPlusMenu');
  if (menu) menu.style.display = 'none';
}

function prefillChatPrompt(txt) {
  const inp = document.getElementById('chatInput');
  if (!inp) return;
  inp.value = txt;
  updateComposerActionUi();
  inp.focus();
}

function getTimeOfDayGreeting() {
  const h = new Date().getHours();
  if (h >= 5 && h < 12) return 'How can I help you this morning?';
  if (h >= 12 && h < 17) return 'How can I help you this afternoon?';
  if (h >= 17 && h < 22) return 'How can I help you this evening?';
  return 'How can I help you this late night?';
}

function getHistoryStorageKey(uidOverride) {
  const scope = uidOverride || (currentUser && currentUser.uid) || 'guest';
  return LS_KEYS.chatSessionsPrefix + String(scope);
}

function loadChatSessionsLocal(uidOverride) {
  try {
    const rawS = JSON.parse(localStorage.getItem(getHistoryStorageKey(uidOverride)) || '[]');
    chatSessions = Array.isArray(rawS) ? rawS : [];
  } catch (e) {
    chatSessions = [];
  }
  // Migrate any legacy plaintext chatHistory once into PIN-locked chatSessions, then remove legacy key
  try {
    const legacy = JSON.parse(localStorage.getItem(LS_KEYS.chatHistory) || '[]');
    if (Array.isArray(legacy) && legacy.some(m => m && !m.thinking && m.text)) {
      const cleanMsgs = legacy.filter(m => m && !m.thinking).slice(-60);
      const firstUser = cleanMsgs.find(m => m.role === 'user' && m.text);
      const sid = 'chat_legacy_' + Date.now();
      chatSessions.unshift({
        id: sid,
        title: (firstUser ? firstUser.text : 'Previous Chat').slice(0, 60),
        createdAt: new Date(cleanMsgs[0]?.ts || Date.now()).toISOString(),
        updatedAt: new Date(cleanMsgs[cleanMsgs.length - 1]?.ts || Date.now()).toISOString(),
        updatedAtMs: cleanMsgs[cleanMsgs.length - 1]?.ts || Date.now(),
        messages: cleanMsgs
      });
      localStorage.setItem(getHistoryStorageKey(uidOverride), JSON.stringify(chatSessions.slice(0, 40)));
    }
    localStorage.removeItem(LS_KEYS.chatHistory);
  } catch (e) {}
  chatSessions.sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));
}

function loadLocalState() {
  try {
    const rawE = JSON.parse(localStorage.getItem(LS_KEYS.entries) || '[]');
    if (Array.isArray(rawE)) entries = rawE;
  } catch (e) { entries = []; }
  try {
    const rawP = JSON.parse(localStorage.getItem(LS_KEYS.customParties) || '[]');
    if (Array.isArray(rawP)) customParties = rawP;
  } catch (e) { customParties = []; }
  try {
    const rawQ = JSON.parse(localStorage.getItem(LS_KEYS.pendingQueue) || '[]');
    if (Array.isArray(rawQ)) pendingQueue = rawQ;
  } catch (e) { pendingQueue = []; }
  // Always open/refresh on a clean new chat page (never show old chat on load)
  chatMessages = [];
  currentSessionId = null;
  viewingSavedHistory = false;
  loadChatSessionsLocal('guest');
  cloudPinHash = localStorage.getItem(LS_KEYS.pinHash) || null;
  updateCountsUi();
}

function saveEntriesLocal() {
  try { localStorage.setItem(LS_KEYS.entries, JSON.stringify(entries)); } catch (e) {}
  updateCountsUi();
}

function saveChatSessionsLocal() {
  try {
    localStorage.setItem(getHistoryStorageKey(), JSON.stringify(chatSessions.slice(0, 40)));
  } catch (e) {}
  updateCountsUi();
}

function saveChatLocal() {
  const cleanMsgs = (chatMessages || []).filter(m => m && !m.thinking).slice(-60);
  if (!cleanMsgs.length) return;
  if (!currentSessionId) {
    currentSessionId = 'chat_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
  }
  const firstUser = cleanMsgs.find(m => m.role === 'user' && m.text);
  const title = (firstUser ? firstUser.text : 'Saved Chat').trim().slice(0, 60) || 'Saved Chat';
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const existingIdx = chatSessions.findIndex(s => String(s.id) === String(currentSessionId));
  const sessionObj = {
    id: String(currentSessionId),
    title,
    createdAt: existingIdx > -1 ? (chatSessions[existingIdx].createdAt || nowIso) : nowIso,
    updatedAt: nowIso,
    updatedAtMs: nowMs,
    messages: cleanMsgs.map(m => ({
      id: m.id,
      role: m.role,
      text: m.text || '',
      entry: m.entry ? {
        id: m.entry.id,
        party: m.entry.party,
        method: m.entry.method,
        amount: m.entry.amount,
        type: m.entry.type,
        date: m.entry.date,
        notes: m.entry.notes || ''
      } : null,
      ts: m.ts || nowMs
    }))
  };
  if (existingIdx > -1) chatSessions[existingIdx] = sessionObj;
  else chatSessions.unshift(sessionObj);
  chatSessions.sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));
  chatSessions = chatSessions.slice(0, 40);
  saveChatSessionsLocal();
  pushChatSessionToFirebase(sessionObj);
  if (entriesUnlocked && activeVaultTab === 'history') renderSideHistory();
}

function savePendingQueue() {
  try { localStorage.setItem(LS_KEYS.pendingQueue, JSON.stringify(pendingQueue)); } catch (e) {}
}

function updateCountsUi() {
  const cnt = Array.isArray(entries) ? entries.length : 0;
  const hCnt = Array.isArray(chatSessions) ? chatSessions.length : 0;
  const epPill = document.getElementById('epCountPill');
  const mobBadge = document.getElementById('mobileEntriesCountBadge');
  const tabEnt = document.getElementById('tabEntriesCount');
  const tabHis = document.getElementById('tabHistoryCount');
  if (epPill) epPill.textContent = String(cnt);
  if (mobBadge) mobBadge.textContent = String(cnt);
  if (tabEnt) tabEnt.textContent = String(cnt);
  if (tabHis) tabHis.textContent = String(hCnt);
  refreshMenuSubtitles();
}

function maskEmailHalf(raw) {
  const s = String(raw || '').trim();
  if (!s) return 'App Account';
  const at = s.indexOf('@');
  if (at <= 0) {
    if (s.length <= 4) return s.charAt(0) + '***';
    return s.slice(0, 2) + '***' + s.slice(-2);
  }
  const local = s.slice(0, at);
  const domain = s.slice(at + 1);
  const showLen = Math.max(1, Math.min(3, Math.floor(local.length / 2)));
  const maskedLocal = local.slice(0, showLen) + '***' + (local.length >= 6 ? local.slice(-1) : '');
  const dot = domain.lastIndexOf('.');
  let maskedDomain = domain;
  if (dot > 1) {
    maskedDomain = domain.slice(0, 2) + '***' + domain.slice(dot);
  } else if (domain.length > 2) {
    maskedDomain = domain.slice(0, 2) + '***';
  }
  return `${maskedLocal}@${maskedDomain}`;
}

function refreshMenuSubtitles() {
  const syncSub = document.getElementById('menuSyncSub');
  if (syncSub) {
    syncSub.textContent = currentUser
      ? `Synced · ${maskEmailHalf(currentUser.email || currentUser.uid)}`
      : 'Not linked — tap to sign in';
  }
}

function showToast(msg, type = 'info') {
  const stack = document.getElementById('toastStack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = `toast-item ${type}`;
  el.textContent = msg;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(6px)';
    el.style.transition = 'all 0.22s ease';
    setTimeout(() => el.remove(), 240);
  }, 2500);
}

// ===== 3-LINE MENU DRAWER =====
function toggleMenuDrawer() {
  const drawer = document.getElementById('menuDrawer');
  const bd = document.getElementById('menuDrawerBackdrop');
  if (!drawer) return;
  const open = !drawer.classList.contains('open');
  drawer.classList.toggle('open', open);
  if (bd) bd.classList.toggle('show', open);
  refreshMenuSubtitles();
}

function closeMenuDrawer() {
  document.getElementById('menuDrawer')?.classList.remove('open');
  document.getElementById('menuDrawerBackdrop')?.classList.remove('show');
}

function focusEntriesPanel(tab = 'entries') {
  activeVaultTab = tab === 'history' ? 'history' : 'entries';
  if (entriesUnlocked) {
    switchVaultTab(activeVaultTab);
  }
  if (window.innerWidth <= 900) {
    const pane = document.getElementById('entriesPane');
    const bd = document.getElementById('drawerBackdrop');
    if (pane && !pane.classList.contains('open')) {
      pane.classList.add('open');
      if (bd) bd.classList.add('show');
    }
    if (!entriesUnlocked) setTimeout(() => document.getElementById('sidePinInput')?.focus(), 180);
  } else {
    document.getElementById('sidePinInput')?.focus();
  }
}

function switchVaultTab(tab) {
  activeVaultTab = tab === 'history' ? 'history' : 'entries';
  const entBtn = document.getElementById('tabBtnEntries');
  const hisBtn = document.getElementById('tabBtnHistory');
  const entBody = document.getElementById('entriesTabBody');
  const hisBody = document.getElementById('historyTabBody');
  if (entBtn) entBtn.classList.toggle('active', activeVaultTab === 'entries');
  if (hisBtn) hisBtn.classList.toggle('active', activeVaultTab === 'history');
  if (entBody) entBody.style.display = activeVaultTab === 'entries' ? 'flex' : 'none';
  if (hisBody) hisBody.style.display = activeVaultTab === 'history' ? 'flex' : 'none';
  if (entriesUnlocked) {
    if (activeVaultTab === 'entries') renderSideEntries();
    else renderSideHistory();
  }
}

function startNewChat() {
  chatMessages = [];
  currentSessionId = null;
  viewingSavedHistory = false;
  renderChatMessages();
  showToast('New chat ready', 'info');
}

// ===== MOBILE ENTRIES DRAWER =====
function toggleMobileEntriesDrawer() {
  const pane = document.getElementById('entriesPane');
  const bd = document.getElementById('drawerBackdrop');
  if (!pane) return;
  const willOpen = !pane.classList.contains('open');
  pane.classList.toggle('open', willOpen);
  if (bd) bd.classList.toggle('show', willOpen);
  if (willOpen && !entriesUnlocked) {
    setTimeout(() => document.getElementById('sidePinInput')?.focus(), 180);
  }
}

function closeMobileEntriesDrawer() {
  document.getElementById('entriesPane')?.classList.remove('open');
  document.getElementById('drawerBackdrop')?.classList.remove('show');
}

// ===== PIN LOCK FOR SIDE ENTRIES ONLY (Resets on every refresh) =====
async function hashPinSha256(pin) {
  const data = new TextEncoder().encode('daytoday_pin_' + pin);
  const buf = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function refreshPinModeUi() {
  const activeHash = cloudPinHash || localStorage.getItem(LS_KEYS.pinHash);
  const titleEl = document.getElementById('lockCardTitle');
  const subEl = document.getElementById('lockCardSubtitle');
  const noteEl = document.getElementById('pinFooterNote');
  const forgotBtn = document.getElementById('forgotPinBtn');
  const canCreatePin = pinResetApprovedByApp || (!activeHash && (!currentUser || cloudPinLoadedForUid === currentUser.uid));

  if (canCreatePin && (!activeHash || pinMode === 'create' || pinMode === 'confirm')) {
    if (pinMode !== 'confirm') {
      pinMode = 'create';
      pinCreateFirst = '';
      if (titleEl) titleEl.textContent = pinResetApprovedByApp ? 'App Approved! Set New PIN' : 'Create Vault PIN';
      if (subEl) subEl.textContent = 'Set a 4-digit PIN (syncs with DayToDay App).';
    }
    if (noteEl) noteEl.textContent = 'Entries & History hide on refresh and auto-lock in 55s.';
    if (forgotBtn) forgotBtn.style.display = 'none';
  } else {
    pinMode = 'verify';
    if (titleEl) titleEl.textContent = 'Vault Locked';
    if (subEl) subEl.textContent = 'Enter 4-digit PIN to view Entries & History (auto-locks in 55s).';
    if (noteEl) noteEl.textContent = currentUser ? `Synced PIN (${maskEmailHalf(currentUser.email || 'App Account')})` : 'Link App Account to sync your DayToDay PIN.';
    if (forgotBtn) forgotBtn.style.display = activeHash || currentUser ? 'inline-block' : 'none';
  }
}

function updatePinDots(val) {
  document.querySelectorAll('#sidePinDots .pin-dot').forEach((d, idx) => {
    d.classList.toggle('filled', idx < val.length);
  });
}

function shakePinError(msg) {
  const dotsRow = document.getElementById('sidePinDots');
  const errEl = document.getElementById('sidePinError');
  const inp = document.getElementById('sidePinInput');
  if (errEl) errEl.textContent = msg || 'Wrong PIN';
  if (dotsRow) {
    dotsRow.classList.remove('shake');
    void dotsRow.offsetWidth;
    dotsRow.classList.add('shake');
  }
  if (inp) inp.value = '';
  updatePinDots('');
}

function tapSidePinKey(digit) {
  const inp = document.getElementById('sidePinInput');
  if (!inp) return;
  const next = (inp.value + String(digit)).replace(/\D/g, '').slice(0, 4);
  inp.value = next;
  onSidePinInput(next);
}

function clearSidePinKey() {
  const inp = document.getElementById('sidePinInput');
  if (inp) inp.value = '';
  updatePinDots('');
  const err = document.getElementById('sidePinError');
  if (err) err.textContent = '';
}

function backspaceSidePinKey() {
  const inp = document.getElementById('sidePinInput');
  if (!inp) return;
  inp.value = inp.value.slice(0, -1);
  updatePinDots(inp.value);
}

let _pinCheckBusy = false;
async function onSidePinInput(rawVal) {
  const val = String(rawVal || '').replace(/\D/g, '').slice(0, 4);
  const inp = document.getElementById('sidePinInput');
  if (inp && inp.value !== val) inp.value = val;
  updatePinDots(val);
  const errEl = document.getElementById('sidePinError');
  if (errEl && val.length < 4) errEl.textContent = '';

  if (val.length !== 4 || _pinCheckBusy) return;
  _pinCheckBusy = true;
  try {
    if (currentUser && cloudPinLoadedForUid !== currentUser.uid && !pinResetApprovedByApp) {
      await syncSecurityPinFromCloud(currentUser.uid);
    }
    const activeHash = cloudPinHash || localStorage.getItem(LS_KEYS.pinHash);
    const allowCreate = pinResetApprovedByApp || (!activeHash && (!currentUser || cloudPinLoadedForUid === currentUser.uid));

    if (allowCreate && (!activeHash || pinMode === 'create' || pinMode === 'confirm')) {
      if (pinMode !== 'confirm') {
        pinCreateFirst = val;
        pinMode = 'confirm';
        if (inp) inp.value = '';
        updatePinDots('');
        document.getElementById('lockCardTitle').textContent = 'Confirm 4-Digit PIN';
        document.getElementById('lockCardSubtitle').textContent = 'Re-enter your 4-digit PIN to save.';
      } else {
        if (val !== pinCreateFirst) {
          pinMode = 'create';
          pinCreateFirst = '';
          document.getElementById('lockCardTitle').textContent = pinResetApprovedByApp ? 'App Approved! Set New PIN' : 'Create Vault PIN';
          document.getElementById('lockCardSubtitle').textContent = 'PINs did not match. Try again.';
          shakePinError('PIN did not match');
        } else {
          const newHash = await hashPinSha256(val);
          cloudPinHash = newHash;
          localStorage.setItem(LS_KEYS.pinHash, newHash);
          pinResetApprovedByApp = false;
          activePinResetRequestId = '';
          if (firebaseReady && db && currentUser && currentUser.uid) {
            const secData = { appPinHash: newHash, updatedAt: new Date().toISOString() };
            const candidateUids = Array.from(new Set([String(currentUser.uid), activeGoogleSubUid].filter(Boolean)));
            for (const cid of candidateUids) {
              db.collection('users').doc(cid).collection('settings').doc('security')
                .set(secData, { merge: true }).catch(() => {});
              db.collection('users').doc(cid).collection('settings').doc('pin_reset_request')
                .set({ status: 'completed', completedAt: new Date().toISOString() }, { merge: true }).catch(() => {});
            }
          }
          unlockEntriesPanel();
          showToast('New PIN synced with App ✓ (Auto-locks in 55s)', 'success');
        }
      }
      return;
    }

    if (!activeHash) {
      shakePinError('Wait for App PIN sync or Forgot PIN');
      return;
    }

    const enteredHash = await hashPinSha256(val);
    if (enteredHash === activeHash || val === activeHash) {
      unlockEntriesPanel();
      showToast('Unlocked for 55s ✓', 'success');
    } else {
      shakePinError('Incorrect PIN — try again');
    }
  } finally {
    _pinCheckBusy = false;
  }
}

function updateAutoLockBadgeUi() {
  const badge = document.getElementById('autoLockBadge');
  if (!badge) return;
  if (!entriesUnlocked) {
    badge.style.display = 'none';
    badge.classList.remove('warn');
    return;
  }
  badge.style.display = 'inline-flex';
  badge.textContent = `${autoLockSecondsLeft}s`;
  badge.classList.toggle('warn', autoLockSecondsLeft <= 10);
}

function stopAutoLockTimer() {
  if (autoLockInterval) {
    clearInterval(autoLockInterval);
    autoLockInterval = null;
  }
  autoLockSecondsLeft = 0;
  updateAutoLockBadgeUi();
}

function startAutoLockTimer() {
  stopAutoLockTimer();
  autoLockSecondsLeft = AUTO_LOCK_SECONDS;
  updateAutoLockBadgeUi();
  refreshMenuSubtitles();
  autoLockInterval = setInterval(() => {
    if (!entriesUnlocked) {
      stopAutoLockTimer();
      return;
    }
    autoLockSecondsLeft -= 1;
    if (autoLockSecondsLeft <= 0) {
      lockEntriesPanel('Auto-locked after 55s 🔒');
      return;
    }
    updateAutoLockBadgeUi();
    refreshMenuSubtitles();
  }, 1000);
}

function unlockEntriesPanel() {
  entriesUnlocked = true;
  pinResetApprovedByApp = false;
  activePinResetRequestId = '';
  const inp = document.getElementById('sidePinInput');
  if (inp) inp.value = '';
  updatePinDots('');
  const errEl = document.getElementById('sidePinError');
  if (errEl) errEl.textContent = '';
  applyEntriesLockUi();
  switchVaultTab(activeVaultTab || 'entries');
  startAutoLockTimer();
}

function lockEntriesPanel(customMsg) {
  entriesUnlocked = false;
  stopAutoLockTimer();
  closeEditModal();
  const inp = document.getElementById('sidePinInput');
  if (inp) inp.value = '';
  updatePinDots('');
  if (viewingSavedHistory) {
    chatMessages = [];
    currentSessionId = null;
    viewingSavedHistory = false;
    renderChatMessages();
  }
  applyEntriesLockUi();
  refreshPinModeUi();
  refreshMenuSubtitles();
  showToast(typeof customMsg === 'string' && customMsg ? customMsg : 'Entries & History locked 🔒', 'info');
}

function applyEntriesLockUi() {
  const lockedView = document.getElementById('entriesLockedView');
  const unlockedView = document.getElementById('entriesUnlockedView');
  const lockBtn = document.getElementById('lockEntriesBtn');
  const syncBtn = document.getElementById('epSyncBtn');
  const epIcon = document.getElementById('epHeaderIcon');
  const mobIcon = document.getElementById('mobileEntriesLockIcon');

  if (entriesUnlocked) {
    if (lockedView) lockedView.style.display = 'none';
    if (unlockedView) unlockedView.style.display = 'flex';
    if (lockBtn) lockBtn.style.display = 'inline-flex';
    if (syncBtn) syncBtn.style.display = 'inline-flex';
    if (epIcon) epIcon.className = 'ti ti-shield-check';
    if (mobIcon) mobIcon.className = 'ti ti-lock-open';
  } else {
    if (lockedView) lockedView.style.display = 'flex';
    if (unlockedView) unlockedView.style.display = 'none';
    if (lockBtn) lockBtn.style.display = 'none';
    if (syncBtn) syncBtn.style.display = 'none';
    if (epIcon) epIcon.className = 'ti ti-shield-lock';
    if (mobIcon) mobIcon.className = 'ti ti-lock';
    const listEl = document.getElementById('sideEntriesList');
    if (listEl) listEl.innerHTML = '';
    const histEl = document.getElementById('sideHistoryList');
    if (histEl) histEl.innerHTML = '';
  }
  updateAutoLockBadgeUi();
}

// ===== FIREBASE AUTH & TWO-WAY REALTIME SYNC =====
function initFirebaseApp() {
  try {
    if (!window.firebase || !CFG.firebaseConfig) return;
    if (!firebase.apps || !firebase.apps.length) {
      firebase.initializeApp(CFG.firebaseConfig);
    }
    db = firebase.firestore();
    firebaseReady = true;

    firebase.auth().onAuthStateChanged(async (user) => {
      currentUser = user || null;
      updateSyncBadgeUi();
      if (user) {
        loadChatSessionsLocal(user.uid);
        updateCountsUi();
        await syncSecurityPinFromCloud(user.uid);
        await syncCustomPartiesFromCloud(user.uid);
        await syncGeminiKeyFromCloud(user.uid);
        await flushPendingQueue();
        attachRealtimeEntriesListener(user.uid);
        attachRealtimeHistoryListener(user.uid);
        attachRealtimePinListener(user.uid);
        refreshPinModeUi();
        refreshMenuSubtitles();
      } else {
        cloudPinLoadedForUid = null;
        pinResetApprovedByApp = false;
        activePinResetRequestId = '';
        if (entriesUnsubscribe) { entriesUnsubscribe(); entriesUnsubscribe = null; }
        if (historyUnsubscribe) { historyUnsubscribe(); historyUnsubscribe = null; }
        pinDocUnsubscribes.forEach(fn => { try { fn(); } catch (e) {} });
        pinDocUnsubscribes = [];
        pinResetUnsubscribes.forEach(fn => { try { fn(); } catch (e) {} });
        pinResetUnsubscribes = [];
        loadChatSessionsLocal('guest');
        updateCountsUi();
        refreshPinModeUi();
        refreshMenuSubtitles();
      }
    });
  } catch (err) {
    console.warn('Firebase init error:', err);
  }
}

function updateSyncBadgeUi() {
  const siBox = document.getElementById('authSignedInBox');
  const signInBox = document.getElementById('authSignInBox');
  if (currentUser) {
    const maskedAcc = maskEmailHalf(currentUser.email || currentUser.uid);
    const shortName = (currentUser.displayName || maskedAcc || 'Linked').split('@')[0];
    if (siBox) siBox.style.display = 'block';
    if (signInBox) signInBox.style.display = 'none';
    const av = document.getElementById('siAvatar');
    const nm = document.getElementById('siName');
    const em = document.getElementById('siEmail');
    if (av) av.textContent = shortName.charAt(0).toUpperCase();
    if (nm) nm.textContent = currentUser.displayName || shortName;
    if (em) em.textContent = maskedAcc;
  } else {
    if (siBox) siBox.style.display = 'none';
    if (signInBox) signInBox.style.display = 'block';
  }
  refreshMenuSubtitles();
}

function openAuthModal() {
  document.getElementById('authModal').style.display = 'flex';
  updateSyncBadgeUi();
  initGoogleSignInButton();
}
function closeAuthModal() {
  document.getElementById('authModal').style.display = 'none';
}

let gsiInitRetryCount = 0;
function initGoogleSignInButton() {
  const holder = document.getElementById('googleSignInContainer');
  if (!holder) return;

  if (window.google && google.accounts && google.accounts.id && CFG.googleClientId) {
    try {
      if (!window.__gsiInitialized) {
        google.accounts.id.initialize({
          client_id: CFG.googleClientId,
          callback: handleGoogleCredentialResponse
        });
        window.__gsiInitialized = true;
      }
      holder.innerHTML = '';
      google.accounts.id.renderButton(holder, {
        theme: document.documentElement.getAttribute('data-theme') === 'light' ? 'outline' : 'filled_black',
        size: 'large',
        width: 310,
        text: 'continue_with'
      });
      return;
    } catch (e) {}
  }

  holder.innerHTML = `<button type="button" class="btn-primary full-w" onclick="signInWithGooglePopup()"><i class="ti ti-brand-google"></i> Continue with Google</button>`;
  if (gsiInitRetryCount < 3) {
    gsiInitRetryCount += 1;
    setTimeout(initGoogleSignInButton, 1200);
  }
}

async function signInWithGooglePopup() {
  const errEl = document.getElementById('authErrorMsg');
  if (errEl) errEl.textContent = '';
  try {
    if (!firebaseReady || !firebase.auth) throw new Error('Firebase Auth is not ready yet.');
    const provider = new firebase.auth.GoogleAuthProvider();
    const result = await firebase.auth().signInWithPopup(provider);
    const subId = (result.additionalUserInfo && result.additionalUserInfo.profile && result.additionalUserInfo.profile.sub)
      || (result.user && result.user.providerData && result.user.providerData[0] && result.user.providerData[0].uid)
      || null;
    if (subId) {
      activeGoogleSubUid = String(subId);
      localStorage.setItem('daytoday_site_google_sub', activeGoogleSubUid);
    }
    closeAuthModal();
    showToast('Linked & syncing with DayToDay App ✓', 'success');
  } catch (e) {
    if (errEl) errEl.textContent = e && e.message ? e.message : 'Google Sign-In failed';
  }
}

async function handleGoogleCredentialResponse(response) {
  const errEl = document.getElementById('authErrorMsg');
  if (errEl) errEl.textContent = '';
  try {
    try {
      const b64 = response.credential.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      const jwtPayload = JSON.parse(decodeURIComponent(atob(b64).split('').map(c => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)).join('')));
      if (jwtPayload && jwtPayload.sub) {
        activeGoogleSubUid = String(jwtPayload.sub);
        localStorage.setItem('daytoday_site_google_sub', activeGoogleSubUid);
      }
    } catch (e) {}

    const cred = firebase.auth.GoogleAuthProvider.credential(response.credential);
    await firebase.auth().signInWithCredential(cred);
    closeAuthModal();
    showToast('Linked & syncing with DayToDay App ✓', 'success');
  } catch (e) {
    if (errEl) errEl.textContent = e && e.message ? e.message : 'Google Sign-In failed';
  }
}

async function signInWithEmailForm() {
  const email = (document.getElementById('loginEmailInput')?.value || '').trim();
  const pass = document.getElementById('loginPasswordInput')?.value || '';
  const errEl = document.getElementById('authErrorMsg');
  if (errEl) errEl.textContent = '';
  if (!email || !pass) {
    if (errEl) errEl.textContent = 'Enter both email and password';
    return;
  }
  const btn = document.getElementById('emailLoginBtn');
  if (btn) btn.disabled = true;
  try {
    await firebase.auth().signInWithEmailAndPassword(email, pass);
    closeAuthModal();
    showToast('Signed in & synced ✓', 'success');
  } catch (e) {
    if (errEl) errEl.textContent = e && e.message ? e.message : 'Login failed';
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function signOutAppAccount() {
  try {
    await firebase.auth().signOut();
    entriesUnlocked = false;
    stopAutoLockTimer();
    entries = [];
    chatMessages = [];
    chatSessions = [];
    currentSessionId = null;
    viewingSavedHistory = false;
    cloudPinHash = null;
    cloudPinLoadedForUid = null;
    pinResetApprovedByApp = false;
    activePinResetRequestId = '';
    activeGoogleSubUid = null;
    localStorage.removeItem(LS_KEYS.entries);
    localStorage.removeItem(LS_KEYS.pinHash);
    localStorage.removeItem('daytoday_site_google_sub');
    renderChatMessages();
    applyEntriesLockUi();
    updateCountsUi();
    refreshPinModeUi();
    closeAuthModal();
    showToast('Signed out & vault locked 🔒', 'info');
  } catch (e) {}
}

async function syncSecurityPinFromCloud(uid) {
  const candidateUids = Array.from(new Set([String(uid), activeGoogleSubUid].filter(Boolean)));
  for (const cid of candidateUids) {
    try {
      const snap = await db.collection('users').doc(cid).collection('settings').doc('security').get();
      if (snap.exists && snap.data() && snap.data().appPinHash) {
        cloudPinHash = snap.data().appPinHash;
        localStorage.setItem(LS_KEYS.pinHash, cloudPinHash);
        cloudPinLoadedForUid = String(uid);
        return;
      }
    } catch (e) {}
  }
  cloudPinLoadedForUid = String(uid);
}

function attachRealtimePinListener(uid) {
  pinDocUnsubscribes.forEach(fn => { try { fn(); } catch (e) {} });
  pinDocUnsubscribes = [];
  const candidateUids = Array.from(new Set([String(uid), activeGoogleSubUid].filter(Boolean)));
  candidateUids.forEach(cid => {
    const unsub = db.collection('users').doc(cid).collection('settings').doc('security')
      .onSnapshot((snap) => {
        if (snap.exists && snap.data() && snap.data().appPinHash) {
          cloudPinHash = snap.data().appPinHash;
          localStorage.setItem(LS_KEYS.pinHash, cloudPinHash);
          if (!entriesUnlocked) refreshPinModeUi();
        }
      }, () => {});
    pinDocUnsubscribes.push(unsub);
  });
}

function clearPinResetListeners() {
  pinResetUnsubscribes.forEach(fn => { try { fn(); } catch (e) {} });
  pinResetUnsubscribes = [];
}

async function requestPinResetFromApp() {
  if (!firebaseReady || !db || !currentUser || !currentUser.uid) {
    showToast('Link App Account first to get App permission!', 'error');
    openAuthModal();
    return;
  }
  const waitBox = document.getElementById('pinResetWaitBox');
  const forgotBtn = document.getElementById('forgotPinBtn');
  if (waitBox) waitBox.style.display = 'block';
  if (forgotBtn) forgotBtn.style.display = 'none';

  pinResetApprovedByApp = false;
  const reqId = 'pr_' + Date.now();
  activePinResetRequestId = reqId;
  const reqPayload = {
    status: 'pending',
    requestId: reqId,
    source: 'DayToDay Chat Site',
    requestedByEmail: currentUser.email || '',
    requestedAt: new Date().toISOString()
  };
  const candidateUids = Array.from(new Set([String(currentUser.uid), activeGoogleSubUid].filter(Boolean)));
  for (const cid of candidateUids) {
    await db.collection('users').doc(cid).collection('settings').doc('pin_reset_request')
      .set(reqPayload, { merge: true }).catch(() => {});
  }

  clearPinResetListeners();
  candidateUids.forEach(cid => {
    const unsub = db.collection('users').doc(cid).collection('settings').doc('pin_reset_request')
      .onSnapshot((snap) => {
        if (!snap.exists || !snap.data()) return;
        const d = snap.data();
        if (d.requestId && activePinResetRequestId && d.requestId !== activePinResetRequestId) return;
        if (d.status === 'approved') {
          clearPinResetListeners();
          if (waitBox) waitBox.style.display = 'none';
          pinResetApprovedByApp = true;
          cloudPinHash = null;
          localStorage.removeItem(LS_KEYS.pinHash);
          pinMode = 'create';
          pinCreateFirst = '';
          refreshPinModeUi();
          document.getElementById('lockCardTitle').textContent = 'App Approved! Set New PIN';
          document.getElementById('lockCardSubtitle').textContent = 'Enter your new 4-digit PIN (updates App too).';
          document.getElementById('sidePinInput')?.focus();
          showToast('Permission approved by DayToDay App ✓', 'success');
        } else if (d.status === 'denied') {
          clearPinResetListeners();
          pinResetApprovedByApp = false;
          activePinResetRequestId = '';
          if (waitBox) waitBox.style.display = 'none';
          if (forgotBtn) forgotBtn.style.display = 'inline-block';
          showToast('PIN reset denied from DayToDay App', 'error');
        }
      }, () => {});
    pinResetUnsubscribes.push(unsub);
  });
}

async function cancelPinResetRequest() {
  clearPinResetListeners();
  pinResetApprovedByApp = false;
  activePinResetRequestId = '';
  const waitBox = document.getElementById('pinResetWaitBox');
  const forgotBtn = document.getElementById('forgotPinBtn');
  if (waitBox) waitBox.style.display = 'none';
  if (forgotBtn) forgotBtn.style.display = 'inline-block';
  if (firebaseReady && db && currentUser && currentUser.uid) {
    const candidateUids = Array.from(new Set([String(currentUser.uid), activeGoogleSubUid].filter(Boolean)));
    candidateUids.forEach(cid => {
      db.collection('users').doc(cid).collection('settings').doc('pin_reset_request')
        .set({ status: 'cancelled', updatedAt: new Date().toISOString() }, { merge: true }).catch(() => {});
    });
  }
}

async function pushChatSessionToFirebase(sessionObj) {
  if (!firebaseReady || !db || !currentUser || !currentUser.uid || !sessionObj || !sessionObj.id) return;
  try {
    const payload = cleanFirestoreDoc({
      ...sessionObj,
      updatedAtMs: Number(sessionObj.updatedAtMs) || Date.now()
    });
    await db.collection('users').doc(String(currentUser.uid)).collection('chat_sessions').doc(String(sessionObj.id))
      .set(payload, { merge: true });
  } catch (e) {}
}

async function deleteChatSessionFromFirebase(sessionId) {
  if (!firebaseReady || !db || !currentUser || !currentUser.uid) return;
  try {
    await db.collection('users').doc(String(currentUser.uid)).collection('chat_sessions').doc(String(sessionId)).delete();
  } catch (e) {}
}

function attachRealtimeHistoryListener(uid) {
  if (historyUnsubscribe) { historyUnsubscribe(); historyUnsubscribe = null; }
  historyUnsubscribe = db.collection('users').doc(String(uid)).collection('chat_sessions')
    .onSnapshot((snapshot) => {
      const merged = new Map();
      chatSessions.forEach(s => { if (s && s.id) merged.set(String(s.id), s); });
      snapshot.forEach(doc => {
        const d = doc.data();
        if (d && Array.isArray(d.messages)) {
          const prev = merged.get(String(doc.id));
          const dMs = Number(d.updatedAtMs) || new Date(d.updatedAt || 0).getTime() || 0;
          const pMs = prev ? (Number(prev.updatedAtMs) || new Date(prev.updatedAt || 0).getTime() || 0) : -1;
          if (!prev || dMs >= pMs) merged.set(String(doc.id), { ...d, id: String(doc.id), updatedAtMs: dMs });
        }
      });
      chatSessions = Array.from(merged.values()).sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0)).slice(0, 40);
      saveChatSessionsLocal();
      if (entriesUnlocked && activeVaultTab === 'history') renderSideHistory();
    }, () => {});
}

async function syncCustomPartiesFromCloud(uid) {
  try {
    const snap = await db.collection('userSettings').doc(String(uid)).get();
    if (snap.exists && snap.data() && Array.isArray(snap.data().customParties)) {
      customParties = Array.from(new Set([...customParties, ...snap.data().customParties.filter(Boolean)]));
      localStorage.setItem(LS_KEYS.customParties, JSON.stringify(customParties));
    }
  } catch (e) {}
}

async function syncGeminiKeyFromCloud(uid) {
  try {
    const snap = await db.collection('users').doc(String(uid)).collection('settings').doc('app_config').get();
    if (snap.exists && snap.data() && snap.data().geminiApiKey) {
      syncedCloudGeminiKey = String(snap.data().geminiApiKey).trim();
    }
  } catch (e) {}
}

function normalizeEntryDoc(docId, data, uid) {
  const rawType = String(data.type || 'expense').toLowerCase().trim();
  const normType = ['income', 'received', 'receive', 'recd', 'credit', 'cr'].includes(rawType) ? 'income' : 'expense';
  return {
    id: String(docId),
    party: data.party || 'Self',
    method: data.method || data.cat || 'Cash',
    amount: parseFloat(data.amount) || 0,
    type: normType,
    date: data.date || getTodayDateStr(),
    time: data.time || '',
    notes: data.notes || '',
    image: data.image || null,
    timestamp: data.timestamp || new Date().toISOString(),
    updatedAt: data.updatedAt || data.savedAt || data.timestamp || new Date().toISOString(),
    savedAt: data.savedAt || new Date().toISOString(),
    userId: data.userId || uid,
    syncedWithCloud: true
  };
}

function attachRealtimeEntriesListener(uid) {
  if (entriesUnsubscribe) { entriesUnsubscribe(); entriesUnsubscribe = null; }
  const col = db.collection('users').doc(String(uid)).collection('entries');
  entriesUnsubscribe = col.onSnapshot(async (snapshot) => {
    const cloudMap = new Map();
    snapshot.forEach(doc => {
      const d = doc.data();
      if (d) cloudMap.set(String(doc.id), normalizeEntryDoc(doc.id, d, uid));
    });
    if (activeGoogleSubUid && activeGoogleSubUid !== String(uid)) {
      try {
        const subSnap = await db.collection('users').doc(String(activeGoogleSubUid)).collection('entries').get();
        subSnap.forEach(doc => {
          const d = doc.data();
          if (d && !cloudMap.has(String(doc.id))) cloudMap.set(String(doc.id), normalizeEntryDoc(doc.id, d, uid));
        });
      } catch (e) {}
    }
    if (cloudMap.size === 0) {
      try {
        const leg = await db.collection('entries').where('userId', '==', uid).get();
        leg.forEach(doc => {
          const d = doc.data();
          if (d) cloudMap.set(String(doc.id), normalizeEntryDoc(doc.id, d, uid));
        });
      } catch (e) {}
    }

    const mergedMap = new Map(cloudMap);
    entries.forEach(le => {
      if (!le || !le.id) return;
      const idStr = String(le.id);
      if (le.syncedWithCloud === false) {
        const ce = mergedMap.get(idStr);
        if (!ce || new Date(le.updatedAt || 0) >= new Date(ce.updatedAt || 0)) {
          mergedMap.set(idStr, le);
        }
      }
    });

    entries = Array.from(mergedMap.values()).sort((a, b) => new Date(b.date || b.timestamp || 0) - new Date(a.date || a.timestamp || 0));
    saveEntriesLocal();
    if (entriesUnlocked) renderSideEntries();
  }, (err) => {
    console.warn('Firestore snapshot notice:', err);
  });
}

async function manualSyncNow() {
  if (!firebaseReady || !db || !currentUser) {
    openAuthModal();
    return;
  }
  await flushPendingQueue();
  await syncSecurityPinFromCloud(currentUser.uid);
  await syncCustomPartiesFromCloud(currentUser.uid);
  refreshPinModeUi();
  refreshMenuSubtitles();
  showToast(`Synced ${entries.length} entries ✓`, 'success');
}

function cleanFirestoreDoc(obj) {
  const out = {};
  Object.keys(obj || {}).forEach(k => {
    const v = obj[k];
    if (v === undefined) return;
    if (typeof v === 'number' && !Number.isFinite(v)) out[k] = 0;
    else out[k] = v;
  });
  return out;
}

async function pushEntryToFirebase(entryObj) {
  if (!firebaseReady || !db || !currentUser || !navigator.onLine) {
    pendingQueue = pendingQueue.filter(q => !(q.action === 'set' && String(q.data?.id) === String(entryObj.id)));
    pendingQueue.push({ action: 'set', data: entryObj });
    savePendingQueue();
    return false;
  }
  try {
    const uid = String(currentUser.uid);
    const payload = cleanFirestoreDoc({
      ...entryObj,
      id: String(entryObj.id),
      userId: uid,
      savedAt: entryObj.savedAt || new Date().toISOString(),
      updatedAt: entryObj.updatedAt || new Date().toISOString()
    });
    await db.collection('users').doc(uid).collection('entries').doc(String(entryObj.id)).set(payload, { merge: true });
    await db.collection('entries').doc(String(entryObj.id)).set(payload, { merge: true }).catch(() => {});
    const idx = entries.findIndex(e => String(e.id) === String(entryObj.id));
    if (idx > -1) {
      entries[idx].syncedWithCloud = true;
      saveEntriesLocal();
    }
    return true;
  } catch (err) {
    pendingQueue.push({ action: 'set', data: entryObj });
    savePendingQueue();
    return false;
  }
}

async function deleteEntryInFirebase(entryId) {
  const idStr = String(entryId);
  if (!firebaseReady || !db || !currentUser || !navigator.onLine) {
    pendingQueue.push({ action: 'delete', id: idStr });
    savePendingQueue();
    return false;
  }
  try {
    const uid = String(currentUser.uid);
    await db.collection('users').doc(uid).collection('entries').doc(idStr).delete().catch(() => {});
    await db.collection('entries').doc(idStr).delete().catch(() => {});
    return true;
  } catch (e) {
    pendingQueue.push({ action: 'delete', id: idStr });
    savePendingQueue();
    return false;
  }
}

async function flushPendingQueue() {
  if (!firebaseReady || !db || !currentUser || !navigator.onLine || pendingQueue.length === 0) return;
  const copy = [...pendingQueue];
  pendingQueue = [];
  savePendingQueue();
  for (const item of copy) {
    if (item.action === 'set' && item.data) await pushEntryToFirebase(item.data);
    else if (item.action === 'delete' && item.id) await deleteEntryInFirebase(item.id);
  }
}

// ===== STRICT PARTY MATCHER =====
function getAllowedParties() {
  const base = Array.isArray(CFG.defaultParties) ? CFG.defaultParties : ['Self'];
  const entryParties = (entries || []).map(e => (e && e.party ? String(e.party).trim() : '')).filter(Boolean);
  return Array.from(new Set(['Self', ...base, ...customParties, ...entryParties]));
}

function matchExistingParty(rawText) {
  if (!rawText) return 'Self';
  const allowed = getAllowedParties();
  const q = String(rawText).trim();
  const lower = q.toLowerCase();

  const exact = allowed.find(p => p.toLowerCase() === lower);
  if (exact) return exact;

  const sorted = [...allowed].sort((a, b) => b.length - a.length);
  for (const p of sorted) {
    if (p.toLowerCase() === 'self') continue;
    if (lower.includes(p.toLowerCase())) return p;
  }

  const findIfAllowed = (...names) => {
    for (const n of names) {
      const hit = allowed.find(p => p.toLowerCase() === n.toLowerCase());
      if (hit) return hit;
    }
    return null;
  };
  if (/\b(chai|tea|coffee|nashta|breakfast|lunch|dinner|snacks?|poha|samosa|food|khana|sabzi|milk|kirana|hotel|restaurant|zomato|swiggy)\b/i.test(lower)) {
    return findIfAllowed('Food', 'Ghar') || 'Self';
  }
  if (/\b(auto|rickshaw|cab|ola|uber|petrol|diesel|fuel|bus|train|ticket|travel|bhada)\b/i.test(lower)) {
    return findIfAllowed('Auto', 'office Expence') || 'Self';
  }
  if (/\b(dawai|medicine|tablet|medical|pharmacy|chemist)\b/i.test(lower)) {
    return findIfAllowed('Medicine', 'Doctor') || 'Self';
  }
  if (/\b(doctor|clinic|hospital|checkup)\b/i.test(lower)) {
    return findIfAllowed('Doctor', 'Medicine') || 'Self';
  }
  if (/\b(ghar|home|bijli|electricity|ration|rent|wifi|recharge)\b/i.test(lower)) {
    return findIfAllowed('Ghar') || 'Self';
  }
  if (/\b(office|stationery|print|xerox|courier)\b/i.test(lower)) {
    return findIfAllowed('office Expence') || 'Self';
  }
  if (/\b(salary|vetan|pagar)\b/i.test(lower)) {
    return findIfAllowed('Salary', 'Other income') || 'Self';
  }
  return 'Self';
}

// ===== GEMINI API (Proxy first for Node server, direct fallback for GitHub Pages) =====
async function callGeminiApi(body, modelOverride = null) {
  const model = modelOverride || cachedGeminiModel || 'gemini-3.5-flash-lite';

  // 1. Try local Node /api/gemini/generate proxy if available
  try {
    const resp = await fetch('/api/gemini/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, body })
    });
    if (resp.status !== 404 && resp.status !== 405) {
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error((data.error && data.error.message) || `Gemini HTTP ${resp.status}`);
      const parts = (data.candidates?.[0]?.content?.parts) || [];
      return parts.map(p => p.text || '').join('').trim();
    }
  } catch (proxyErr) {
    if (proxyErr && !/404|405|fetch/i.test(String(proxyErr.message || ''))) {
      throw proxyErr;
    }
  }

  // 2. Fallback error if server proxy unavailable
  const directKey = (syncedCloudGeminiKey || '').trim();
  if (!directKey) {
    throw new Error('Backend Gemini proxy not reachable. Deploy with Node server (server.js) on Render.');
  }
  const isAq = directKey.startsWith('AQ.');
  const url = isAq
    ? `https://aiplatform.googleapis.com/v1/publishers/google/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(directKey)}`
    : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(directKey)}`;
  const headers = { 'Content-Type': 'application/json' };
  if (isAq) headers['x-goog-api-key'] = directKey;

  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((d.error && d.error.message) || `Gemini HTTP ${res.status}`);
  const parts = (d.candidates?.[0]?.content?.parts) || [];
  return parts.map(p => p.text || '').join('').trim();
}

// ===== CHAT LOGIC =====
function getTodayDateStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function isQuestionNotEntry(text) {
  const lower = String(text || '').toLowerCase().trim();
  if (!lower) return true;
  if (lower.includes('?')) return true;
  if (/\b(kya|kitna|kitne|kitni|kab|kisko|kisse|kaise|kaun|kon|kyu|kyun|kahan|batao|bataiye|dikhao|explain|who|what|when|where|why|how|which|tell|write|draft|code|translate|summarize|summary|calculate|calc|rate|price|gold|silver|petrol|dollar|weather|news|today|latest|balance|hisaab|hisab|total|summary|udhar|dues|receivable|payable|check)\b/i.test(lower)) {
    return true;
  }
  if (!/\b\d+(?:\.\d+)?\b/.test(lower)) return true;
  const hasTxnWord = /\b(paid|pay|spent|spend|received|receive|recd|diya|diye|liya|liye|mila|mile|kharch|kharcha|cash|upi|bank|gpay|phonepe|paytm|advance|udhaar|salary)\b/i.test(lower) || /₹|\brs\b/i.test(lower);
  if (hasTxnWord) return false;
  return lower.split(/\s+/).filter(Boolean).length > 3;
}

function isPinRevealRequest(text) {
  const q = String(text || '').toLowerCase();
  if (!/\b(pin|passcode|password|pass\s*code|security\s*code|pin\s*hash|apppinhash|unlock\s*code)\b/i.test(q)) {
    return false;
  }
  // Allow general how-to / reset / lock questions about PIN feature
  if (/\b(forgot|reset|change|kaise|how|feature|work|kaam|permission|approve|lock\s*hota)\b/i.test(q) &&
      !/\b(kya\s+hai|kya\s+he|what\s+is|tell\s+me|bata|batao|bataiye|show|dikha|dikhao|reveal|share|send|de\s*do|nikal|guess|number)\b/i.test(q)) {
    return false;
  }
  return /\b(kya|what|tell|bata|batao|bataiye|show|dikha|dikhao|reveal|share|send|give|de|do|find|nikal|nikalo|mera|meri|my|hai|he|leak|print|write)\b/i.test(q)
    || /\b(pin\s*number|4[\s-]*digit\s*pin)\b/i.test(q);
}

function buildAppGuideContext() {
  return [
    'DayToDay App & Site Features Guide:',
    '- Chat Entry: Type natural English/Hinglish (e.g. "250 Food UPI se lunch" or "5000 Salary received Bank") or use Mic to auto-save entries. Strictly matches existing Party names and syncs in real time with the DayToDay Android App via Firebase.',
    '- Vault Protection: Both Entries and Chat History stay hidden/locked behind the user\'s 4-digit App PIN. On every page refresh or new visit, the chat opens fresh and the Vault stays locked. After unlocking with PIN, the Vault automatically re-locks after 55 seconds.',
    '- Forgot PIN Protection: Tapping "Forgot PIN? Request App Permission" sends a permission request to the DayToDay Android App. A new PIN can ONLY be created after the user clicks Approve inside the Android App.',
    '- Edit/Delete Entries: Once unlocked with the 4-digit PIN, click the pencil icon on any entry to edit or delete it across both site and app.',
    `- Sync Status: ${currentUser ? 'Linked & synced with ' + maskEmailHalf(currentUser.email || 'App Account') : 'Not linked yet (user can link via Menu -> Link App Account)'}.`
  ].join('\n');
}

function buildWalletSummaryContext() {
  const totalIn = entries.filter(e => e.type === 'income').reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const totalOut = entries.filter(e => e.type === 'expense').reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const net = totalIn - totalOut;
  const today = getTodayDateStr();
  const monthPrefix = today.slice(0, 7);
  const todayOut = entries.filter(e => e.type === 'expense' && e.date === today).reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const todayIn = entries.filter(e => e.type === 'income' && e.date === today).reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const monthOut = entries.filter(e => e.type === 'expense' && String(e.date || '').startsWith(monthPrefix)).reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const monthIn = entries.filter(e => e.type === 'income' && String(e.date || '').startsWith(monthPrefix)).reduce((s, e) => s + (Number(e.amount) || 0), 0);

  const byParty = new Map();
  const byMethod = new Map();
  entries.forEach(e => {
    const amt = Number(e.amount || 0);
    const p = e.party || 'Self';
    const curP = byParty.get(p) || { inc: 0, exp: 0 };
    if (e.type === 'income') curP.inc += amt;
    else curP.exp += amt;
    byParty.set(p, curP);

    const m = e.method || 'Cash';
    const curM = byMethod.get(m) || { inc: 0, exp: 0 };
    if (e.type === 'income') curM.inc += amt;
    else curM.exp += amt;
    byMethod.set(m, curM);
  });

  const partyLines = Array.from(byParty.entries()).slice(0, 35)
    .map(([p, v]) => `${p} (In: ₹${v.inc}, Out: ₹${v.exp}, Net: ₹${v.inc - v.exp})`).join('; ');
  const methodLines = Array.from(byMethod.entries())
    .map(([m, v]) => `${m} (In: ₹${v.inc}, Out: ₹${v.exp})`).join('; ');
  const recentLines = entries.slice(0, 25)
    .map(e => `${e.date} | ${e.type === 'income' ? '+' : '-'}₹${e.amount} | ${e.party} | ${e.method}${e.notes ? ' | ' + e.notes : ''}`)
    .join('\n');

  return `Net Balance: ₹${net.toLocaleString('en-IN')} (Total Income: ₹${totalIn.toLocaleString('en-IN')}, Total Paid: ₹${totalOut.toLocaleString('en-IN')}).
Today (${today}): Paid ₹${todayOut}, Received ₹${todayIn}.
This Month (${monthPrefix}): Paid ₹${monthOut}, Received ₹${monthIn}.
Total Synced Entries: ${entries.length}.
Available Parties: ${getAllowedParties().join(', ')}.
By Payment Method: ${methodLines || 'None'}.
By Party: ${partyLines || 'None'}.
Recent Entries (newest first):\n${recentLines || 'No entries yet.'}`;
}

function isAppOrFinanceQuery(text) {
  const lower = String(text || '').toLowerCase();
  if (/\b(daytoday|app|site|wallet|balance|hisaab|hisab|kharch|kharcha|expense|income|received|paid|spend|spent|party|parties|udhar|udhaar|dues|entry|entries|saving|upi|cash|sbi|pnb|bank|history|sync|pin|lock|auto[\s-]*lock|forgot|backup|edit|delete|report|summary|total|month|mahine|mahina|week|hafta|aaj|today|kal|yesterday|last|recent|kitna|kitne|kitni)\b/i.test(lower)) {
    return true;
  }
  return getAllowedParties().some(p => {
    const pl = String(p || '').toLowerCase().trim();
    return pl && pl !== 'self' && lower.includes(pl);
  });
}

function instantBalanceAnswer(question) {
  const q = String(question || '').toLowerCase();
  const totalIn = entries.filter(e => e.type === 'income').reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const totalOut = entries.filter(e => e.type === 'expense').reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const net = totalIn - totalOut;
  const fmt = (n) => `₹${Math.abs(Math.round(n * 100) / 100).toLocaleString('en-IN')}`;

  if (/\b(total\s*balance|my\s*balance|mera\s*balance|kul\s*balance|balance\s*(kya|kitna)|what\s+is\s+my\s+balance)\b/i.test(q)) {
    return `Aapka **Total Net Balance** ${net < 0 ? '-' : ''}${fmt(net)} hai.\n\n• Total Received: **+${fmt(totalIn)}**\n• Total Paid: **-${fmt(totalOut)}**\n• Total Synced Entries: **${entries.length}**`;
  }
  if (/\b(today|aaj)\b[\s\S]{0,20}\b(kharch|expense|spent|paid)\b/i.test(q)) {
    const today = getTodayDateStr();
    const list = entries.filter(e => e.date === today && e.type === 'expense');
    const sum = list.reduce((s, e) => s + (Number(e.amount) || 0), 0);
    return `Aaj (${today}) aapne **${fmt(sum)}** kharch kiye (${list.length} entries).`;
  }
  if (/\b(owes\s*me|lena\s*hai|kisse\s*lena|dena\s*hai|party\s*balance|party\s*dues)\b/i.test(q)) {
    const byParty = new Map();
    const skip = new Set(['self', 'food', 'auto', 'medicine', 'doctor', 'ghar', 'office expence', 'salary', 'bank charges', 'bank intt', 'dividend', 'other income', 'other investment', 'mutual fund', 'groww stock market', 'other goal']);
    entries.forEach(e => {
      const p = String(e.party || 'Self').trim();
      if (skip.has(p.toLowerCase())) return;
      const delta = e.type === 'expense' ? Number(e.amount || 0) : -Number(e.amount || 0);
      byParty.set(p, (byParty.get(p) || 0) + delta);
    });
    const lines = Array.from(byParty.entries())
      .filter(([, v]) => Math.abs(v) > 0.5)
      .map(([p, v]) => v > 0 ? `• **${p}**: inse ${fmt(v)} lena hai` : `• **${p}**: inko ${fmt(v)} dena hai`);
    return lines.length ? `**Party Dues Summary:**\n${lines.join('\n')}` : 'Kisi bhi party ka koi pending hisaab nahi mila.';
  }
  return null;
}

async function parseEntryWithGeminiOrLocal(text) {
  const allowed = getAllowedParties();
  const today = getTodayDateStr();
  const schema = {
    type: 'OBJECT',
    properties: {
      isEntry: { type: 'BOOLEAN' },
      amount: { type: 'NUMBER' },
      party: { type: 'STRING' },
      type: { type: 'STRING', enum: ['expense', 'income'] },
      method: { type: 'STRING', enum: ['Cash', 'UPI', 'Bank', 'SBI 8974', 'PNB 1907'] },
      date: { type: 'STRING' },
      notes: { type: 'STRING' }
    },
    required: ['isEntry']
  };

  try {
    const prompt = `You parse personal finance entries in Hinglish/English for DayToDay Wallet.
Today: "${today}"
Allowed Parties (STRICT — pick ONLY an exact party name from this list, NEVER invent a new party): ${JSON.stringify(allowed)}
User message: "${text}"
If it is a transaction, map food/chai->Food, auto/petrol->Auto, medicine->Medicine, ghar->Ghar, office->office Expence, salary->Salary, else Self (with details in notes).`;
    const raw = await callGeminiApi({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: 'application/json', responseSchema: schema, temperature: 0.1 }
    });
    const parsed = JSON.parse(raw);
    if (parsed && parsed.isEntry && Number(parsed.amount) > 0) {
      return {
        amount: Number(parsed.amount),
        party: matchExistingParty(parsed.party || text),
        type: parsed.type === 'income' ? 'income' : 'expense',
        method: parsed.method || 'Cash',
        date: /^\d{4}-\d{2}-\d{2}$/.test(parsed.date || '') ? parsed.date : today,
        notes: (parsed.notes || '').trim()
      };
    }
    if (parsed && parsed.isEntry === false) return { isEntry: false };
  } catch (e) {}

  const amtM = text.match(/(\d+(?:\.\d+)?)/);
  if (!amtM) return null;
  const amt = parseFloat(amtM[1]);
  if (!amt || amt <= 0) return null;
  const lower = text.toLowerCase();
  let method = 'Cash';
  if (/\b(upi|gpay|phonepe|paytm)\b/i.test(lower)) method = 'UPI';
  else if (/\b(sbi)\b/i.test(lower)) method = 'SBI 8974';
  else if (/\b(pnb)\b/i.test(lower)) method = 'PNB 1907';
  else if (/\b(bank|neft|transfer)\b/i.test(lower)) method = 'Bank';
  const type = /\b(received|recd|mila|mile|aaya|aaye|salary|credit|credited|income)\b/i.test(lower) ? 'income' : 'expense';
  const seMatch = text.match(/\b(?:se|for)\s+(.+)$/i);
  return {
    amount: amt,
    party: matchExistingParty(text),
    type,
    method,
    date: today,
    notes: seMatch ? seMatch[1].trim() : text.replace(amtM[0], '').trim()
  };
}

async function sendChatMessage(overrideText) {
  const inp = document.getElementById('chatInput');
  const text = (typeof overrideText === 'string' ? overrideText : (inp ? inp.value : '')).trim();
  if (!text) return;
  if (inp && !overrideText) {
    inp.value = '';
    updateComposerActionUi();
  }

  chatMessages.push({ id: 'u_' + Date.now(), role: 'user', text, ts: Date.now() });
  const thinkingIdx = chatMessages.length;
  chatMessages.push({ id: 't_' + Date.now(), role: 'ai', thinking: true, ts: Date.now() });
  saveChatLocal();
  renderChatMessages();

  const btn = document.getElementById('chatSendBtn');
  if (btn) btn.disabled = true;

  try {
    if (isPinRevealRequest(text)) {
      chatMessages[thinkingIdx] = {
        id: 'a_' + Date.now(),
        role: 'ai',
        text: '🔒 Security ke liye main aapka 4-digit PIN ya security code kisi ko bhi nahi bata sakta. Agar aap PIN bhool gaye hain to Entries panel me **"Forgot PIN? Request App Permission"** par click karke DayToDay App se approve kar ke naya PIN set kar sakte hain.',
        ts: Date.now()
      };
      saveChatLocal();
      renderChatMessages();
      return;
    }

    if (!isQuestionNotEntry(text)) {
      const parsed = await parseEntryWithGeminiOrLocal(text);
      if (parsed && parsed.amount > 0) {
        const nowIso = new Date().toISOString();
        const newEntry = {
          id: 'e_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
          party: matchExistingParty(parsed.party),
          method: parsed.method || 'Cash',
          amount: Math.round(parsed.amount * 100) / 100,
          type: parsed.type === 'income' ? 'income' : 'expense',
          date: parsed.date || getTodayDateStr(),
          time: new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }),
          notes: parsed.notes || '',
          timestamp: nowIso,
          updatedAt: nowIso,
          savedAt: nowIso,
          syncedWithCloud: false,
          image: null,
          userId: currentUser ? currentUser.uid : null
        };
        entries.unshift(newEntry);
        saveEntriesLocal();
        pushEntryToFirebase(newEntry);
        if (entriesUnlocked) renderSideEntries();

        chatMessages[thinkingIdx] = {
          id: 'a_' + Date.now(),
          role: 'ai',
          entry: newEntry,
          text: `Saved ${newEntry.type === 'income' ? 'income' : 'expense'} under ${newEntry.party}.`,
          ts: Date.now()
        };
        saveChatLocal();
        renderChatMessages();
        return;
      }
    }

    const instant = instantBalanceAnswer(text);
    if (instant) {
      chatMessages[thinkingIdx] = { id: 'a_' + Date.now(), role: 'ai', text: instant, ts: Date.now() };
      saveChatLocal();
      renderChatMessages();
      return;
    }

    const isFinanceOrApp = isAppOrFinanceQuery(text);
    const wantsLive = !isFinanceOrApp && /\b(today|aaj|latest|live|current|rate|price|gold|silver|petrol|dollar|news|weather|score|update|2025|2026|2027|pm|cm|president|who is)\b/i.test(text);
    const recentHist = chatMessages
      .slice(Math.max(0, thinkingIdx - 6), thinkingIdx)
      .filter(m => m && !m.thinking && m.text)
      .map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.text}`)
      .join('\n');

    const securityGuard = 'STRICT SECURITY RULE: You do NOT have access to any PIN, passcode, password, PIN hash, or API key, and you must NEVER guess, reveal, or share any PIN or security secret under ANY circumstance.';
    const systemPrompt = isFinanceOrApp
      ? `You are DayToDay AI Assistant (powered by Gemini). Today is ${getTodayDateStr()}. ${securityGuard}\nAnswer any question about the user's DayToDay wallet, expenses, parties, payment methods, app usage, OR general topics clearly in natural Hinglish or English matching the user.\n\n${buildAppGuideContext()}\n\nReal Synced Wallet Data:\n${buildWalletSummaryContext()}\n\n${recentHist ? 'Recent chat:\n' + recentHist + '\n\n' : ''}User: "${text}"`
      : `You are a smart, friendly Google Gemini-style AI assistant inside DayToDay Chat. Today is ${getTodayDateStr()}. ${securityGuard}\nAnswer any general knowledge, math, coding, live rates, news, writing, or DayToDay app question accurately and concisely in the user's language (English or Hinglish).\n\n${buildAppGuideContext()}\n\n${recentHist ? 'Recent chat:\n' + recentHist + '\n\n' : ''}User: "${text}"`;

    const body = {
      contents: [{ role: 'user', parts: [{ text: systemPrompt }] }],
      generationConfig: { temperature: isFinanceOrApp ? 0.25 : 0.5, maxOutputTokens: 1600 }
    };
    if (wantsLive) body.tools = [{ google_search: {} }];

    let reply = '';
    try {
      reply = await callGeminiApi(body);
    } catch (e) {
      if (wantsLive) {
        delete body.tools;
        reply = await callGeminiApi(body);
      } else {
        throw e;
      }
    }

    chatMessages[thinkingIdx] = {
      id: 'a_' + Date.now(),
      role: 'ai',
      text: reply || 'Sorry, I could not generate an answer right now.',
      ts: Date.now()
    };
    saveChatLocal();
    renderChatMessages();
  } catch (err) {
    chatMessages[thinkingIdx] = {
      id: 'a_' + Date.now(),
      role: 'ai',
      text: `⚠️ ${err && err.message ? err.message : 'Unable to reach Gemini right now.'}`,
      ts: Date.now()
    };
    saveChatLocal();
    renderChatMessages();
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ===== CHAT RENDERING (Normal Clean Minimal Empty View) =====
function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function formatRichText(raw) {
  let html = escapeHtml(raw || '');
  html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/`([^`]+)`/g, '<code style="padding:2px 5px;border-radius:5px;background:rgba(139,92,246,0.18);font-size:12.5px;">$1</code>');
  html = html.replace(/\n/g, '<br>');
  return html;
}

function renderChatMessages() {
  const listEl = document.getElementById('chatMessages');
  if (!listEl) return;

  if (!chatMessages.length) {
    listEl.innerHTML = `
      <div class="chat-empty-minimal">
        <div class="chat-empty-orb"><i class="ti ti-sparkles"></i></div>
        <h2>${escapeHtml(getTimeOfDayGreeting())}</h2>
        <p>Add an expense entry, check balance, or ask any question.</p>
      </div>`;
    updateComposerActionUi();
    return;
  }

  listEl.innerHTML = chatMessages.map(m => {
    const timeStr = m.ts ? new Date(m.ts).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '';
    if (m.role === 'user') {
      return `
        <div class="msg-row user">
          <div class="bubble-user">${escapeHtml(m.text)}</div>
          <div class="msg-meta">${timeStr}</div>
        </div>`;
    }
    if (m.thinking) {
      return `
        <div class="msg-row ai">
          <div class="bubble-ai"><div class="thinking-dots"><span></span><span></span><span></span></div></div>
        </div>`;
    }
    if (m.entry) {
      const e = m.entry;
      const isInc = e.type === 'income';
      return `
        <div class="msg-row ai">
          <div class="chat-entry-saved-card">
            <div class="ces-left">
              <div class="ces-ico ${isInc ? 'inc' : 'exp'}"><i class="ti ${isInc ? 'ti-arrow-down-left' : 'ti-arrow-up-right'}"></i></div>
              <div style="min-width:0;">
                <div class="ces-party">${escapeHtml(e.party)}</div>
                <div class="ces-sub">${escapeHtml(e.method)} · ${escapeHtml(e.date)}${e.notes ? ' · ' + escapeHtml(e.notes) : ''}</div>
              </div>
            </div>
            <div>
              <div class="ces-amt ${isInc ? 'inc' : 'exp'}">${isInc ? '+' : '-'}₹${Number(e.amount).toLocaleString('en-IN')}</div>
              <div class="ces-badge">✓ Synced</div>
            </div>
          </div>
          <div class="msg-meta">${timeStr}</div>
        </div>`;
    }
    return `
      <div class="msg-row ai">
        <div class="bubble-ai">${formatRichText(m.text)}</div>
        <div class="msg-meta">${timeStr}</div>
      </div>`;
  }).join('');

  requestAnimationFrame(() => {
    listEl.scrollTop = listEl.scrollHeight;
  });
}

// ===== VOICE INPUT =====
function toggleVoiceInput() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    showToast('Voice typing is not supported in this browser.', 'error');
    return;
  }
  const btn = document.getElementById('chatMicBtn');
  if (voiceListening && recognition) {
    try { recognition.stop(); } catch (e) {}
    voiceListening = false;
    btn?.classList.remove('listening');
    return;
  }
  recognition = new SR();
  recognition.lang = 'en-IN';
  recognition.interimResults = true;
  voiceListening = true;
  btn?.classList.add('listening');

  let latestText = '';
  recognition.onresult = (ev) => {
    latestText = Array.from(ev.results).map(r => r[0]?.transcript || '').join(' ').trim();
    const inp = document.getElementById('chatInput');
    if (inp && latestText) inp.value = latestText;
  };
  recognition.onend = () => {
    voiceListening = false;
    btn?.classList.remove('listening');
    if (latestText) sendChatMessage(latestText);
  };
  recognition.onerror = () => {
    voiceListening = false;
    btn?.classList.remove('listening');
  };
  try { recognition.start(); } catch (e) { voiceListening = false; }
}

// ===== UNLOCKED SIDE ENTRIES & EDIT MODAL =====
function setEntriesTypeFilter(filter) {
  entriesTypeFilter = ['expense', 'income'].includes(filter) ? filter : 'all';
  document.querySelectorAll('.entries-filter-pills .ef-pill[data-filter]').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-filter') === entriesTypeFilter);
  });
  renderSideEntries();
}

function toggleEntriesSearchBar() {
  const wrap = document.getElementById('entriesSearchWrap');
  if (!wrap) return;
  const open = wrap.style.display === 'none';
  wrap.style.display = open ? 'flex' : 'none';
  if (open) setTimeout(() => document.getElementById('entriesSearchInput')?.focus(), 60);
}

function toggleEntriesDateBar() {
  const wrap = document.getElementById('entriesDateWrap');
  if (!wrap) return;
  const open = wrap.style.display === 'none';
  wrap.style.display = open ? 'flex' : 'none';
  if (open) setTimeout(() => document.getElementById('entriesDateFilter')?.focus(), 60);
}

function resetEntriesFilters() {
  entriesTypeFilter = 'all';
  const s = document.getElementById('entriesSearchInput');
  const d = document.getElementById('entriesDateFilter');
  if (s) s.value = '';
  if (d) d.value = '';
  const sw = document.getElementById('entriesSearchWrap');
  const dw = document.getElementById('entriesDateWrap');
  if (sw) sw.style.display = 'none';
  if (dw) dw.style.display = 'none';
  setEntriesTypeFilter('all');
}

function getPartyIconMeta(party, type) {
  const p = String(party || '').toLowerCase();
  if (/food|chai|tea|hotel|khana|lunch|dinner/.test(p)) return { cls: 'food', ico: 'ti-tools-kitchen-2' };
  if (/auto|car|bike|petrol|fuel|travel/.test(p)) return { cls: 'auto', ico: 'ti-car' };
  if (/med|pill|pharma|doctor|clinic|hosp/.test(p)) return { cls: 'med', ico: 'ti-pill' };
  if (/ghar|home|rent|bijli/.test(p)) return { cls: 'home', ico: 'ti-home' };
  if (/salary|income|dividend|intt|bank|mutual|groww|invest/.test(p)) return { cls: 'salary', ico: 'ti-wallet' };
  return { cls: type === 'income' ? 'person-inc' : 'person', ico: 'ti-user' };
}

function formatDateGroupLabel(dateStr) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr || 'Other';
  const todayStr = getTodayDateStr();
  const yDate = new Date();
  yDate.setDate(yDate.getDate() - 1);
  const yStr = `${yDate.getFullYear()}-${String(yDate.getMonth() + 1).padStart(2, '0')}-${String(yDate.getDate()).padStart(2, '0')}`;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const shortFmt = dt.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
  if (dateStr === todayStr) return `Today, ${shortFmt}`;
  if (dateStr === yStr) return `Yesterday, ${shortFmt}`;
  return dt.getFullYear() !== new Date().getFullYear()
    ? dt.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
    : shortFmt;
}

function formatEntryTimeLabel(e) {
  if (e && e.time) return String(e.time).toLowerCase();
  const raw = e && (e.timestamp || e.savedAt || e.updatedAt);
  if (!raw) return '';
  const dt = new Date(raw);
  if (isNaN(dt.getTime())) return '';
  return dt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true }).toLowerCase();
}

function getEntrySortMs(e) {
  const datePart = /^\d{4}-\d{2}-\d{2}$/.test(e.date || '') ? e.date : '1970-01-01';
  const tsMs = new Date(e.timestamp || e.savedAt || e.updatedAt || (datePart + 'T00:00:00')).getTime();
  return { datePart, tsMs: Number.isFinite(tsMs) ? tsMs : 0 };
}

function renderSideEntries() {
  if (!entriesUnlocked) return;

  const totalIn = entries.filter(e => e.type === 'income').reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const totalOut = entries.filter(e => e.type === 'expense').reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const net = totalIn - totalOut;
  const fmtAmt = (n) => `₹${Math.abs(Math.round(n * 100) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

  const nwEl = document.getElementById('epNetBalance');
  const incEl = document.getElementById('epTotalInc');
  const expEl = document.getElementById('epTotalExp');
  if (nwEl) nwEl.textContent = `${net < 0 ? '-' : ''}${fmtAmt(net)}`;
  if (incEl) incEl.textContent = fmtAmt(totalIn);
  if (expEl) expEl.textContent = fmtAmt(totalOut);

  // Compute chronological running balance after every entry
  const chrono = [...entries].sort((a, b) => {
    const ka = getEntrySortMs(a);
    const kb = getEntrySortMs(b);
    if (ka.datePart !== kb.datePart) return ka.datePart.localeCompare(kb.datePart);
    return ka.tsMs - kb.tsMs;
  });
  const runningBalMap = new Map();
  let running = 0;
  chrono.forEach(e => {
    const amt = Number(e.amount) || 0;
    running += e.type === 'income' ? amt : -amt;
    runningBalMap.set(String(e.id), Math.round(running * 100) / 100);
  });

  const q = (document.getElementById('entriesSearchInput')?.value || '').toLowerCase().trim();
  const dateFilter = (document.getElementById('entriesDateFilter')?.value || '').trim();
  const filtered = [...entries]
    .sort((a, b) => {
      const ka = getEntrySortMs(a);
      const kb = getEntrySortMs(b);
      if (kb.datePart !== ka.datePart) return kb.datePart.localeCompare(ka.datePart);
      return kb.tsMs - ka.tsMs;
    })
    .filter(e => {
      if (entriesTypeFilter !== 'all' && e.type !== entriesTypeFilter) return false;
      if (dateFilter && String(e.date || '') !== dateFilter) return false;
      if (q) {
        const hit = String(e.party || '').toLowerCase().includes(q) ||
          String(e.notes || '').toLowerCase().includes(q) ||
          String(e.method || '').toLowerCase().includes(q) ||
          String(e.amount || '').includes(q);
        if (!hit) return false;
      }
      return true;
    });

  const listEl = document.getElementById('sideEntriesList');
  if (!listEl) return;
  if (!filtered.length) {
    listEl.innerHTML = `<div style="text-align:center;color:var(--muted);font-size:12.5px;padding:28px 12px;">No entries found.</div>`;
    return;
  }

  // Group newest-first by date
  const groups = [];
  const groupMap = new Map();
  filtered.slice(0, 180).forEach(e => {
    const dk = e.date || 'Other';
    if (!groupMap.has(dk)) {
      const grp = { dateKey: dk, items: [] };
      groupMap.set(dk, grp);
      groups.push(grp);
    }
    groupMap.get(dk).items.push(e);
  });

  listEl.innerHTML = groups.map(g => {
    const header = `<div class="entry-date-group-label">${escapeHtml(formatDateGroupLabel(g.dateKey))}</div>`;
    const cards = g.items.map(e => {
      const isInc = e.type === 'income';
      const iconMeta = getPartyIconMeta(e.party, e.type);
      const timeLabel = formatEntryTimeLabel(e);
      const subText = `${e.method || 'Cash'}${e.notes ? ' • ' + e.notes : ''}`;
      const bal = runningBalMap.has(String(e.id)) ? runningBalMap.get(String(e.id)) : 0;
      const balText = `${bal < 0 ? '-' : ''}${fmtAmt(bal)}`;
      return `
        <div class="entry-item">
          <div class="ei-cat-ico ${iconMeta.cls}"><i class="ti ${iconMeta.ico}"></i></div>
          <div class="ei-left">
            <div class="ei-party">${escapeHtml(e.party || 'Self')}</div>
            <div class="ei-sub">${escapeHtml(subText)}</div>
            ${timeLabel ? `<div class="ei-time">${escapeHtml(timeLabel)}</div>` : ''}
          </div>
          <div class="ei-right">
            <div class="ei-top-row">
              <div class="ei-amt ${isInc ? 'inc' : 'exp'}">${isInc ? '+ ' : '- '}${fmtAmt(Number(e.amount || 0))}</div>
              <button type="button" class="ei-dots-btn" onclick="openEditModal('${encodeURIComponent(e.id)}')" title="Edit or Delete Entry">
                <i class="ti ti-dots-vertical"></i>
              </button>
            </div>
            <div class="ei-bal${bal < 0 ? ' neg' : ''}">Balance: <strong>${escapeHtml(balText)}</strong></div>
          </div>
        </div>`;
    }).join('');
    return header + cards;
  }).join('');
}

function renderSideHistory() {
  const listEl = document.getElementById('sideHistoryList');
  if (!listEl) return;
  if (!entriesUnlocked) {
    listEl.innerHTML = '';
    return;
  }

  const q = (document.getElementById('historySearchInput')?.value || '').toLowerCase().trim();
  const filtered = q
    ? chatSessions.filter(s =>
        String(s.title || '').toLowerCase().includes(q) ||
        (Array.isArray(s.messages) && s.messages.some(m => String(m.text || '').toLowerCase().includes(q)))
      )
    : chatSessions;

  if (!filtered.length) {
    listEl.innerHTML = `<div style="text-align:center;color:var(--muted);font-size:12.5px;padding:28px 12px;">No saved chat history yet.</div>`;
    return;
  }

  listEl.innerHTML = filtered.slice(0, 40).map(s => {
    const dt = s.updatedAt ? new Date(s.updatedAt).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
    const msgCount = Array.isArray(s.messages) ? s.messages.length : 0;
    const activeCls = currentSessionId && String(currentSessionId) === String(s.id) ? ' active' : '';
    return `
      <div class="history-item${activeCls}" onclick="openHistorySession('${encodeURIComponent(s.id)}')">
        <div class="hi-left">
          <div class="hi-title">${escapeHtml(s.title || 'Saved Chat')}</div>
          <div class="hi-meta">${escapeHtml(dt)} · ${msgCount} messages</div>
        </div>
        <button type="button" class="hi-del-btn" onclick="deleteHistorySession('${encodeURIComponent(s.id)}', event)" title="Delete Chat">
          <i class="ti ti-trash"></i>
        </button>
      </div>`;
  }).join('');
}

function openHistorySession(encodedId) {
  if (!entriesUnlocked) return;
  const idStr = decodeURIComponent(encodedId);
  const sess = chatSessions.find(s => String(s.id) === idStr);
  if (!sess || !Array.isArray(sess.messages)) return;

  currentSessionId = String(sess.id);
  viewingSavedHistory = true;
  chatMessages = sess.messages.map(m => ({ ...m }));
  renderChatMessages();
  renderSideHistory();
  if (window.innerWidth <= 900) closeMobileEntriesDrawer();
  showToast(`Loaded chat (${autoLockSecondsLeft}s left before lock)`, 'info');
}

async function deleteHistorySession(encodedId, ev) {
  if (ev) ev.stopPropagation();
  if (!entriesUnlocked) return;
  const idStr = decodeURIComponent(encodedId);
  chatSessions = chatSessions.filter(s => String(s.id) !== idStr);
  saveChatSessionsLocal();
  if (currentSessionId === idStr) {
    chatMessages = [];
    currentSessionId = null;
    viewingSavedHistory = false;
    renderChatMessages();
  }
  renderSideHistory();
  await deleteChatSessionFromFirebase(idStr);
  showToast('Chat removed from history', 'info');
}

function openEditModal(encodedId) {
  if (!entriesUnlocked) return;
  const idStr = decodeURIComponent(encodedId);
  const entry = entries.find(e => String(e.id) === idStr);
  if (!entry) return;

  editingEntryId = idStr;
  setEditType(entry.type === 'income' ? 'income' : 'expense');

  const partySel = document.getElementById('editPartySelect');
  const parties = getAllowedParties();
  if (entry.party && !parties.includes(entry.party)) parties.push(entry.party);
  partySel.innerHTML = parties.map(p => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`).join('');
  partySel.value = entry.party || 'Self';

  const methSel = document.getElementById('editMethodSelect');
  const methods = Array.from(new Set([...(CFG.paymentMethods || ['Cash', 'UPI', 'Bank']), entry.method || 'Cash']));
  methSel.innerHTML = methods.map(m => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join('');
  methSel.value = entry.method || 'Cash';

  document.getElementById('editAmountInput').value = entry.amount;
  document.getElementById('editDateInput').value = entry.date || getTodayDateStr();
  document.getElementById('editNotesInput').value = entry.notes || '';
  document.getElementById('editEntryModal').style.display = 'flex';
}

function closeEditModal() {
  editingEntryId = null;
  document.getElementById('editEntryModal').style.display = 'none';
}

function setEditType(t) {
  editingEntryType = t === 'income' ? 'income' : 'expense';
  document.getElementById('editTypeExpBtn')?.classList.toggle('active', editingEntryType === 'expense');
  document.getElementById('editTypeIncBtn')?.classList.toggle('active', editingEntryType === 'income');
}

async function saveEditedEntry() {
  if (!entriesUnlocked || !editingEntryId) return;
  const idx = entries.findIndex(e => String(e.id) === String(editingEntryId));
  if (idx === -1) return;

  const amt = parseFloat(document.getElementById('editAmountInput').value);
  if (!amt || isNaN(amt) || amt <= 0) {
    showToast('Enter a valid amount', 'error');
    return;
  }

  const updated = {
    ...entries[idx],
    type: editingEntryType,
    amount: Math.round(amt * 100) / 100,
    party: document.getElementById('editPartySelect').value || 'Self',
    method: document.getElementById('editMethodSelect').value || 'Cash',
    date: document.getElementById('editDateInput').value || getTodayDateStr(),
    notes: (document.getElementById('editNotesInput').value || '').trim(),
    updatedAt: new Date().toISOString(),
    syncedWithCloud: false
  };
  entries[idx] = updated;
  saveEntriesLocal();
  renderSideEntries();
  closeEditModal();
  await pushEntryToFirebase(updated);
  showToast('Entry updated & synced ✓', 'success');
}

async function deleteEditedEntry() {
  if (!entriesUnlocked || !editingEntryId) return;
  if (!window.confirm('Delete this entry from site and synced app?')) return;
  const targetId = editingEntryId;
  entries = entries.filter(e => String(e.id) !== String(targetId));
  saveEntriesLocal();
  renderSideEntries();
  closeEditModal();
  await deleteEntryInFirebase(targetId);
  showToast('Entry deleted & synced ✓', 'success');
}
