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
      statement: m.statement ? {
        partyKey: m.statement.partyKey,
        partyLabel: m.statement.partyLabel,
        from: m.statement.from || null,
        to: m.statement.to || null,
        periodLabel: m.statement.periodLabel || 'All Time',
        entryCount: Number(m.statement.entryCount) || 0,
        totalPaid: Number(m.statement.totalPaid) || 0,
        totalReceived: Number(m.statement.totalReceived) || 0,
        closingBalance: Number(m.statement.closingBalance) || 0,
        openingBalance: Number(m.statement.openingBalance) || 0,
        statusNote: m.statement.statusNote || ''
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
  if (/\b(kya|kitna|kitne|kitni|kab|kisko|kisse|kaise|kaun|kon|kyu|kyun|kahan|batao|bataiye|dikhao|explain|who|what|when|where|why|how|which|tell|write|draft|code|translate|summarize|summary|calculate|calc|rate|price|gold|silver|petrol|dollar|weather|news|today|latest|balance|hisaab|hisab|total|summary|udhar|dues|receivable|payable|check|statement|statment|stament|pdf|excel|excle|excl|xlsx|xls|spreadsheet|sheet|ledger|report|download|export)\b/i.test(lower)) {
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
    '- Edit/Delete Entries: Once unlocked with the 4-digit PIN, click any entry (or the 3-dot icon) to open the receipt-style Edit Entry page to edit, share, or delete it across both site and app.',
    '- Party PDF & Excel Statements: In chat, ask e.g. "Sagar ka pdf statement do", "Ritesh ka excel statement nikalo", "Sagar ka is mahine ka pdf aur excel statement bhejo", or "All parties ka excel statement do" to generate clean downloadable PDF and .xlsx Excel statements.',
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

    // Check Party PDF / Excel Statement Request BEFORE entry creation
    const stmtReq = parseStatementRequest(text);
    if (stmtReq) {
      if (!stmtReq.partyKey) {
        const availableWithCounts = getPartiesWithEntryCounts();
        const hintList = availableWithCounts.length
          ? availableWithCounts.slice(0, 15).map(p => `• **${p.name}** (${p.count} entries)`).join('\n')
          : 'Abhi koi synced entries nahi mili hain.';
        chatMessages[thinkingIdx] = {
          id: 'a_' + Date.now(),
          role: 'ai',
          text: `Statement banane ke liye please **Party ka naam** likhein (ya **"All parties ka pdf/excel statement do"** likhein).\n\n${availableWithCounts.length ? '**Available Parties:**\n' + hintList + '\n\nExample: `Sagar ka pdf statement do` ya `Sagar ka excel statement do`' : hintList}`,
          ts: Date.now()
        };
        saveChatLocal();
        renderChatMessages();
        return;
      }

      const stmtData = buildStatementDataset(stmtReq.partyKey, stmtReq.dateRange);
      if (!stmtData.rows.length) {
        chatMessages[thinkingIdx] = {
          id: 'a_' + Date.now(),
          role: 'ai',
          text: `**${stmtData.partyLabel}** ke liye **${stmtData.periodLabel}** me koi entries nahi mili.\n\nAap **All Time** statement try karein, jaise: \`${stmtData.partyKey === '__ALL__' ? 'All parties' : stmtData.partyLabel} ka pdf statement do\`.`,
          ts: Date.now()
        };
        saveChatLocal();
        renderChatMessages();
        return;
      }

      let dlNote = '';
      if (stmtReq.format === 'pdf') {
        const ok = await generateStatementPdf(stmtData);
        dlNote = ok ? 'PDF statement download ho gaya hai ✓' : 'PDF generate karne me error aaya — niche button se retry karein.';
      } else if (stmtReq.format === 'excel') {
        const ok = await generateStatementExcel(stmtData);
        dlNote = ok ? 'Excel (.xlsx) statement download ho gaya hai ✓' : 'Excel generate karne me error aaya — niche button se retry karein.';
      } else if (stmtReq.format === 'both-auto') {
        const okPdf = await generateStatementPdf(stmtData);
        const okXls = await generateStatementExcel(stmtData);
        if (okPdf && okXls) dlNote = 'PDF aur Excel (.xlsx) dono statements download ho gaye hain ✓';
        else if (okPdf) dlNote = 'PDF download ho gaya ✓ (Excel ke liye niche button dabaye)';
        else if (okXls) dlNote = 'Excel download ho gaya ✓ (PDF ke liye niche button dabaye)';
        else dlNote = 'Niche buttons se PDF ya Excel download karein.';
      } else {
        dlNote = 'Niche button par click karke **PDF** ya **Excel (.xlsx)** download karein.';
      }

      chatMessages[thinkingIdx] = {
        id: 'a_' + Date.now(),
        role: 'ai',
        text: dlNote,
        statement: {
          partyKey: stmtData.partyKey,
          partyLabel: stmtData.partyLabel,
          from: stmtData.from,
          to: stmtData.to,
          periodLabel: stmtData.periodLabel,
          entryCount: stmtData.rows.length,
          totalPaid: stmtData.totalPaid,
          totalReceived: stmtData.totalReceived,
          openingBalance: stmtData.openingBalance,
          closingBalance: stmtData.closingBalance,
          statusNote: stmtData.statusNote
        },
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
    if (m.statement) {
      const s = m.statement;
      const specJson = encodeURIComponent(JSON.stringify({
        partyKey: s.partyKey,
        from: s.from || null,
        to: s.to || null,
        label: s.periodLabel || 'All Time'
      }));
      const fmtCur = (n) => `₹${Math.abs(round2(n)).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
      const netPrefix = round2(s.closingBalance) < 0 ? '-' : '';
      return `
        <div class="msg-row ai">
          <div class="chat-statement-card">
            <div class="csc-head">
              <div class="csc-title-wrap">
                <div class="csc-ico"><i class="ti ti-file-analytics"></i></div>
                <div style="min-width:0;">
                  <div class="csc-title">${escapeHtml(s.partyLabel)} Statement</div>
                  <div class="csc-sub">${escapeHtml(s.periodLabel || 'All Time')} · ${Number(s.entryCount) || 0} entries</div>
                </div>
              </div>
            </div>
            <div class="csc-stats">
              <div class="csc-stat">
                <div class="csc-stat-label">Received</div>
                <div class="csc-stat-val inc">+${fmtCur(s.totalReceived)}</div>
              </div>
              <div class="csc-stat">
                <div class="csc-stat-label">Paid</div>
                <div class="csc-stat-val exp">-${fmtCur(s.totalPaid)}</div>
              </div>
              <div class="csc-stat">
                <div class="csc-stat-label">Net Bal</div>
                <div class="csc-stat-val">${netPrefix}${fmtCur(s.closingBalance)}</div>
              </div>
            </div>
            ${s.statusNote ? `<div class="csc-note">${formatRichText(s.statusNote)}</div>` : ''}
            ${m.text ? `<div class="csc-note">${formatRichText(m.text)}</div>` : ''}
            <div class="csc-actions">
              <button type="button" class="csc-dl-btn pdf" onclick="downloadStatementFromSpec('${specJson}', 'pdf')">
                <i class="ti ti-file-type-pdf"></i> Download PDF
              </button>
              <button type="button" class="csc-dl-btn excel" onclick="downloadStatementFromSpec('${specJson}', 'excel')">
                <i class="ti ti-file-spreadsheet"></i> Download Excel
              </button>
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
        <div class="entry-item" onclick="openEditModal('${encodeURIComponent(e.id)}')">
          <div class="ei-cat-ico ${iconMeta.cls}"><i class="ti ${iconMeta.ico}"></i></div>
          <div class="ei-left">
            <div class="ei-party">${escapeHtml(e.party || 'Self')}</div>
            <div class="ei-sub">${escapeHtml(subText)}</div>
            ${timeLabel ? `<div class="ei-time">${escapeHtml(timeLabel)}</div>` : ''}
          </div>
          <div class="ei-right">
            <div class="ei-top-row">
              <div class="ei-amt ${isInc ? 'inc' : 'exp'}">${isInc ? '+ ' : '- '}${fmtAmt(Number(e.amount || 0))}</div>
              <button type="button" class="ei-dots-btn" onclick="event.stopPropagation(); openEditModal('${encodeURIComponent(e.id)}')" title="Edit or Delete Entry">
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

function formatDateDDMMYYYY(isoDate) {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(String(isoDate))) return String(isoDate || '');
  const [y, m, d] = String(isoDate).split('-');
  return `${d}/${m}/${y}`;
}

function formatReceiptDateTime(entry) {
  const datePart = formatDateDDMMYYYY(entry && entry.date ? entry.date : getTodayDateStr());
  let timePart = '';
  if (entry && entry.time) {
    timePart = String(entry.time).trim().toUpperCase();
  } else {
    const rawTs = entry && (entry.timestamp || entry.savedAt || entry.updatedAt);
    const dt = rawTs ? new Date(rawTs) : new Date();
    if (!isNaN(dt.getTime())) {
      timePart = dt.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true }).toUpperCase();
    }
  }
  return timePart ? `${datePart} at ${timePart}` : datePart;
}

function openReceiptDatePicker() {
  const dateInp = document.getElementById('editDateInput');
  if (!dateInp) return;
  try {
    if (typeof dateInp.showPicker === 'function') {
      dateInp.showPicker();
      return;
    }
  } catch (e) {}
  dateInp.style.pointerEvents = 'auto';
  dateInp.focus();
  dateInp.click();
  setTimeout(() => { dateInp.style.pointerEvents = 'none'; }, 100);
}

function syncReceiptPreview() {
  const amtInp = document.getElementById('editAmountInput');
  if (amtInp) {
    const valStr = String(amtInp.value || '0');
    const widthCh = Math.max(1.2, valStr.length * 1.02 + 0.15);
    amtInp.style.width = `${Math.min(12, widthCh)}ch`;
  }
  const party = document.getElementById('editPartySelect')?.value || 'Self';
  const method = document.getElementById('editMethodSelect')?.value || 'Cash';
  const dateVal = document.getElementById('editDateInput')?.value || getTodayDateStr();
  const isInc = editingEntryType === 'income';

  const prefixEl = document.getElementById('editPartyPrefix');
  const partySubEl = document.getElementById('editPartySub');
  const methodSubEl = document.getElementById('editMethodSub');
  const dateDisplayEl = document.getElementById('editDateDisplay');
  const dtDisplayEl = document.getElementById('editDateTimeDisplay');

  if (prefixEl) prefixEl.textContent = isInc ? 'From:' : 'To:';
  if (partySubEl) partySubEl.textContent = `Party Name: ${party}`;
  if (methodSubEl) methodSubEl.textContent = `${isInc ? 'Received' : 'Paid'} via ${method}`;
  if (dateDisplayEl) dateDisplayEl.textContent = formatDateDDMMYYYY(dateVal);

  const orig = editingEntryId ? entries.find(e => String(e.id) === String(editingEntryId)) : null;
  if (dtDisplayEl) {
    dtDisplayEl.textContent = formatReceiptDateTime({
      ...(orig || {}),
      date: dateVal
    });
  }
}

function openEditModal(encodedId) {
  if (!entriesUnlocked) return;
  const idStr = decodeURIComponent(encodedId);
  const entry = entries.find(e => String(e.id) === idStr);
  if (!entry) return;

  editingEntryId = idStr;

  const partySel = document.getElementById('editPartySelect');
  const parties = getAllowedParties();
  if (entry.party && !parties.includes(entry.party)) parties.push(entry.party);
  partySel.innerHTML = parties.map(p => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`).join('');
  partySel.value = entry.party || 'Self';

  const methSel = document.getElementById('editMethodSelect');
  const methods = Array.from(new Set([...(CFG.paymentMethods || ['Cash', 'UPI', 'Bank']), entry.method || 'Cash']));
  methSel.innerHTML = methods.map(m => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join('');
  methSel.value = entry.method || 'Cash';

  const amtNum = Number(entry.amount);
  document.getElementById('editAmountInput').value = Number.isFinite(amtNum) ? String(amtNum) : '0';
  document.getElementById('editDateInput').value = entry.date || getTodayDateStr();
  document.getElementById('editNotesInput').value = entry.notes || '';
  setEditType(entry.type === 'income' ? 'income' : 'expense');
  syncReceiptPreview();
  document.getElementById('editEntryModal').style.display = 'flex';
}

function closeEditModal() {
  editingEntryId = null;
  const modal = document.getElementById('editEntryModal');
  if (modal) modal.style.display = 'none';
}

function setEditType(t) {
  editingEntryType = t === 'income' ? 'income' : 'expense';
  document.getElementById('editTypeExpBtn')?.classList.toggle('active', editingEntryType === 'expense');
  document.getElementById('editTypeIncBtn')?.classList.toggle('active', editingEntryType === 'income');
  syncReceiptPreview();
}

async function shareEditedEntry() {
  const amt = parseFloat(document.getElementById('editAmountInput')?.value || '0') || 0;
  const party = document.getElementById('editPartySelect')?.value || 'Self';
  const method = document.getElementById('editMethodSelect')?.value || 'Cash';
  const dateVal = formatDateDDMMYYYY(document.getElementById('editDateInput')?.value || getTodayDateStr());
  const notes = (document.getElementById('editNotesInput')?.value || '').trim();
  const isInc = editingEntryType === 'income';
  const lines = [
    'DayToDay Entry Receipt',
    `Type: ${isInc ? 'Receive (+)' : 'Payment (-)'}`,
    `Amount: ₹${amt.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`,
    `${isInc ? 'From' : 'To'}: ${party}`,
    `Payment Method: ${method}`,
    `Date: ${dateVal}`
  ];
  if (notes) lines.push(`Notes: ${notes}`);
  const shareText = lines.join('\n');

  try {
    if (navigator.share) {
      await navigator.share({ title: `DayToDay Receipt - ${party}`, text: shareText });
      return;
    }
  } catch (e) {
    if (e && e.name === 'AbortError') return;
  }
  try {
    await navigator.clipboard.writeText(shareText);
    showToast('Receipt copied to clipboard ✓', 'success');
  } catch (e) {
    showToast('Share ready — copy from entry details', 'info');
  }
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

// ===== PARTY PDF & EXCEL (.XLSX) STATEMENT GENERATOR =====
const STATEMENT_CATEGORY_SET = new Set([
  'self', 'food', 'auto', 'medicine', 'doctor', 'ghar', 'office expence',
  'salary', 'bank charges', 'bank intt', 'dividend', 'other income',
  'other investment', 'mutual fund', 'groww stock market', 'other goal', 'apj emi'
]);

const _loadedScripts = new Map();
function ensureExternalScript(checkFn, url) {
  if (checkFn()) return Promise.resolve(true);
  if (_loadedScripts.has(url)) return _loadedScripts.get(url);
  const p = new Promise((resolve) => {
    const s = document.createElement('script');
    s.src = url;
    s.async = true;
    s.onload = () => resolve(checkFn());
    s.onerror = () => resolve(false);
    document.head.appendChild(s);
  });
  _loadedScripts.set(url, p);
  return p;
}

function round2(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

function fmtIndianNum(n) {
  return Math.abs(round2(n)).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtAsciiRs(n) {
  const r = round2(n);
  return `${r < 0 ? '-' : ''}Rs. ${fmtIndianNum(r)}`;
}

function fmtSymbolRs(n) {
  const r = round2(n);
  return `${r < 0 ? '-' : ''}₹${fmtIndianNum(r)}`;
}

function sanitizePdfAscii(str) {
  return String(str == null ? '' : str)
    .replace(/\u20B9/g, 'Rs. ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022/g, '-')
    .replace(/\u00A0/g, ' ')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function containsNonLatinScript(str) {
  const cleaned = sanitizePdfAscii(str);
  return /[^\x20-\x7E]/.test(cleaned);
}

function safeFileSlug(str) {
  const cleaned = String(str || 'All_Parties')
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || 'Statement';
}

function toIsoDateYMD(y, m, d) {
  const yy = Number(y) < 100 ? 2000 + Number(y) : Number(y);
  const mm = Number(m);
  const dd = Number(d);
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
  return `${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

function parseLocalDateRange(text) {
  const q = String(text || '').toLowerCase();
  const now = new Date();
  const curY = now.getFullYear();
  const curM = now.getMonth() + 1;

  // Explicit DD/MM/YYYY to/se DD/MM/YYYY
  const dmyRange = q.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})\s*(?:to|se|tak|-|–|—)\s*(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/i);
  if (dmyRange) {
    const f = toIsoDateYMD(dmyRange[3], dmyRange[2], dmyRange[1]);
    const t = toIsoDateYMD(dmyRange[6], dmyRange[5], dmyRange[4]);
    if (f && t) {
      const [from, to] = f <= t ? [f, t] : [t, f];
      return { from, to, label: `${formatDateDDMMYYYY(from)} to ${formatDateDDMMYYYY(to)}` };
    }
  }

  // Explicit YYYY-MM-DD to/se YYYY-MM-DD
  const ymdRange = q.match(/(\d{4})-(\d{2})-(\d{2})\s*(?:to|se|tak|-|–|—)\s*(\d{4})-(\d{2})-(\d{2})/i);
  if (ymdRange) {
    const f = `${ymdRange[1]}-${ymdRange[2]}-${ymdRange[3]}`;
    const t = `${ymdRange[4]}-${ymdRange[5]}-${ymdRange[6]}`;
    const [from, to] = f <= t ? [f, t] : [t, f];
    return { from, to, label: `${formatDateDDMMYYYY(from)} to ${formatDateDDMMYYYY(to)}` };
  }

  if (/\b(today|aaj)\b/i.test(q)) {
    const td = getTodayDateStr();
    return { from: td, to: td, label: `Today (${formatDateDDMMYYYY(td)})` };
  }
  if (/\b(yesterday|kal)\b/i.test(q)) {
    const y = new Date(now);
    y.setDate(y.getDate() - 1);
    const yd = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`;
    return { from: yd, to: yd, label: `Yesterday (${formatDateDDMMYYYY(yd)})` };
  }
  if (/\b(this\s*week|is\s*hafte|iss\s*hafte)\b/i.test(q)) {
    const s = new Date(now);
    const day = (s.getDay() + 6) % 7;
    s.setDate(s.getDate() - day);
    const from = `${s.getFullYear()}-${String(s.getMonth() + 1).padStart(2, '0')}-${String(s.getDate()).padStart(2, '0')}`;
    const to = getTodayDateStr();
    return { from, to, label: `This Week (${formatDateDDMMYYYY(from)} to ${formatDateDDMMYYYY(to)})` };
  }
  if (/\b(last\s*month|pichh?le\s*mahin[ea]|previous\s*month)\b/i.test(q)) {
    const prev = new Date(curY, curM - 2, 1);
    const py = prev.getFullYear();
    const pm = prev.getMonth() + 1;
    const lastDay = new Date(py, pm, 0).getDate();
    const from = `${py}-${String(pm).padStart(2, '0')}-01`;
    const to = `${py}-${String(pm).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
    const mName = prev.toLocaleString('en-US', { month: 'long', year: 'numeric' });
    return { from, to, label: mName };
  }
  if (/\b(this\s*month|is\s*mahin[ea]|iss\s*mahin[ea]|current\s*month)\b/i.test(q)) {
    const lastDay = new Date(curY, curM, 0).getDate();
    const from = `${curY}-${String(curM).padStart(2, '0')}-01`;
    const to = `${curY}-${String(curM).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
    const mName = now.toLocaleString('en-US', { month: 'long', year: 'numeric' });
    return { from, to, label: mName };
  }
  if (/\b(this\s*year|is\s*saal|iss\s*saal|current\s*year)\b/i.test(q)) {
    return { from: `${curY}-01-01`, to: `${curY}-12-31`, label: `Year ${curY}` };
  }

  // Named month (+ optional year)
  const months = [
    ['january', 'jan'], ['february', 'feb'], ['march', 'mar'], ['april', 'apr'],
    ['may'], ['june', 'jun'], ['july', 'jul'], ['august', 'aug'],
    ['september', 'sept', 'sep'], ['october', 'oct'], ['november', 'nov'], ['december', 'dec']
  ];
  for (let i = 0; i < months.length; i++) {
    const pat = new RegExp(`\\b(${months[i].join('|')})\\b(?:\\s+(\\d{4}))?`, 'i');
    const mm = q.match(pat);
    if (mm) {
      let yr = mm[2] ? parseInt(mm[2], 10) : curY;
      if (!mm[2] && i + 1 > curM) yr = curY - 1;
      const lastDay = new Date(yr, i + 1, 0).getDate();
      const from = `${yr}-${String(i + 1).padStart(2, '0')}-01`;
      const to = `${yr}-${String(i + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
      const label = new Date(yr, i, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' });
      return { from, to, label };
    }
  }

  return { from: null, to: null, label: 'All Time' };
}

function levenshteinDist(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

function getPartiesWithEntryCounts() {
  const map = new Map();
  entries.forEach(e => {
    const name = String(e && e.party ? e.party : 'Self').trim() || 'Self';
    const key = name.toLowerCase();
    if (!map.has(key)) map.set(key, { name, count: 0 });
    map.get(key).count += 1;
  });
  return Array.from(map.values()).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

function findPartyForStatement(text) {
  const q = String(text || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!q) return null;

  // All parties check
  if (/\b(all\s*part(y|ies)|sab\s*part(y|ies)|sabhi\s*part(y|ies)|complete\s*statement|full\s*statement|poora\s*hisab|pura\s*hisab|poora\s*hisaab|pura\s*hisaab|total\s*statement|all\s*entries|sab\s*statement|सभी)\b/i.test(text)) {
    return '__ALL__';
  }

  const allowed = getAllowedParties().filter(Boolean);
  const sorted = [...allowed].sort((a, b) => b.length - a.length);

  // 1. Exact word-boundary / phrase match (longest first)
  for (const p of sorted) {
    const pl = p.toLowerCase().trim();
    if (!pl) continue;
    const escaped = pl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?:^|\\s)${escaped}(?:$|\\s)`, 'i');
    if (re.test(q)) return p;
  }

  // 2. Fuzzy token match for minor typos (e.g., sagr -> Sagar, ritsh -> Ritesh)
  const stopWords = new Set([
    'ka', 'ki', 'ke', 'ko', 'se', 'me', 'mein', 'par', 'tak', 'do', 'de', 'dena', 'banao', 'bana',
    'nikalo', 'nikal', 'bhejo', 'bhej', 'chahiye', 'please', 'pls', 'plz', 'mujhe', 'mere', 'mera',
    'meri', 'is', 'iss', 'this', 'last', 'month', 'mahine', 'mahina', 'week', 'year', 'saal', 'today',
    'aaj', 'kal', 'statement', 'statment', 'stament', 'pdf', 'excel', 'excle', 'excl', 'xlsx', 'xls',
    'sheet', 'spreadsheet', 'ledger', 'report', 'hisab', 'hisaab', 'generate', 'create', 'make',
    'export', 'download', 'send', 'give', 'for', 'of', 'the', 'and', 'aur', 'or', 'party', 'entries',
    'entry', 'all', 'full', 'complete', 'to', 'from', 'account', 'file', 'format', 'in', 'with',
    'data', 'list', 'summary', 'record', 'records', 'detail', 'details', 'karo', 'karke', 'kar'
  ]);
  const tokens = q.split(' ').filter(t => t.length >= 3 && !stopWords.has(t));
  let bestMatch = null;
  let bestScore = Infinity;
  for (const tok of tokens) {
    for (const p of sorted) {
      const pl = p.toLowerCase().trim();
      if (pl.includes(' ')) continue;
      if (Math.abs(pl.length - tok.length) > 2) continue;
      const dist = levenshteinDist(tok, pl);
      const maxAllowed = pl.length <= 4 ? 1 : 2;
      if (dist <= maxAllowed && dist < bestScore) {
        bestScore = dist;
        bestMatch = p;
      }
    }
  }
  return bestMatch;
}

function parseStatementRequest(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();

  const hasPdf = /\b(pdf|पीडीएफ)\b/i.test(raw);
  const hasExcel = /\b(excel|excle|excl|xlsx|xls|spreadsheet|sheet|एक्सेल|शीट)\b/i.test(raw);
  const hasStmtWord = /\b(statement|statment|stament|ledger|report|export|download|स्टेटमेंट|लेजर)\b/i.test(raw);

  if (!hasPdf && !hasExcel && !hasStmtWord) return null;
  // Avoid hijacking pure general knowledge questions like "What is a PDF?"
  if (/\b(what\s+is|kya\s+hota|kaise\s+use|definition|full\s*form)\b/i.test(lower) && !/\b(ka|ki|ke|for|of)\b/i.test(lower)) {
    return null;
  }

  let format = 'choice';
  if (hasPdf && hasExcel) format = 'both-auto';
  else if (hasPdf) format = 'pdf';
  else if (hasExcel) format = 'excel';

  const partyKey = findPartyForStatement(raw);
  const dateRange = parseLocalDateRange(raw);

  return { partyKey, format, dateRange };
}

function buildStatementDataset(partyKey, dateRange) {
  const isAll = partyKey === '__ALL__';
  const targetLower = isAll ? '' : String(partyKey || '').trim().toLowerCase();
  const from = dateRange && dateRange.from ? String(dateRange.from) : null;
  const to = dateRange && dateRange.to ? String(dateRange.to) : null;

  const partyEntries = entries.filter(e => {
    if (!e) return false;
    if (isAll) return true;
    return String(e.party || 'Self').trim().toLowerCase() === targetLower;
  });

  const sortedAll = [...partyEntries].sort((a, b) => {
    const ka = getEntrySortMs(a);
    const kb = getEntrySortMs(b);
    if (ka.datePart !== kb.datePart) return ka.datePart.localeCompare(kb.datePart);
    return ka.tsMs - kb.tsMs;
  });

  let openingBalance = 0;
  const periodEntries = [];
  sortedAll.forEach(e => {
    const d = String(e.date || '').trim();
    const amt = round2(e.amount);
    if (from && /^\d{4}-\d{2}-\d{2}$/.test(d) && d < from) {
      openingBalance = round2(openingBalance + (e.type === 'income' ? amt : -amt));
      return;
    }
    if (to && /^\d{4}-\d{2}-\d{2}$/.test(d) && d > to) return;
    periodEntries.push(e);
  });

  let running = openingBalance;
  let totalReceived = 0;
  let totalPaid = 0;
  const partySummaryMap = new Map();

  const rows = periodEntries.map((e, idx) => {
    const isInc = e.type === 'income';
    const amt = round2(e.amount);
    const paid = isInc ? 0 : amt;
    const recd = isInc ? amt : 0;
    totalPaid = round2(totalPaid + paid);
    totalReceived = round2(totalReceived + recd);
    running = round2(running + recd - paid);

    const pName = String(e.party || 'Self').trim() || 'Self';
    const pKey = pName.toLowerCase();
    const prev = partySummaryMap.get(pKey) || { party: pName, count: 0, paid: 0, received: 0, net: 0 };
    prev.count += 1;
    prev.paid = round2(prev.paid + paid);
    prev.received = round2(prev.received + recd);
    prev.net = round2(prev.received - prev.paid);
    partySummaryMap.set(pKey, prev);

    return {
      sno: idx + 1,
      date: e.date || '',
      dateDisplay: formatDateDDMMYYYY(e.date || ''),
      time: e.time ? String(e.time).trim() : '',
      type: isInc ? 'Receive' : 'Payment',
      party: pName,
      method: String(e.method || 'Cash').trim(),
      notes: String(e.notes || '').trim(),
      paid,
      received: recd,
      balance: running
    };
  });

  const closingBalance = round2(openingBalance + totalReceived - totalPaid);
  const partyLabel = isAll ? 'All Parties' : (partyEntries[0]?.party || partyKey);
  const isCategoryOrAll = isAll || STATEMENT_CATEGORY_SET.has(targetLower);

  let statusNote = '';
  if (!isCategoryOrAll) {
    const due = round2(totalPaid - totalReceived - openingBalance);
    if (Math.abs(due) < 0.01) {
      statusNote = `Account settled: **${partyLabel}** ke saath koi pending balance nahi hai.`;
    } else if (due > 0) {
      statusNote = `**${partyLabel}** se **${fmtSymbolRs(due)}** lena hai (Receivable).`;
    } else {
      statusNote = `**${partyLabel}** ko **${fmtSymbolRs(Math.abs(due))}** dena hai (Payable).`;
    }
  } else {
    statusNote = `Closing Net Balance (Received - Paid): **${fmtSymbolRs(closingBalance)}**`;
  }

  let periodLabel = (dateRange && dateRange.label) ? dateRange.label : 'All Time';
  if (periodLabel === 'All Time' && rows.length) {
    periodLabel = `${rows[0].dateDisplay} to ${rows[rows.length - 1].dateDisplay}`;
  }

  const partySummary = Array.from(partySummaryMap.values()).sort((a, b) => a.party.localeCompare(b.party));

  return {
    isAll,
    partyKey,
    partyLabel,
    from,
    to,
    periodLabel,
    generatedAt: `${formatDateDDMMYYYY(getTodayDateStr())} ${new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true }).toUpperCase()}`,
    openingBalance,
    totalPaid,
    totalReceived,
    closingBalance,
    statusNote,
    rows,
    partySummary
  };
}

async function generateStatementPdf(stmt) {
  try {
    const hasJsPdf = await ensureExternalScript(
      () => Boolean(window.jspdf && window.jspdf.jsPDF),
      'https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js'
    );
    if (!hasJsPdf) {
      showToast('PDF library load nahi hui — internet check karein.', 'error');
      return false;
    }

    const needsUnicodeShape = containsNonLatinScript(stmt.partyLabel) ||
      stmt.rows.some(r => containsNonLatinScript(r.party) || containsNonLatinScript(r.method) || containsNonLatinScript(r.notes));

    const fileName = `DayToDay_${safeFileSlug(stmt.partyLabel)}_Statement_${getTodayDateStr()}.pdf`;

    if (needsUnicodeShape) {
      const hasH2C = await ensureExternalScript(
        () => Boolean(window.html2canvas),
        'https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js'
      );
      if (hasH2C) {
        return await generateUnicodePdfViaCanvas(stmt, fileName);
      }
    }

    const hasAutoTable = await ensureExternalScript(
      () => Boolean(window.jspdf && window.jspdf.jsPDF && window.jspdf.jsPDF.API && window.jspdf.jsPDF.API.autoTable),
      'https://cdn.jsdelivr.net/npm/jspdf-autotable@3.8.2/dist/jspdf.plugin.autotable.min.js'
    );
    if (!hasAutoTable) {
      showToast('PDF table library load nahi hui.', 'error');
      return false;
    }

    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();
    const margin = 34;

    // Header Banner
    doc.setFillColor(15, 23, 42);
    doc.rect(0, 0, pageW, 86, 'F');
    doc.setFillColor(16, 185, 129);
    doc.rect(0, 82, pageW, 4, 'F');

    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(18);
    doc.text('DayToDay Account Statement', margin, 34);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10.5);
    doc.setTextColor(203, 213, 225);
    doc.text(`Party: ${sanitizePdfAscii(stmt.partyLabel)}`, margin, 54);
    doc.text(`Period: ${sanitizePdfAscii(stmt.periodLabel)}`, margin, 70);

    doc.setFontSize(9);
    doc.text(`Generated: ${sanitizePdfAscii(stmt.generatedAt)}`, pageW - margin, 54, { align: 'right' });
    doc.text(`Entries: ${stmt.rows.length}`, pageW - margin, 70, { align: 'right' });

    // Summary Cards (3 equal boxes)
    const boxY = 104;
    const gap = 10;
    const boxW = (pageW - margin * 2 - gap * 2) / 3;
    const boxH = 52;
    const cards = [
      { label: 'TOTAL RECEIVED (CR)', val: fmtAsciiRs(stmt.totalReceived), bg: [236, 253, 245], border: [167, 243, 208], color: [5, 150, 105] },
      { label: 'TOTAL PAID (DR)', val: fmtAsciiRs(stmt.totalPaid), bg: [254, 242, 242], border: [254, 202, 202], color: [220, 38, 38] },
      { label: 'CLOSING BALANCE', val: fmtAsciiRs(stmt.closingBalance), bg: [241, 245, 249], border: [203, 213, 225], color: [15, 23, 42] }
    ];
    cards.forEach((c, i) => {
      const bx = margin + i * (boxW + gap);
      doc.setFillColor(...c.bg);
      doc.setDrawColor(...c.border);
      doc.setLineWidth(1);
      doc.roundedRect(bx, boxY, boxW, boxH, 6, 6, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(100, 116, 139);
      doc.text(c.label, bx + 10, boxY + 17);
      doc.setFontSize(12);
      doc.setTextColor(...c.color);
      doc.text(c.val, bx + 10, boxY + 38);
    });

    // Status line
    const plainStatus = sanitizePdfAscii(String(stmt.statusNote || '').replace(/\*\*/g, ''));
    let startY = boxY + boxH + 18;
    if (plainStatus) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.setTextColor(30, 41, 59);
      doc.text(plainStatus, margin, startY);
      startY += 12;
    }

    const bodyRows = [];
    if (stmt.from && Math.abs(stmt.openingBalance) > 0.001) {
      bodyRows.push([
        '',
        formatDateDDMMYYYY(stmt.from),
        'Opening',
        '-',
        'Opening Balance (before period)',
        '-',
        '-',
        fmtAsciiRs(stmt.openingBalance)
      ]);
    }
    stmt.rows.forEach(r => {
      bodyRows.push([
        String(r.sno),
        r.dateDisplay,
        r.type,
        sanitizePdfAscii(stmt.isAll ? r.party : r.method),
        sanitizePdfAscii(stmt.isAll ? (r.notes ? `${r.method} - ${r.notes}` : r.method) : (r.notes || '-')),
        r.paid > 0 ? fmtIndianNum(r.paid) : '-',
        r.received > 0 ? fmtIndianNum(r.received) : '-',
        `${r.balance < 0 ? '-' : ''}${fmtIndianNum(r.balance)}`
      ]);
    });

    bodyRows.push([
      '',
      '',
      '',
      '',
      'TOTAL (Amounts in Rs.)',
      fmtIndianNum(stmt.totalPaid),
      fmtIndianNum(stmt.totalReceived),
      `${stmt.closingBalance < 0 ? '-' : ''}${fmtIndianNum(stmt.closingBalance)}`
    ]);

    const col3Header = stmt.isAll ? 'Party' : 'Method';
    const col4Header = stmt.isAll ? 'Method / Notes' : 'Notes / Details';

    doc.autoTable({
      startY,
      margin: { left: margin, right: margin, bottom: 38 },
      head: [['#', 'Date', 'Type', col3Header, col4Header, 'Paid (Dr)', 'Recv (Cr)', 'Balance']],
      body: bodyRows,
      theme: 'grid',
      headStyles: {
        fillColor: [15, 23, 42],
        textColor: [255, 255, 255],
        fontSize: 8.2,
        fontStyle: 'bold',
        halign: 'left',
        cellPadding: 6
      },
      styles: {
        font: 'helvetica',
        fontSize: 8,
        textColor: [30, 41, 59],
        cellPadding: 5.5,
        lineColor: [226, 232, 240],
        lineWidth: 0.5,
        overflow: 'linebreak'
      },
      alternateRowStyles: {
        fillColor: [248, 250, 252]
      },
      columnStyles: {
        0: { cellWidth: 24, halign: 'center' },
        1: { cellWidth: 56 },
        2: { cellWidth: 44 },
        3: { cellWidth: stmt.isAll ? 72 : 58 },
        4: { cellWidth: 'auto' },
        5: { cellWidth: 56, halign: 'right' },
        6: { cellWidth: 56, halign: 'right' },
        7: { cellWidth: 62, halign: 'right', fontStyle: 'bold' }
      },
      didParseCell: (data) => {
        if (data.section === 'body') {
          const isTotalRow = data.row.index === bodyRows.length - 1;
          if (isTotalRow) {
            data.cell.styles.fillColor = [226, 232, 240];
            data.cell.styles.fontStyle = 'bold';
            data.cell.styles.textColor = [15, 23, 42];
          } else {
            if (data.column.index === 5 && data.cell.raw !== '-') data.cell.styles.textColor = [220, 38, 38];
            if (data.column.index === 6 && data.cell.raw !== '-') data.cell.styles.textColor = [5, 150, 105];
          }
        }
      },
      didDrawPage: (data) => {
        const pageNum = doc.internal.getNumberOfPages();
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8);
        doc.setTextColor(148, 163, 184);
        doc.text(`DayToDay Statement · ${sanitizePdfAscii(stmt.partyLabel)}`, margin, pageH - 18);
        doc.text(`Page ${data.pageNumber} of ${pageNum}`, pageW - margin, pageH - 18, { align: 'right' });
      }
    });

    doc.save(fileName);
    showToast(`PDF downloaded: ${stmt.partyLabel} ✓`, 'success');
    return true;
  } catch (err) {
    console.error('PDF generation error:', err);
    showToast('PDF generate karne me problem aayi.', 'error');
    return false;
  }
}

// Browser HarfBuzz-shaped fallback for statements containing Hindi/Devanagari notes
async function generateUnicodePdfViaCanvas(stmt, fileName) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();

  const ROWS_FIRST_PAGE = 17;
  const ROWS_NEXT_PAGE = 24;
  const chunks = [];
  if (stmt.rows.length <= ROWS_FIRST_PAGE) {
    chunks.push(stmt.rows);
  } else {
    chunks.push(stmt.rows.slice(0, ROWS_FIRST_PAGE));
    for (let i = ROWS_FIRST_PAGE; i < stmt.rows.length; i += ROWS_NEXT_PAGE) {
      chunks.push(stmt.rows.slice(i, i + ROWS_NEXT_PAGE));
    }
  }

  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-10000px;top:0;width:794px;background:#fff;z-index:-1;';
  document.body.appendChild(host);

  try {
    for (let pIdx = 0; pIdx < chunks.length; pIdx++) {
      const pageRows = chunks[pIdx];
      const isFirst = pIdx === 0;
      const isLast = pIdx === chunks.length - 1;

      const rowsHtml = pageRows.map((r, i) => `
        <tr style="background:${i % 2 === 1 ? '#f8fafc' : '#ffffff'};">
          <td style="padding:6px 5px;border:1px solid #e2e8f0;text-align:center;">${r.sno}</td>
          <td style="padding:6px 6px;border:1px solid #e2e8f0;white-space:nowrap;">${escapeHtml(r.dateDisplay)}</td>
          <td style="padding:6px 6px;border:1px solid #e2e8f0;">${escapeHtml(r.type)}</td>
          <td style="padding:6px 6px;border:1px solid #e2e8f0;">${escapeHtml(stmt.isAll ? r.party : r.method)}</td>
          <td style="padding:6px 6px;border:1px solid #e2e8f0;word-break:break-word;">${escapeHtml(stmt.isAll ? (r.notes ? r.method + ' - ' + r.notes : r.method) : (r.notes || '-'))}</td>
          <td style="padding:6px 6px;border:1px solid #e2e8f0;text-align:right;color:#dc2626;white-space:nowrap;">${r.paid > 0 ? '₹' + fmtIndianNum(r.paid) : '-'}</td>
          <td style="padding:6px 6px;border:1px solid #e2e8f0;text-align:right;color:#059669;white-space:nowrap;">${r.received > 0 ? '₹' + fmtIndianNum(r.received) : '-'}</td>
          <td style="padding:6px 6px;border:1px solid #e2e8f0;text-align:right;font-weight:700;white-space:nowrap;">${fmtSymbolRs(r.balance)}</td>
        </tr>`).join('');

      const openingHtml = isFirst && stmt.from && Math.abs(stmt.openingBalance) > 0.001
        ? `<tr style="background:#f1f5f9;font-weight:600;">
            <td style="padding:6px 5px;border:1px solid #e2e8f0;"></td>
            <td style="padding:6px 6px;border:1px solid #e2e8f0;">${escapeHtml(formatDateDDMMYYYY(stmt.from))}</td>
            <td style="padding:6px 6px;border:1px solid #e2e8f0;">Opening</td>
            <td style="padding:6px 6px;border:1px solid #e2e8f0;">-</td>
            <td style="padding:6px 6px;border:1px solid #e2e8f0;">Opening Balance</td>
            <td style="padding:6px 6px;border:1px solid #e2e8f0;text-align:right;">-</td>
            <td style="padding:6px 6px;border:1px solid #e2e8f0;text-align:right;">-</td>
            <td style="padding:6px 6px;border:1px solid #e2e8f0;text-align:right;">${fmtSymbolRs(stmt.openingBalance)}</td>
          </tr>`
        : '';

      const totalHtml = isLast
        ? `<tr style="background:#e2e8f0;font-weight:800;color:#0f172a;">
            <td colspan="5" style="padding:7px 8px;border:1px solid #cbd5e1;">TOTAL</td>
            <td style="padding:7px 6px;border:1px solid #cbd5e1;text-align:right;white-space:nowrap;">${fmtSymbolRs(stmt.totalPaid)}</td>
            <td style="padding:7px 6px;border:1px solid #cbd5e1;text-align:right;white-space:nowrap;">${fmtSymbolRs(stmt.totalReceived)}</td>
            <td style="padding:7px 6px;border:1px solid #cbd5e1;text-align:right;white-space:nowrap;">${fmtSymbolRs(stmt.closingBalance)}</td>
          </tr>`
        : '';

      const headerHtml = isFirst ? `
        <div style="background:#0f172a;color:#fff;padding:24px 30px;border-bottom:4px solid #10b981;display:flex;justify-content:space-between;align-items:flex-end;">
          <div>
            <div style="font-size:21px;font-weight:800;margin-bottom:6px;">DayToDay Account Statement</div>
            <div style="font-size:13px;color:#cbd5e1;">Party: <strong style="color:#fff;">${escapeHtml(stmt.partyLabel)}</strong></div>
            <div style="font-size:12px;color:#cbd5e1;margin-top:2px;">Period: ${escapeHtml(stmt.periodLabel)}</div>
          </div>
          <div style="text-align:right;font-size:11px;color:#cbd5e1;">
            <div>Generated: ${escapeHtml(stmt.generatedAt)}</div>
            <div style="margin-top:2px;">Entries: ${stmt.rows.length}</div>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;padding:18px 30px 10px;">
          <div style="background:#ecfdf5;border:1px solid #a7f3d0;border-radius:8px;padding:10px 12px;">
            <div style="font-size:9.5px;font-weight:700;color:#64748b;">TOTAL RECEIVED (CR)</div>
            <div style="font-size:15px;font-weight:800;color:#059669;margin-top:4px;">${fmtSymbolRs(stmt.totalReceived)}</div>
          </div>
          <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:8px;padding:10px 12px;">
            <div style="font-size:9.5px;font-weight:700;color:#64748b;">TOTAL PAID (DR)</div>
            <div style="font-size:15px;font-weight:800;color:#dc2626;margin-top:4px;">${fmtSymbolRs(stmt.totalPaid)}</div>
          </div>
          <div style="background:#f1f5f9;border:1px solid #cbd5e1;border-radius:8px;padding:10px 12px;">
            <div style="font-size:9.5px;font-weight:700;color:#64748b;">CLOSING BALANCE</div>
            <div style="font-size:15px;font-weight:800;color:#0f172a;margin-top:4px;">${fmtSymbolRs(stmt.closingBalance)}</div>
          </div>
        </div>
        <div style="padding:0 30px 12px;font-size:12px;font-weight:700;color:#1e293b;">${escapeHtml(String(stmt.statusNote || '').replace(/\*\*/g, ''))}</div>
      ` : `
        <div style="background:#0f172a;color:#fff;padding:12px 30px;font-size:12.5px;font-weight:700;border-bottom:3px solid #10b981;">
          DayToDay Statement · ${escapeHtml(stmt.partyLabel)} (${escapeHtml(stmt.periodLabel)})
        </div>`;

      host.innerHTML = `
        <div style="width:794px;min-height:1122px;background:#ffffff;color:#0f172a;font-family:'Inter','Noto Sans Devanagari',sans-serif;display:flex;flex-direction:column;justify-content:space-between;">
          <div>
            ${headerHtml}
            <div style="padding:${isFirst ? '0' : '16px'} 30px 20px;">
              <table style="width:100%;border-collapse:collapse;font-size:10.5px;color:#1e293b;">
                <thead>
                  <tr style="background:#0f172a;color:#ffffff;">
                    <th style="padding:7px 5px;border:1px solid #0f172a;width:28px;">#</th>
                    <th style="padding:7px 6px;border:1px solid #0f172a;text-align:left;width:74px;">Date</th>
                    <th style="padding:7px 6px;border:1px solid #0f172a;text-align:left;width:62px;">Type</th>
                    <th style="padding:7px 6px;border:1px solid #0f172a;text-align:left;width:82px;">${stmt.isAll ? 'Party' : 'Method'}</th>
                    <th style="padding:7px 6px;border:1px solid #0f172a;text-align:left;">${stmt.isAll ? 'Method / Notes' : 'Notes / Details'}</th>
                    <th style="padding:7px 6px;border:1px solid #0f172a;text-align:right;width:76px;">Paid (Dr)</th>
                    <th style="padding:7px 6px;border:1px solid #0f172a;text-align:right;width:76px;">Recv (Cr)</th>
                    <th style="padding:7px 6px;border:1px solid #0f172a;text-align:right;width:84px;">Balance</th>
                  </tr>
                </thead>
                <tbody>${openingHtml}${rowsHtml}${totalHtml}</tbody>
              </table>
            </div>
          </div>
          <div style="padding:12px 30px 20px;border-top:1px solid #e2e8f0;font-size:10px;color:#64748b;display:flex;justify-content:space-between;">
            <span>DayToDay Chat · ${escapeHtml(stmt.partyLabel)}</span>
            <span>Page ${pIdx + 1} of ${chunks.length}</span>
          </div>
        </div>`;

      if (document.fonts && document.fonts.ready) {
        try { await document.fonts.ready; } catch (e) {}
      }
      const canvas = await window.html2canvas(host.firstElementChild, {
        scale: 2,
        backgroundColor: '#ffffff',
        useCORS: true,
        logging: false
      });
      const imgData = canvas.toDataURL('image/jpeg', 0.94);
      if (pIdx > 0) doc.addPage();
      doc.addImage(imgData, 'JPEG', 0, 0, pageW, pageH);
    }
    doc.save(fileName);
    showToast(`PDF downloaded: ${stmt.partyLabel} ✓`, 'success');
    return true;
  } finally {
    host.remove();
  }
}

async function generateStatementExcel(stmt) {
  try {
    const hasXlsx = await ensureExternalScript(
      () => Boolean(window.XLSX && window.XLSX.utils),
      'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js'
    );
    if (!hasXlsx) {
      showToast('Excel library load nahi hui — internet check karein.', 'error');
      return false;
    }

    const XLSX = window.XLSX;
    const wb = XLSX.utils.book_new();
    const aoa = [
      ['DayToDay Account Statement'],
      ['Party', stmt.partyLabel, '', 'Generated At', stmt.generatedAt],
      ['Period', stmt.periodLabel, '', 'Total Entries', stmt.rows.length],
      ['Status', String(stmt.statusNote || '').replace(/\*\*/g, '')],
      [],
      ['Summary', 'Total Received (Cr)', 'Total Paid (Dr)', 'Opening Balance', 'Closing Balance'],
      ['Amount (₹)', stmt.totalReceived, stmt.totalPaid, stmt.openingBalance, stmt.closingBalance],
      [],
      ['S.No', 'Date', 'Time', 'Type', 'Party', 'Payment Method', 'Notes / Details', 'Paid (Dr)', 'Received (Cr)', 'Running Balance']
    ];

    const headerRowIdx = aoa.length; // 1-indexed Excel row number = 9
    if (stmt.from && Math.abs(stmt.openingBalance) > 0.001) {
      aoa.push(['', formatDateDDMMYYYY(stmt.from), '', 'Opening', stmt.partyLabel, '-', 'Opening Balance (before period)', 0, 0, stmt.openingBalance]);
    }

    const firstDataRow = aoa.length + 1;
    stmt.rows.forEach(r => {
      aoa.push([
        r.sno,
        r.dateDisplay,
        r.time || '',
        r.type,
        r.party,
        r.method,
        r.notes || '',
        r.paid || 0,
        r.received || 0,
        r.balance
      ]);
    });
    const lastDataRow = aoa.length;

    const totalRowIndex = aoa.length;
    aoa.push(['', '', '', '', '', '', 'TOTAL', 0, 0, stmt.closingBalance]);

    const ws = XLSX.utils.aoa_to_sheet(aoa);
    // Real Excel SUM formulas for Paid & Received columns (H & I)
    if (lastDataRow >= firstDataRow) {
      ws[`H${totalRowIndex + 1}`] = { t: 'n', f: `SUM(H${firstDataRow}:H${lastDataRow})`, v: stmt.totalPaid, z: '#,##0.00' };
      ws[`I${totalRowIndex + 1}`] = { t: 'n', f: `SUM(I${firstDataRow}:I${lastDataRow})`, v: stmt.totalReceived, z: '#,##0.00' };
    }

    // Apply clean number formatting to summary + transaction amount columns
    ['B7', 'C7', 'D7', 'E7'].forEach(addr => {
      if (ws[addr] && typeof ws[addr].v === 'number') ws[addr].z = '#,##0.00';
    });
    for (let r = headerRowIdx + 1; r <= totalRowIndex + 1; r++) {
      ['H', 'I', 'J'].forEach(col => {
        const addr = `${col}${r}`;
        if (ws[addr] && typeof ws[addr].v === 'number') ws[addr].z = '#,##0.00';
      });
    }

    ws['!merges'] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: 9 } },
      { s: { r: 3, c: 1 }, e: { r: 3, c: 9 } }
    ];
    ws['!cols'] = [
      { wch: 7 },  // S.No
      { wch: 13 }, // Date
      { wch: 11 }, // Time
      { wch: 11 }, // Type
      { wch: 20 }, // Party
      { wch: 16 }, // Method
      { wch: 34 }, // Notes
      { wch: 14 }, // Paid
      { wch: 14 }, // Received
      { wch: 16 }  // Balance
    ];

    XLSX.utils.book_append_sheet(wb, ws, 'Statement');

    if (stmt.isAll && stmt.partySummary.length) {
      const sumAoa = [
        ['Party-wise Summary', '', '', '', ''],
        ['Period', stmt.periodLabel],
        [],
        ['Party', 'Entries', 'Total Paid (Dr)', 'Total Received (Cr)', 'Net Balance (Cr - Dr)']
      ];
      stmt.partySummary.forEach(p => {
        sumAoa.push([p.party, p.count, p.paid, p.received, p.net]);
      });
      const wsSum = XLSX.utils.aoa_to_sheet(sumAoa);
      for (let r = 5; r <= sumAoa.length; r++) {
        ['C', 'D', 'E'].forEach(col => {
          const addr = `${col}${r}`;
          if (wsSum[addr] && typeof wsSum[addr].v === 'number') wsSum[addr].z = '#,##0.00';
        });
      }
      wsSum['!cols'] = [{ wch: 24 }, { wch: 10 }, { wch: 16 }, { wch: 18 }, { wch: 20 }];
      XLSX.utils.book_append_sheet(wb, wsSum, 'Party Summary');
    }

    const fileName = `DayToDay_${safeFileSlug(stmt.partyLabel)}_Statement_${getTodayDateStr()}.xlsx`;
    XLSX.writeFile(wb, fileName);
    showToast(`Excel downloaded: ${stmt.partyLabel} ✓`, 'success');
    return true;
  } catch (err) {
    console.error('Excel generation error:', err);
    showToast('Excel generate karne me problem aayi.', 'error');
    return false;
  }
}

async function downloadStatementFromSpec(encodedSpec, format) {
  try {
    const spec = JSON.parse(decodeURIComponent(encodedSpec));
    const stmt = buildStatementDataset(spec.partyKey, {
      from: spec.from || null,
      to: spec.to || null,
      label: spec.label || 'All Time'
    });
    if (!stmt.rows.length) {
      showToast('Is period ke liye ab koi entries nahi mili.', 'error');
      return;
    }
    if (format === 'excel') await generateStatementExcel(stmt);
    else await generateStatementPdf(stmt);
  } catch (e) {
    showToast('Statement download failed.', 'error');
  }
}
