/**
 * Indeed Auto-Applier - Background Service Worker (Manifest V3)
 * Manages auto-apply sessions, tab navigation, notification alerts, and data persistence.
 */

const notificationTabMap = new Map();

// Serialize read-modify-write storage mutations to prevent race conditions across frames/tabs
let storageQueue = Promise.resolve();
function enqueueStorageOp(fn) {
  const run = storageQueue.then(() => fn());
  storageQueue = run.catch(() => {});
  return run;
}

// Identify Indeed application wizard, confirmation, or auth URLs (never adopt as crawler tab)
function isApplyWizardOrAuthUrl(url) {
  if (!url) return false;
  const lower = String(url).toLowerCase();
  return (
    lower.includes('smartapply.indeed.com') ||
    lower.includes('indeedapply.com') ||
    lower.includes('ia.indeed.com') ||
    lower.includes('secure.indeed.com') ||
    lower.includes('/beta/indeedapply') ||
    lower.includes('/post-apply') ||
    /https?:\/\/[^/]*indeed\.com\/apply(?:\/|\?|$)/i.test(lower)
  );
}

function isIndeedApplyOnlyUrl(url) {
  if (!url) return false;
  const lower = String(url).toLowerCase();
  return (
    lower.includes('smartapply.indeed.com') ||
    lower.includes('indeedapply.com') ||
    lower.includes('ia.indeed.com') ||
    lower.includes('/beta/indeedapply') ||
    lower.includes('/post-apply') ||
    /https?:\/\/[^/]*indeed\.com\/apply(?:\/|\?|$)/i.test(lower)
  );
}

function isExternalRedirectUrl(url) {
  if (!url) return false;
  const lower = String(url).toLowerCase();
  if (lower === 'about:blank' || lower.startsWith('data:text/html')) return true;
  return /^https?:\/\/[^/]*(?:indeed\.com|indeed\.co\.[a-z]{2})\/(?:rc\/clk|m\/clk|clk|pagead\/a?clk|applystart|leaving|redirect)(?:\/|\?|$)/i.test(lower);
}

function isNonScriptableUrl(url) {
  if (!url) return false;
  const lower = String(url).toLowerCase();
  if (/^(?:chrome|chrome-error|edge|edge-error|brave|chrome-extension|moz-extension|file|view-source|devtools|net-error):/i.test(lower)) return true;
  if (/\.(?:pdf|doc|docx|zip|rar|xlsx|xls|png|jpg|jpeg|gif)(?:[?#]|$)/i.test(lower)) return true;
  return false;
}

function createEmptySkipReasons() {
  return {
    blacklist: 0,
    location: 0,
    salary: 0,
    experience: 0,
    senior: 0,
    company: 0,
    easy_apply: 0,
    external_unverified: 0,
    unrecognized: 0
  };
}

const activeExternalVerifications = new Set();

function isRealJobKey(jk) {
  return Boolean(jk && !String(jk).startsWith('job_'));
}

function isPlaceholderValue(val, placeholders) {
  if (!val) return true;
  return placeholders.includes(String(val).trim().toLowerCase());
}

// Helper to push a live log message to storage and broadcast to popup
async function appendSessionLog(message, type = 'info') {
  const timestamp = new Date().toLocaleTimeString();
  const logItem = { timestamp, message, type };

  try {
    const data = await chrome.storage.local.get(['sessionLogs', 'autoApplySession']);
    const logs = data.sessionLogs || [];
    logs.push(logItem);
    if (logs.length > 150) logs.shift();

    await chrome.storage.local.set({ sessionLogs: logs });
    chrome.runtime.sendMessage({ action: 'NEW_LOG', log: logItem }).catch(() => {});
  } catch (err) {
    console.error('[Background] Failed to append log:', err);
  }
}

// Helper to get local date key formatted as YYYY-MM-DD
function getLocalDateKey(d = new Date()) {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// Update session statistics and persistent daily analytics (internal, must run inside enqueueStorageOp)
async function updateSessionStatsInternal(delta) {
  try {
    const data = await chrome.storage.local.get(['autoApplySession', 'analyticsHistory']);
    const session = data.autoApplySession || { isRunning: false, stats: { scanned: 0, applied: 0, saved: 0, skipped: 0 } };
    session.stats = session.stats || { scanned: 0, applied: 0, saved: 0, skipped: 0 };
    session.skipReasons = Object.assign(createEmptySkipReasons(), session.skipReasons || {});
    
    if (delta.scanned) session.stats.scanned = Math.max(0, (session.stats.scanned || 0) + delta.scanned);
    if (delta.applied) session.stats.applied = Math.max(0, (session.stats.applied || 0) + delta.applied);
    if (delta.saved) session.stats.saved = Math.max(0, (session.stats.saved || 0) + delta.saved);
    if (delta.skipped) {
      session.stats.skipped = Math.max(0, (session.stats.skipped || 0) + delta.skipped);
      if (delta.reason) {
        session.skipReasons[delta.reason] = Math.max(0, (session.skipReasons[delta.reason] || 0) + delta.skipped);
      }
    }

    const today = getLocalDateKey();
    const history = data.analyticsHistory || {};
    if (!history[today]) {
      history[today] = {
        date: today,
        scanned: 0,
        applied: 0,
        saved: 0,
        skipped: 0,
        sessions: session.isRunning ? 1 : 0,
        skipReasons: createEmptySkipReasons(),
        lastUpdated: Date.now()
      };
    }
    history[today].skipReasons = Object.assign(createEmptySkipReasons(), history[today].skipReasons || {});

    if (delta.scanned) history[today].scanned = Math.max(0, (history[today].scanned || 0) + delta.scanned);
    if (delta.applied) history[today].applied = Math.max(0, (history[today].applied || 0) + delta.applied);
    if (delta.saved) history[today].saved = Math.max(0, (history[today].saved || 0) + delta.saved);
    if (delta.skipped) {
      history[today].skipped = Math.max(0, (history[today].skipped || 0) + delta.skipped);
      if (delta.reason) {
        history[today].skipReasons[delta.reason] = Math.max(0, (history[today].skipReasons[delta.reason] || 0) + delta.skipped);
      }
    }
    history[today].lastUpdated = Date.now();

    await chrome.storage.local.set({ 
      autoApplySession: session,
      analyticsHistory: history
    });

    chrome.runtime.sendMessage({ action: 'STATS_UPDATED', stats: session.stats, skipReasons: session.skipReasons }).catch(() => {});
    chrome.runtime.sendMessage({ action: 'ANALYTICS_UPDATED', history }).catch(() => {});
  } catch (err) {
    console.error('[Background] Failed to update stats:', err);
  }
}

function updateSessionStats(delta) {
  return enqueueStorageOp(() => updateSessionStatsInternal(delta));
}

// Runtime message listener
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'START_AUTO_APPLY') {
    handleStartAutoApply(request.settings)
      .then(res => sendResponse(res))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.action === 'STOP_AUTO_APPLY') {
    handleStopAutoApply()
      .then(res => sendResponse(res))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.action === 'UPDATE_SESSION_SETTINGS' && request.settings) {
    enqueueStorageOp(async () => {
      const data = await chrome.storage.local.get(['autoApplySession']);
      const session = data.autoApplySession;
      if (!session || !session.isRunning) return { success: true, appliedLive: false };
      session.settings = Object.assign({}, session.settings || {}, request.settings);
      await chrome.storage.local.set({ autoApplySession: session });
      await appendSessionLog('⚙️ Live rules updated — changes will apply to the next job card.', 'info');
      return { success: true, appliedLive: true };
    })
      .then(res => sendResponse(res))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.action === 'VERIFY_EXTERNAL_JOB_START' && request.job) {
    handleStartExternalJobCheck(request.job, request.targetUrl || '', sender)
      .then(res => sendResponse(res))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.action === 'GET_EXTERNAL_CHECK_STATUS') {
    handleGetExternalCheckStatus(request.checkId)
      .then(res => sendResponse(res))
      .catch(err => sendResponse({ status: 'failed', reason: 'error', detail: err.message }));
    return true;
  }

  if (request.action === 'CANCEL_EXTERNAL_CHECK') {
    handleCancelExternalCheck(request.checkId)
      .then(res => sendResponse(res))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (request.action === 'APPEND_LOG') {
    appendSessionLog(request.message, request.logType || 'info');
    sendResponse({ success: true });
    return true;
  }

  if (request.action === 'UPDATE_STATS') {
    updateSessionStats(request.delta || {})
      .then(() => sendResponse({ success: true }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.action === 'MARK_PROCESSED_JK' && request.jk) {
    enqueueStorageOp(async () => {
      const data = await chrome.storage.local.get(['autoApplySession']);
      const session = data.autoApplySession;
      if (!session) return { success: false };
      session.processedJks = session.processedJks || [];
      if (!session.processedJks.includes(request.jk)) {
        session.processedJks.push(request.jk);
        await chrome.storage.local.set({ autoApplySession: session });
      }
      return { success: true };
    })
      .then(res => sendResponse(res))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.action === 'SAVE_JOB' && request.job) {
    handleSaveJob(request.job, Boolean(request.countScanned), request.applyId || null)
      .then(res => sendResponse(res))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.action === 'DELETE_SAVED_JOB' && request.job) {
    enqueueStorageOp(async () => {
      const data = await chrome.storage.local.get(['savedJobs']);
      const saved = data.savedJobs || [];
      const target = request.job;
      const idx = saved.findIndex(j => {
        if (target.savedAt && j.savedAt === target.savedAt && j.title === target.title) return true;
        if (isRealJobKey(target.jk) && isRealJobKey(j.jk)) return j.jk === target.jk;
        if (target.url && j.url && j.url === target.url) return true;
        return j.title === target.title && j.company === target.company && j.savedAt === target.savedAt;
      });
      if (idx !== -1) {
        saved.splice(idx, 1);
        await chrome.storage.local.set({ savedJobs: saved });
      }
      return { success: true, savedJobs: saved };
    })
      .then(res => sendResponse(res))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.action === 'DELETE_APPLIED_JOB' && request.job) {
    enqueueStorageOp(async () => {
      const data = await chrome.storage.local.get(['appliedJobs']);
      const applied = data.appliedJobs || [];
      const target = request.job;
      const idx = applied.findIndex(j => {
        if (target.appliedAt && j.appliedAt === target.appliedAt && j.title === target.title) return true;
        if (isRealJobKey(target.jk) && isRealJobKey(j.jk)) return j.jk === target.jk;
        if (target.url && j.url && j.url === target.url) return true;
        return j.title === target.title && j.company === target.company && j.appliedAt === target.appliedAt;
      });
      if (idx !== -1) {
        applied.splice(idx, 1);
        await chrome.storage.local.set({ appliedJobs: applied });
      }
      return { success: true, appliedJobs: applied };
    })
      .then(res => sendResponse(res))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.action === 'DELETE_QA_RULE' && request.rule) {
    enqueueStorageOp(async () => {
      const data = await chrome.storage.local.get(['userProfile']);
      const prof = data.userProfile || {};
      const screening = Array.isArray(prof.screening) ? [...prof.screening] : [];
      const idx = screening.findIndex(item => item.keywords === request.rule.keywords && item.answer === request.rule.answer);
      if (idx !== -1) {
        screening.splice(idx, 1);
        prof.screening = screening;
        await chrome.storage.local.set({ userProfile: prof });
      }
      return { success: true, screening };
    })
      .then(res => sendResponse(res))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.action === 'SAVE_PROFILE' && request.profile) {
    enqueueStorageOp(async () => {
      const data = await chrome.storage.local.get(['userProfile']);
      const existing = data.userProfile || {};
      const incoming = request.profile;
      const merged = Object.assign({}, existing, incoming, {
        // Always preserve fresh screening Q&A rules written concurrently by auto-learning
        screening: Array.isArray(existing.screening) ? existing.screening : (Array.isArray(incoming.screening) ? incoming.screening : [])
      });
      await chrome.storage.local.set({ userProfile: merged });
      return { success: true, userProfile: merged };
    })
      .then(res => sendResponse(res))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.action === 'UPSERT_QA_RULE' && request.rule) {
    enqueueStorageOp(async () => {
      const data = await chrome.storage.local.get(['userProfile']);
      const prof = data.userProfile || {};
      const screening = Array.isArray(prof.screening) ? [...prof.screening] : [];
      const normKey = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
      const keywords = String(request.rule.keywords || '').replace(/\s+/g, ' ').trim();
      const answer = String(request.rule.answer || '').replace(/\s+/g, ' ').trim();
      if (!keywords || !answer) {
        return { success: false, error: 'empty_rule', screening };
      }

      let changed = false;
      let skipped = false;
      let duplicate = false;

      if (request.original) {
        const idx = screening.findIndex(item => item.keywords === request.original.keywords && item.answer === request.original.answer);
        if (idx !== -1) {
          screening[idx] = { keywords, answer };
        } else {
          screening.push({ keywords, answer });
        }
        changed = true;
      } else {
        const targetKwNorm = normKey(keywords);
        const targetAnsNorm = normKey(answer);
        const exactIdx = screening.findIndex(item => normKey(item.keywords) === targetKwNorm && normKey(item.answer) === targetAnsNorm);
        const kwIdx = screening.findIndex(item => normKey(item.keywords) === targetKwNorm);

        if (exactIdx !== -1) {
          duplicate = true;
        } else if (kwIdx !== -1) {
          if (request.skipIfExists) {
            skipped = true;
          } else {
            screening[kwIdx] = { keywords, answer };
            changed = true;
          }
        } else {
          screening.push({ keywords, answer });
          changed = true;
        }
      }

      if (changed) {
        prof.screening = screening;
        await chrome.storage.local.set({ userProfile: prof });
      }
      return { success: true, screening, changed, skipped, duplicate };
    })
      .then(res => sendResponse(res))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.action === 'UPSERT_QA_RULES_BATCH' && Array.isArray(request.rules)) {
    enqueueStorageOp(async () => {
      const data = await chrome.storage.local.get(['userProfile']);
      const prof = data.userProfile || {};
      const screening = Array.isArray(prof.screening) ? [...prof.screening] : [];
      const normKey = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
      const skipIfExists = request.skipIfExists !== false;
      const added = [];
      const updated = [];
      let changed = false;

      for (const rule of request.rules) {
        const keywords = String(rule?.keywords || '').replace(/\s+/g, ' ').trim();
        const answer = String(rule?.answer || '').replace(/\s+/g, ' ').trim();
        if (!keywords || !answer) continue;

        const targetKwNorm = normKey(keywords);
        const targetAnsNorm = normKey(answer);
        const exactIdx = screening.findIndex(item => normKey(item.keywords) === targetKwNorm && normKey(item.answer) === targetAnsNorm);
        if (exactIdx !== -1) continue;

        const kwIdx = screening.findIndex(item => normKey(item.keywords) === targetKwNorm);
        if (kwIdx !== -1) {
          if (skipIfExists && screening[kwIdx].source !== 'auto') continue;
          const entry = { keywords, answer };
          if (skipIfExists) entry.source = 'auto';
          screening[kwIdx] = entry;
          updated.push(entry);
          changed = true;
        } else {
          const entry = { keywords, answer };
          if (skipIfExists) entry.source = 'auto';
          screening.push(entry);
          added.push(entry);
          changed = true;
        }
      }

      if (changed) {
        prof.screening = screening;
        await chrome.storage.local.set({ userProfile: prof });
      }
      return { success: true, screening, added, updated, changed };
    })
      .then(res => sendResponse(res))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.action === 'JOB_APPLIED' && request.job) {
    handleJobApplied(request.job, sender)
      .then(res => sendResponse(res))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.action === 'PREPARE_APPLICATION' && request.job) {
    handlePrepareApplication(request.job, request.applyHref, sender)
      .then(res => sendResponse(res))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.action === 'OPEN_APPLY_TAB' && request.url) {
    handleOpenApplyTab(request.applyId, request.url, sender)
      .then(res => sendResponse(res))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.action === 'GET_APPLICATION_STATUS') {
    handleGetApplicationStatus(request.applyId)
      .then(res => sendResponse(res))
      .catch(err => sendResponse({ status: 'unknown', error: err.message }));
    return true;
  }

  if (request.action === 'GET_PENDING_APPLICATION') {
    handleGetPendingApplication(sender)
      .then(res => sendResponse(res))
      .catch(err => sendResponse({ pendingApply: null, error: err.message }));
    return true;
  }

  if (request.action === 'APPLICATION_PROGRESS') {
    enqueueStorageOp(async () => {
      const data = await chrome.storage.local.get(['pendingApply']);
      const pending = data.pendingApply;
      if (!pending) return { ok: false };
      const tabId = sender?.tab?.id;
      const matchesTab = !tabId || pending.applyTabId === tabId || pending.sourceTabId === tabId ||
        (!pending.applyTabId && sender?.tab?.url && isApplyWizardOrAuthUrl(sender.tab.url) && (Date.now() - pending.createdAt) < 180000);
      if (!matchesTab) return { ok: false };
      if (!pending.applyTabId && tabId && tabId !== pending.sourceTabId && sender?.tab?.url && isApplyWizardOrAuthUrl(sender.tab.url)) {
        pending.applyTabId = tabId;
      }
      if (pending.status === 'pending' || pending.status === 'auth_required') {
        pending.status = 'in_progress';
      }
      pending.lastActivityAt = Date.now();
      await chrome.storage.local.set({ pendingApply: pending });
      return { ok: true };
    })
      .then(res => sendResponse(res))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (request.action === 'APPLICATION_AUTH_REQUIRED') {
    enqueueStorageOp(async () => {
      const data = await chrome.storage.local.get(['pendingApply']);
      const pending = data.pendingApply;
      if (!pending || pending.status === 'applied') return { ok: false };
      const tabId = sender?.tab?.id;
      if (tabId && !pending.applyTabId && tabId !== pending.sourceTabId) {
        pending.applyTabId = tabId;
      }
      if (pending.status !== 'auth_required') {
        pending.status = 'auth_required';
        await appendSessionLog('🔐 Indeed sign-in required in application tab. Waiting for sign-in...', 'warning');
      }
      pending.lastActivityAt = Date.now();
      await chrome.storage.local.set({ pendingApply: pending });
      return { ok: true };
    })
      .then(res => sendResponse(res))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (request.action === 'APPLICATION_STUCK') {
    handleApplicationStuck(request.reason, sender)
      .then(res => sendResponse(res))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (request.action === 'CLOSE_PENDING_APPLY_TAB') {
    handleClosePendingApplyTab(request.applyId)
      .then(res => sendResponse(res))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (request.action === 'CLEAR_ANALYTICS_HISTORY') {
    chrome.storage.local.set({ analyticsHistory: {}, sessionHistory: [] }, () => {
      chrome.runtime.sendMessage({ action: 'ANALYTICS_UPDATED', history: {} }).catch(() => {});
      sendResponse({ success: true });
    });
    return true;
  }

  if (request.action === 'NOTIFY_CAPTCHA' && sender.tab) {
    const tabId = sender.tab.id;
    const windowId = sender.tab.windowId;
    const notifId = `captcha_${tabId}_${Date.now()}`;
    notificationTabMap.set(notifId, { tabId, windowId });

    // Relay chime to active tab
    chrome.tabs.sendMessage(tabId, { action: 'PLAY_ALERT_CHIME' }).catch(() => {});

    if (chrome.notifications) {
      try {
        chrome.notifications.create(notifId, {
          type: 'basic',
          iconUrl: chrome.runtime.getURL('icons/icon48.png'),
          title: '⚠️ CAPTCHA Verification Required!',
          message: 'Indeed application requires CAPTCHA verification. Click here to solve it.',
          priority: 2,
          requireInteraction: true
        }, () => {
          if (chrome.runtime.lastError) {
            console.warn('[Background] Notification error:', chrome.runtime.lastError.message);
          }
        });
      } catch (err) {
        console.warn('[Background] Notification exception:', err);
      }
    }
    appendSessionLog('⚠️ CAPTCHA detected! Waiting for manual verification...', 'warning');
    sendResponse({ status: 'notified' });
    return true;
  }

  if (request.action === 'CHECK_CRAWLER_TAB') {
    enqueueStorageOp(async () => {
      const data = await chrome.storage.local.get(['autoApplySession', 'pendingExternalCheck']);
      const session = data?.autoApplySession;
      if (!session || !session.isRunning) {
        return { isAllowed: false, reason: 'session_not_running' };
      }

      const senderUrl = sender?.tab?.url || '';
      if (isApplyWizardOrAuthUrl(senderUrl)) {
        return { isAllowed: false, reason: 'application_page' };
      }

      const senderTabId = sender?.tab?.id;
      const extCheck = data?.pendingExternalCheck;
      if (
        (senderTabId && extCheck?.tabId && senderTabId === extCheck.tabId) ||
        isExternalRedirectUrl(senderUrl)
      ) {
        return { isAllowed: false, reason: 'external_check_tab' };
      }
      if (!senderTabId) {
        return { isAllowed: true };
      }

      if (!session.tabId || session.tabId === senderTabId) {
        if (!session.tabId) {
          session.tabId = senderTabId;
          await chrome.storage.local.set({ autoApplySession: session });
        }
        return { isAllowed: true, tabId: senderTabId };
      }

      if (sender.tab?.active && extCheck?.status !== 'pending') {
        console.log(`[Background] Adopting active Indeed tab #${senderTabId} as crawler tab (was #${session.tabId})`);
        session.tabId = senderTabId;
        await chrome.storage.local.set({ autoApplySession: session });
        return { isAllowed: true, tabId: senderTabId, adopted: true };
      }

      try {
        const prevTab = await chrome.tabs.get(session.tabId);
        if (!prevTab || !prevTab.url || !prevTab.url.includes('indeed.com') || isApplyWizardOrAuthUrl(prevTab.url)) {
          session.tabId = senderTabId;
          await chrome.storage.local.set({ autoApplySession: session });
          return { isAllowed: true, tabId: senderTabId, adopted: true };
        }
      } catch (_) {
        session.tabId = senderTabId;
        await chrome.storage.local.set({ autoApplySession: session });
        return { isAllowed: true, tabId: senderTabId, adopted: true };
      }

      return { isAllowed: false, tabId: senderTabId, sessionTabId: session.tabId };
    })
      .then(res => sendResponse(res))
      .catch(err => sendResponse({ isAllowed: false, error: err.message }));
    return true;
  }

  if (request.action === 'FORWARD_TO_ACTIVE_TAB' && request.message) {
    chrome.storage.local.get(['autoApplySession'], (data) => {
      const targetTabId = sender?.tab?.id || data?.autoApplySession?.tabId;
      if (!targetTabId) {
        sendResponse({ handled: false, reason: 'no_target_tab' });
        return;
      }
      chrome.tabs.sendMessage(targetTabId, request.message, (resp) => {
        if (chrome.runtime.lastError) {
          sendResponse({ handled: false, error: chrome.runtime.lastError.message });
        } else {
          sendResponse(resp || { handled: false });
        }
      });
    });
    return true;
  }

  if (request.action === 'QUERY_RESULTS_FINISHED') {
    if (sender && sender.frameId && sender.frameId !== 0) {
      sendResponse({ status: 'ignored' });
      return true;
    }
    handleQueryResultsFinished(request.summary, request.fromQueryIndex)
      .then(res => sendResponse(res))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.action === 'SESSION_COMPLETED') {
    if (sender && sender.frameId && sender.frameId !== 0) {
      console.warn('[Background] Ignored SESSION_COMPLETED from non-top frame:', sender.frameId);
      sendResponse({ status: 'ignored' });
      return true;
    }
    enqueueStorageOp(async () => {
      const data = await chrome.storage.local.get(['autoApplySession']);
      if (sender?.tab?.id && data?.autoApplySession?.tabId && sender.tab.id !== data.autoApplySession.tabId) {
        console.warn('[Background] Ignored SESSION_COMPLETED from non-session tab:', sender.tab.id);
        return { status: 'ignored' };
      }
      const extInfo = await handleSessionCompletedInternal(request.summary);
      return { status: 'ok', extInfo };
    })
      .then(async (res) => {
        if (res?.extInfo?.extTabToClose) {
          await closeExternalCheckTab(res.extInfo.extTabToClose, res.extInfo.extSourceTabId);
        }
        sendResponse({ status: res?.status || 'ok' });
      })
      .catch(err => sendResponse({ status: 'error', error: err.message }));
    return true;
  }
});

// Start auto apply handler
async function handleStartAutoApply(customSettings) {
  const data = await chrome.storage.local.get(['userProfile', 'autoApplierSettings', 'analyticsHistory']);
  const profile = data.userProfile || {};
  const settings = Object.assign({}, profile.autoApplierSettings || {}, data.autoApplierSettings || {}, customSettings || {});

  const rawQuery = (settings.targetJobQuery || profile.work?.targetRole?.jobTitle || 'Data Analyst').trim();
  const query = encodeURIComponent(rawQuery);
  const loc = encodeURIComponent(settings.targetLocation || profile.work?.targetRole?.targetLocation || 'India');

  // Date posted filter from settings (default: '24h' -> fromage=1), sorted by date (newest first)
  const dateFilterMap = { '24h': '1', '3d': '3', '7d': '7', '14d': '14', '30d': '30' };
  const fromageVal = settings.dateFilter === 'all' ? '' : (dateFilterMap[settings.dateFilter] || '1');
  let searchUrl = `https://in.indeed.com/jobs?q=${query}&l=${loc}${fromageVal ? `&fromage=${fromageVal}` : ''}&sort=date`;

  // 1. Find target tab: prioritize active Indeed search/job tab, never hijack apply wizard/auth/redirect tabs
  const isSafeCrawlerCandidate = (tab) => {
    const u = tab?.url || '';
    return Boolean(u && /^https?:\/\/(?:[^/]+\.)?indeed\.(?:com|co\.[a-z]{2})\//i.test(u) && !isApplyWizardOrAuthUrl(u) && !isExternalRedirectUrl(u));
  };
  const activeTabs = await chrome.tabs.query({ active: true, currentWindow: true });
  let targetTab = null;
  if (activeTabs.length > 0 && isSafeCrawlerCandidate(activeTabs[0])) {
    targetTab = activeTabs[0];
  } else {
    const existingTabs = await chrome.tabs.query({ url: ['https://*.indeed.com/*', 'https://indeed.com/*'] });
    targetTab = existingTabs.find(isSafeCrawlerCandidate) || null;
  }

  let createdNewTab = false;
  if (!targetTab) {
    targetTab = await chrome.tabs.create({ url: searchUrl, active: true });
    createdNewTab = true;
  }

  const sessionId = 'sess_' + Date.now();
  const session = {
    sessionId: sessionId,
    isRunning: true,
    tabId: targetTab.id,
    startTime: Date.now(),
    settings: settings,
    targetQuery: rawQuery,
    stats: { scanned: 0, applied: 0, saved: 0, skipped: 0 },
    skipReasons: createEmptySkipReasons(),
    processedJks: []
  };

  const today = getLocalDateKey();
  let orphanedExtTabId = null;
  let orphanedExtSourceTabId = null;
  await enqueueStorageOp(async () => {
    const prev = await chrome.storage.local.get(['pendingExternalCheck', 'analyticsHistory']);
    const history = prev.analyticsHistory || {};
    if (!history[today]) {
      history[today] = {
        date: today,
        scanned: 0,
        applied: 0,
        saved: 0,
        skipped: 0,
        sessions: 0,
        skipReasons: createEmptySkipReasons(),
        lastUpdated: Date.now()
      };
    }
    history[today].sessions = (history[today].sessions || 0) + 1;
    history[today].lastUpdated = Date.now();

    const prevTabId = prev.pendingExternalCheck?.tabId || null;
    const prevSourceTabId = prev.pendingExternalCheck?.sourceTabId || null;
    if (prevTabId && prevTabId !== targetTab.id && prevTabId !== prevSourceTabId) {
      orphanedExtTabId = prevTabId;
      orphanedExtSourceTabId = prevSourceTabId;
    }
    await chrome.storage.local.set({
      autoApplySession: session,
      sessionLogs: [],
      analyticsHistory: history,
      pendingApply: null,
      pendingExternalCheck: null
    });
  });

  if (orphanedExtTabId) {
    await closeExternalCheckTab(orphanedExtTabId, orphanedExtSourceTabId);
  }

  const dateFilterLabelMap = { '24h': 'Last 24 Hours', '3d': 'Last 3 Days', '7d': 'Last 7 Days', '14d': 'Last 14 Days', '30d': 'Last 30 Days', 'all': 'Any Time' };
  const dateFilterLabel = dateFilterLabelMap[settings.dateFilter] || 'Last 24 Hours';
  await appendSessionLog(`🚀 Auto-Apply session started for "${rawQuery}" in "${settings.targetLocation || 'India'}" (Filter: ${dateFilterLabel})`, 'info');

  if (createdNewTab) {
    await appendSessionLog(`Opened new Indeed tab #${targetTab.id}...`, 'info');
  } else {
    await chrome.tabs.update(targetTab.id, { url: searchUrl, active: true });
    await appendSessionLog(`Navigating active Indeed tab #${targetTab.id} to search URL...`, 'info');
  }

  return { success: true, tabId: targetTab.id };
}

// Stop auto apply handler
async function handleStopAutoApply() {
  let extTabToClose = null;
  let extSourceTabId = null;
  let sessionTabId = null;

  await enqueueStorageOp(async () => {
    const data = await chrome.storage.local.get(['autoApplySession', 'sessionHistory', 'pendingExternalCheck']);
    const session = data.autoApplySession || {};
    session.isRunning = false;
    sessionTabId = session.tabId || null;
    if (data.pendingExternalCheck) {
      extTabToClose = data.pendingExternalCheck.tabId || null;
      extSourceTabId = data.pendingExternalCheck.sourceTabId || null;
    }

    if (session.startTime) {
      const sessionHistory = data.sessionHistory || [];
      sessionHistory.unshift({
        id: session.sessionId || ('sess_' + session.startTime),
        date: getLocalDateKey(new Date(session.startTime)),
        startTime: session.startTime,
        endTime: Date.now(),
        query: session.targetQuery || session.settings?.targetJobQuery || 'Job Search',
        location: session.settings?.targetLocation || '',
        maxJobs: session.settings?.maxJobsPerSession || 25,
        stats: { ...(session.stats || { scanned: 0, applied: 0, saved: 0, skipped: 0 }) },
        skipReasons: { ...(session.skipReasons || {}) },
        status: 'stopped'
      });
      if (sessionHistory.length > 100) sessionHistory.pop();
      await chrome.storage.local.set({ autoApplySession: session, sessionHistory, pendingApply: null, pendingExternalCheck: null });
    } else {
      await chrome.storage.local.set({ autoApplySession: session, pendingApply: null, pendingExternalCheck: null });
    }
  });

  if (extTabToClose && extTabToClose !== extSourceTabId && extTabToClose !== sessionTabId) {
    await closeExternalCheckTab(extTabToClose, extSourceTabId);
  }

  await appendSessionLog('⏹ Auto-Apply session stopped by user.', 'warning');

  const tabs = await chrome.tabs.query({ url: ['https://*.indeed.com/*', 'https://*.indeedapply.com/*'] });
  for (const tab of tabs) {
    chrome.tabs.sendMessage(tab.id, { action: 'HALT_SESSION' }).catch(() => {});
  }

  return { success: true };
}

// Save job handler
function handleSaveJob(job, countScanned = false, applyId = null) {
  return enqueueStorageOp(async () => {
    const data = await chrome.storage.local.get(['savedJobs', 'pendingApply']);
    const saved = data.savedJobs || [];
    const pending = data.pendingApply;

    let shouldCountScanned = countScanned;
    if (pending && ((applyId && pending.id === applyId) || (isRealJobKey(job.jk) && pending.job?.jk === job.jk))) {
      // Never downgrade an already-applied job into Saved/Incomplete (prevents accounting drift on status timeout)
      if (pending.status === 'applied') {
        return { success: true, alreadyApplied: true };
      }
      if (pending.scannedRecorded) {
        shouldCountScanned = false;
      } else if (countScanned) {
        pending.scannedRecorded = true;
        await chrome.storage.local.set({ pendingApply: pending });
      }
    }

    const statsDelta = shouldCountScanned ? { scanned: 1, saved: 1 } : { saved: 1 };

    const existingIndex = saved.findIndex(j => {
      if (isRealJobKey(job.jk) && isRealJobKey(j.jk)) return j.jk === job.jk;
      if (job.url && j.url && j.url === job.url) return true;
      return Boolean(j.title && job.title && j.title === job.title && j.company && job.company && j.company === job.company);
    });
    if (existingIndex === -1) {
      job.savedAt = new Date().toISOString();
      saved.unshift(job);
      await chrome.storage.local.set({ savedJobs: saved });
      await updateSessionStatsInternal(statsDelta);
      await appendSessionLog(`📋 Saved Job: "${job.title}" at "${job.company}" (${job.reason || 'Company Site / Review'})`, 'success');
    } else {
      saved[existingIndex].savedAt = new Date().toISOString();
      if (job.reason) saved[existingIndex].reason = job.reason;
      if (job.externalVerified !== undefined) saved[existingIndex].externalVerified = job.externalVerified;
      if (job.indeedUrl) saved[existingIndex].indeedUrl = job.indeedUrl;
      if (job.externalVerified) {
        if (job.url) saved[existingIndex].url = job.url;
        if (job.company && (!saved[existingIndex].company || /^(?:unknown company|confidential)$/i.test(saved[existingIndex].company))) {
          saved[existingIndex].company = job.company;
        }
        if (job.location && (!saved[existingIndex].location || saved[existingIndex].location === 'Unknown Location')) {
          saved[existingIndex].location = job.location;
        }
        if (job.salary) saved[existingIndex].salary = job.salary;
      }
      await chrome.storage.local.set({ savedJobs: saved });
      await updateSessionStatsInternal(statsDelta);
      await appendSessionLog(`📋 Updated Saved Job: "${job.title}" (${job.reason || 'Review'})`, 'info');
    }
    return { success: true, savedCount: saved.length };
  });
}

// Prepare pending application context before clicking "Apply with Indeed"
function handlePrepareApplication(job, applyHref, sender) {
  return enqueueStorageOp(async () => {
    const pendingApply = {
      id: `app_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      job: { ...job },
      applyHref: applyHref || '',
      sourceTabId: sender?.tab?.id || null,
      applyTabId: null,
      isCrawlerManaged: true,
      scannedRecorded: false,
      status: 'pending',
      failureReason: null,
      createdAt: Date.now(),
      lastActivityAt: Date.now(),
      completedAt: null
    };
    await chrome.storage.local.set({ pendingApply });
    return { success: true, applyId: pendingApply.id };
  });
}

// Fallback opener if target="_blank" click is blocked by browser popup settings
function handleOpenApplyTab(applyId, url, sender) {
  return enqueueStorageOp(async () => {
    const data = await chrome.storage.local.get(['pendingApply']);
    const pending = data.pendingApply;
    if (!pending || (applyId && pending.id !== applyId)) {
      return { opened: false, reason: 'no_matching_pending' };
    }
    if (pending.applyTabId || pending.status !== 'pending') {
      return { opened: false, reason: 'already_open', applyTabId: pending.applyTabId, status: pending.status };
    }

    const openerId = pending.sourceTabId || sender?.tab?.id;
    const createOpts = { url, active: true };
    if (openerId) createOpts.openerTabId = openerId;
    const newTab = await chrome.tabs.create(createOpts);
    pending.applyTabId = newTab.id;
    pending.status = 'in_progress';
    pending.lastActivityAt = Date.now();
    await chrome.storage.local.set({ pendingApply: pending });
    return { opened: true, applyTabId: newTab.id };
  });
}

function handleGetApplicationStatus(applyId) {
  return enqueueStorageOp(async () => {
    const data = await chrome.storage.local.get(['pendingApply']);
    const pending = data.pendingApply;
    if (!pending || (applyId && pending.id !== applyId)) {
      return { status: 'missing' };
    }

    if (pending.applyTabId && (pending.status === 'pending' || pending.status === 'in_progress' || pending.status === 'auth_required')) {
      try {
        const tab = await chrome.tabs.get(pending.applyTabId);
        if (tab?.url && tab.url.toLowerCase().includes('secure.indeed.com') && pending.status !== 'auth_required') {
          pending.status = 'auth_required';
          pending.lastActivityAt = Date.now();
          await chrome.storage.local.set({ pendingApply: pending });
        }
      } catch (_) {
        pending.status = 'closed';
        pending.failureReason = 'tab_closed';
        pending.completedAt = Date.now();
        await chrome.storage.local.set({ pendingApply: pending });
      }
    }

    return {
      status: pending.status,
      applyTabId: pending.applyTabId,
      failureReason: pending.failureReason,
      lastActivityAt: pending.lastActivityAt
    };
  });
}

function handleGetPendingApplication(sender) {
  return enqueueStorageOp(async () => {
    const data = await chrome.storage.local.get(['pendingApply']);
    const pending = data.pendingApply;
    if (!pending) return { pendingApply: null };
    if (pending.status !== 'pending' && pending.status !== 'in_progress' && pending.status !== 'auth_required') {
      return { pendingApply: null };
    }
    const tabId = sender?.tab?.id;
    const isFresh = (Date.now() - pending.createdAt) < 300000;
    const matches = (tabId && (tabId === pending.applyTabId || tabId === pending.sourceTabId)) ||
      (isFresh && !pending.applyTabId);
    return { pendingApply: matches ? pending : null };
  });
}

function handleApplicationStuck(reason, sender) {
  return enqueueStorageOp(async () => {
    const data = await chrome.storage.local.get(['pendingApply', 'autoApplySession']);
    const pending = data.pendingApply;
    const session = data.autoApplySession;
    if (!pending || pending.status === 'applied') return { ok: false };

    const tabId = sender?.tab?.id;
    if (tabId && pending.applyTabId && tabId !== pending.applyTabId && tabId !== pending.sourceTabId) {
      return { ok: false };
    }

    pending.status = 'stuck';
    pending.failureReason = reason || 'unresolved_fields';
    pending.completedAt = Date.now();
    await chrome.storage.local.set({ pendingApply: pending });

    if (session?.isRunning && pending.isCrawlerManaged && pending.applyTabId && pending.applyTabId !== pending.sourceTabId) {
      const tabToClose = pending.applyTabId;
      const sourceTabId = pending.sourceTabId;
      setTimeout(async () => {
        try {
          if (sourceTabId) await chrome.tabs.update(sourceTabId, { active: true }).catch(() => {});
          await chrome.tabs.remove(tabToClose).catch(() => {});
        } catch (_) {}
      }, 600);
    }

    return { ok: true };
  });
}

function handleClosePendingApplyTab(applyId) {
  return enqueueStorageOp(async () => {
    const data = await chrome.storage.local.get(['pendingApply', 'autoApplySession']);
    const pending = data.pendingApply;
    if (!pending || (applyId && pending.id !== applyId)) return { ok: false };
    if (pending.status === 'applied') return { ok: false, alreadyApplied: true };

    const tabToClose = pending.applyTabId;
    const sourceTabId = pending.sourceTabId;
    pending.status = 'timed_out';
    pending.failureReason = 'unresolved_fields';
    pending.completedAt = Date.now();
    await chrome.storage.local.set({ pendingApply: pending });

    if (data.autoApplySession?.isRunning && tabToClose && tabToClose !== sourceTabId) {
      try {
        if (sourceTabId) await chrome.tabs.update(sourceTabId, { active: true }).catch(() => {});
        await chrome.tabs.remove(tabToClose).catch(() => {});
      } catch (_) {}
    }
    return { ok: true };
  });
}

// Applied job handler
function handleJobApplied(job, sender) {
  return enqueueStorageOp(async () => {
    const data = await chrome.storage.local.get(['appliedJobs', 'savedJobs', 'pendingApply', 'autoApplySession']);
    const applied = data.appliedJobs || [];
    const saved = data.savedJobs || [];
    const pending = data.pendingApply;
    const session = data.autoApplySession;

    const titlePlaceholders = ['unknown role', 'untitled role', 'indeed job', 'indeed job application'];
    const companyPlaceholders = ['unknown company', 'company on indeed'];

    const senderTabId = sender?.tab?.id;
    const hasConflictingRealJk = isRealJobKey(job.jk) && isRealJobKey(pending?.job?.jk) && job.jk !== pending.job.jk;
    const isPendingActive = Boolean(pending && (pending.status === 'pending' || pending.status === 'in_progress' || pending.status === 'auth_required'));
    const matchesPending = Boolean(
      pending && !hasConflictingRealJk && (
        (isRealJobKey(job.jk) && pending.job?.jk === job.jk) ||
        (isPendingActive && senderTabId && (senderTabId === pending.applyTabId || senderTabId === pending.sourceTabId)) ||
        (isPendingActive && (Date.now() - pending.createdAt) < 300000 && sender?.tab?.url && isApplyWizardOrAuthUrl(sender.tab.url))
      )
    );

    const mergedJob = { ...job };
    if (matchesPending && pending.job) {
      if (!isRealJobKey(mergedJob.jk) && pending.job.jk) {
        mergedJob.jk = pending.job.jk;
      }
      if (isPlaceholderValue(mergedJob.title, titlePlaceholders) && pending.job.title) {
        mergedJob.title = pending.job.title;
      }
      if (isPlaceholderValue(mergedJob.company, companyPlaceholders) && pending.job.company) {
        mergedJob.company = pending.job.company;
      }
      if (!mergedJob.location && pending.job.location) {
        mergedJob.location = pending.job.location;
      }
      if (!mergedJob.salary && pending.job.salary) {
        mergedJob.salary = pending.job.salary;
      }
      if (pending.job.url && (!mergedJob.url || isApplyWizardOrAuthUrl(mergedJob.url))) {
        mergedJob.url = pending.job.url;
      }
    }

    if (!mergedJob.title) mergedJob.title = 'Indeed Job';
    if (!mergedJob.company) mergedJob.company = 'Company on Indeed';

    // Deduplicate against duplicate events for the same job
    const isDuplicate = applied.some(j => {
      if (isRealJobKey(mergedJob.jk) && isRealJobKey(j.jk)) {
        return j.jk === mergedJob.jk;
      }
      const timeDiff = Math.abs(Date.now() - new Date(j.appliedAt).getTime());
      if (timeDiff >= 120000) return false;
      if (!isPlaceholderValue(mergedJob.title, titlePlaceholders) &&
          !isPlaceholderValue(mergedJob.company, companyPlaceholders) &&
          j.title === mergedJob.title && j.company === mergedJob.company) {
        return true;
      }
      if (mergedJob.applyUrl && j.applyUrl && mergedJob.applyUrl === j.applyUrl) {
        return true;
      }
      return false;
    });

    if (!isDuplicate) {
      mergedJob.appliedAt = new Date().toISOString();
      applied.unshift(mergedJob);

      // Remove any matching Incomplete saved entry if this application actually completed
      let removedSessionIncomplete = false;
      const filteredSaved = saved.filter(s => {
        const isIncomplete = Boolean(s.reason && s.reason.includes('Incomplete'));
        if (!isIncomplete) return true;
        const matchesSaved = (isRealJobKey(mergedJob.jk) && s.jk === mergedJob.jk) ||
          (!isPlaceholderValue(mergedJob.title, titlePlaceholders) && s.title === mergedJob.title && s.company === mergedJob.company);
        if (matchesSaved) {
          if (session?.startTime && s.savedAt && new Date(s.savedAt).getTime() >= session.startTime) {
            removedSessionIncomplete = true;
          }
          return false;
        }
        return true;
      });

      const updates = { appliedJobs: applied };
      if (filteredSaved.length !== saved.length) {
        updates.savedJobs = filteredSaved;
      }
      await chrome.storage.local.set(updates);

      const delta = { applied: 1 };
      if (removedSessionIncomplete) {
        delta.saved = -1;
      } else if (!(matchesPending && pending.scannedRecorded)) {
        delta.scanned = 1;
        if (matchesPending) pending.scannedRecorded = true;
      }
      await updateSessionStatsInternal(delta);
      await appendSessionLog(`✅ Successfully applied: "${mergedJob.title}" at "${mergedJob.company}"!`, 'success');
    }

    if (matchesPending) {
      pending.status = 'applied';
      pending.completedAt = Date.now();
      await chrome.storage.local.set({ pendingApply: pending });

      const tabToClose = pending.applyTabId || (senderTabId && senderTabId !== pending.sourceTabId && isApplyWizardOrAuthUrl(sender?.tab?.url) ? senderTabId : null);
      if (session?.isRunning && pending.isCrawlerManaged && tabToClose && tabToClose !== pending.sourceTabId) {
        const sourceTabId = pending.sourceTabId;
        setTimeout(async () => {
          try {
            if (sourceTabId) await chrome.tabs.update(sourceTabId, { active: true }).catch(() => {});
            await chrome.tabs.remove(tabToClose).catch(() => {});
          } catch (_) {}
        }, 1500);
      }
    }

    return { success: true, appliedCount: applied.length, duplicate: isDuplicate };
  });
}

// Query results finished - advance multi-role queue or complete session
async function handleQueryResultsFinished(summary, fromQueryIndex) {
  let navPlan = null;
  let shouldComplete = false;
  let completeStats = null;

  const earlyResult = await enqueueStorageOp(async () => {
    const data = await chrome.storage.local.get(['autoApplySession']);
    const session = data.autoApplySession;
    if (!session || !session.isRunning) return { completed: true };

    // Prevent duplicate triggers if message was sent for an already-advanced index
    if (fromQueryIndex !== undefined && fromQueryIndex !== session.currentQueryIndex) {
      console.warn(`[Background] Ignored stale QUERY_RESULTS_FINISHED from index ${fromQueryIndex} (session index is ${session.currentQueryIndex})`);
      return { ignored: true };
    }

    const queue = session.queryQueue || [];
    const nextIndex = (session.currentQueryIndex || 0) + 1;

    if (nextIndex < queue.length) {
      session.currentQueryIndex = nextIndex;
      session.roleStartProcessed = (session.stats?.applied || 0) + (session.stats?.saved || 0);
      session.roleStartScanned = session.stats?.scanned || 0;
      const nextQuery = queue[nextIndex];
      const query = encodeURIComponent(nextQuery);
      const loc = encodeURIComponent(session.settings?.targetLocation || 'India');
      const dateFilterMap = { '24h': '1', '3d': '3', '7d': '7', '14d': '14', '30d': '30' };
      const fromageVal = session.settings?.dateFilter === 'all' ? '' : (dateFilterMap[session.settings?.dateFilter] || '1');
      const searchUrl = `https://in.indeed.com/jobs?q=${query}&l=${loc}${fromageVal ? `&fromage=${fromageVal}` : ''}&sort=date`;
      await chrome.storage.local.set({ autoApplySession: session });
      navPlan = { nextIndex, total: queue.length, nextQuery, searchUrl, tabId: session.tabId };
      return { advanced: true, query: nextQuery };
    }

    shouldComplete = true;
    completeStats = session.stats || summary || {};
    return { completed: true };
  });

  if (navPlan) {
    await appendSessionLog(`🔄 Multi-Role Queue: Advancing to next role [${navPlan.nextIndex + 1}/${navPlan.total}]: "${navPlan.nextQuery}"...`, 'info');
    let navigated = false;
    if (navPlan.tabId) {
      try {
        await chrome.tabs.update(navPlan.tabId, { url: navPlan.searchUrl, active: true });
        navigated = true;
      } catch (err) {
        console.warn('[Background] Failed to update session tab:', err);
      }
    }
    if (!navigated) {
      try {
        const newTab = await chrome.tabs.create({ url: navPlan.searchUrl, active: true });
        await enqueueStorageOp(async () => {
          const cur = await chrome.storage.local.get(['autoApplySession']);
          if (cur.autoApplySession) {
            cur.autoApplySession.tabId = newTab.id;
            await chrome.storage.local.set({ autoApplySession: cur.autoApplySession });
          }
        });
      } catch (err) {
        console.error('[Background] Failed to create new tab for next role:', err);
      }
    }
  } else if (shouldComplete) {
    await handleSessionCompleted(completeStats);
  }

  return earlyResult;
}

// Session complete handler (internal, called inside enqueueStorageOp or via handleSessionCompleted)
async function handleSessionCompletedInternal(summary = {}) {
  const data = await chrome.storage.local.get(['autoApplySession', 'sessionHistory', 'pendingExternalCheck']);
  const session = data.autoApplySession || {};

  const rawExtTabId = data.pendingExternalCheck?.tabId || null;
  const extSourceTabId = data.pendingExternalCheck?.sourceTabId || null;
  const extTabToClose = (rawExtTabId && rawExtTabId !== extSourceTabId && rawExtTabId !== session.tabId) ? rawExtTabId : null;

  // Idempotent: if already stopped/completed, don't push a duplicate sessionHistory entry or notification
  if (!session.isRunning) {
    if (data.pendingApply || data.pendingExternalCheck) {
      await chrome.storage.local.set({ pendingApply: null, pendingExternalCheck: null });
    }
    return { extTabToClose, extSourceTabId, alreadyStopped: true };
  }

  session.isRunning = false;

  // Trust authoritative session.stats instead of element-wise Math.max with potentially stale summaries
  const finalStats = {
    scanned: session.stats?.scanned ?? summary.scanned ?? 0,
    applied: session.stats?.applied ?? summary.applied ?? 0,
    saved: session.stats?.saved ?? summary.saved ?? 0,
    skipped: session.stats?.skipped ?? summary.skipped ?? 0
  };
  session.stats = finalStats;

  if (session.startTime) {
    const sessionHistory = data.sessionHistory || [];
    const sessId = session.sessionId || ('sess_' + session.startTime);
    if (!sessionHistory.some(s => s.id === sessId)) {
      sessionHistory.unshift({
        id: sessId,
        date: getLocalDateKey(new Date(session.startTime)),
        startTime: session.startTime,
        endTime: Date.now(),
        query: session.targetQuery || session.settings?.targetJobQuery || 'Job Search',
        location: session.settings?.targetLocation || '',
        maxJobs: session.settings?.maxJobsPerSession || 25,
        stats: { ...finalStats },
        skipReasons: { ...(session.skipReasons || {}) },
        status: 'completed'
      });
      if (sessionHistory.length > 100) sessionHistory.pop();
    }
    await chrome.storage.local.set({ autoApplySession: session, sessionHistory, pendingApply: null, pendingExternalCheck: null });
  } else {
    await chrome.storage.local.set({ autoApplySession: session, pendingApply: null, pendingExternalCheck: null });
  }

  const msg = `🎉 Session completed! Applied: ${finalStats.applied}, Saved: ${finalStats.saved}, Skipped: ${finalStats.skipped}`;
  await appendSessionLog(msg, 'success');

  if (chrome.notifications) {
    try {
      chrome.notifications.create({
        type: 'basic',
        iconUrl: chrome.runtime.getURL('icons/icon48.png'),
        title: '🎯 Indeed Auto-Applier Finished!',
        message: msg,
        priority: 1
      }, () => {
        if (chrome.runtime.lastError) {
          console.warn('[Background] Notification error:', chrome.runtime.lastError.message);
        }
      });
    } catch (err) {
      console.warn('[Background] Notification exception:', err);
    }
  }

  return { extTabToClose, extSourceTabId };
}

async function handleSessionCompleted(summary = {}) {
  const extInfo = await enqueueStorageOp(() => handleSessionCompletedInternal(summary));
  if (extInfo?.extTabToClose) {
    await closeExternalCheckTab(extInfo.extTabToClose, extInfo.extSourceTabId);
  }
}

// Self-contained extractor injected into external company career pages (and their iframes)
function extractExternalJobPage() {
  const norm = (str) => String(str || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ')
    .replace(/[\u2010-\u2015\u2212\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\uFF0B/g, '+')
    .replace(/≥/g, '>=')
    .replace(/≤/g, '<=');

  const cleanLines = (text) => norm(text)
    .split('\n')
    .map(l => l.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');

  const nodeToStructuredText = (root, removeNoise = false) => {
    if (!root) return '';
    try {
      const clone = root.cloneNode(true);
      if (removeNoise) {
        const noise = [
          'script', 'style', 'noscript', 'svg', 'iframe', 'template',
          'header', 'nav', 'footer', 'aside',
          '[role="banner"]', '[role="navigation"]', '[role="contentinfo"]',
          '[id*="cookie" i]', '[class*="cookie" i]', '[id*="onetrust" i]', '[class*="onetrust" i]',
          '[class*="similar-job" i]', '[class*="similarJob" i]', '[data-testid*="similar" i]', '[data-automation-id*="similar" i]',
          '[class*="related-job" i]', '[class*="relatedJob" i]', '[class*="recommended" i]',
          '[class*="other-job" i]', '[class*="more-job" i]',
          '[class*="breadcrumb" i]', '[class*="share-btn" i]', '[class*="social-share" i]',
          '[data-testid*="report" i]', '[class*="ReportJob" i]', '[id*="mosaic-vj" i]'
        ];
        clone.querySelectorAll(noise.join(',')).forEach(el => el.remove());
      } else {
        clone.querySelectorAll('script, style, noscript, svg, template').forEach(el => el.remove());
      }
      clone.querySelectorAll('br').forEach(br => br.replaceWith('\n'));
      const blocks = 'p, div, li, tr, h1, h2, h3, h4, h5, h6, section, article, ul, ol, dt, dd, blockquote';
      clone.querySelectorAll(blocks).forEach(el => {
        if (el.parentNode) el.appendChild((el.ownerDocument || document).createTextNode('\n'));
      });
      return cleanLines(clone.textContent || '');
    } catch (_) {
      return cleanLines(root.innerText || root.textContent || '');
    }
  };

  const decodeEntities = (input) => {
    const named = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ndash: '-', mdash: '-', rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"', bull: '\n' };
    return String(input || '')
      .replace(/&#(\d+);/g, (_, dec) => {
        const code = parseInt(dec, 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : '';
      })
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
        const code = parseInt(hex, 16);
        return Number.isFinite(code) && code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : '';
      })
      .replace(/&([a-z]+);/gi, (m, name) => (Object.prototype.hasOwnProperty.call(named, name.toLowerCase()) ? named[name.toLowerCase()] : m));
  };

  const htmlToText = (html) => {
    if (!html) return '';
    let str = String(html);
    // Decode entity-escaped HTML (common in Greenhouse/Workday/SmartRecruiters JSON-LD) up to 2 passes
    for (let pass = 0; pass < 2; pass++) {
      if (!/[<>]/.test(str) && /&(?:lt|gt|nbsp|amp|quot|apos|#\d+|#x[0-9a-f]+);/i.test(str)) {
        str = decodeEntities(str);
      } else {
        break;
      }
    }
    if (!/[<>]/.test(str)) return cleanLines(decodeEntities(str));
    try {
      if (typeof DOMParser === 'function') {
        const parsed = new DOMParser().parseFromString(str, 'text/html');
        return nodeToStructuredText(parsed.body, false);
      }
    } catch (_) {}
    return cleanLines(decodeEntities(str.replace(/<br\s*\/?>/gi, '\n').replace(/<\/?(?:p|div|li|tr|h[1-6]|ul|ol|section|article|blockquote)[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' ')));
  };

  const flattenTextField = (val) => {
    if (!val) return '';
    if (typeof val === 'string') return htmlToText(val);
    if (Array.isArray(val)) return val.map(flattenTextField).filter(Boolean).join('\n');
    if (typeof val === 'object') {
      if (val.monthsOfExperience !== undefined && val.monthsOfExperience !== null) {
        const months = Number(val.monthsOfExperience);
        if (Number.isFinite(months) && months >= 0) {
          const yrs = Math.round((months / 12) * 10) / 10;
          return `${yrs} years of experience required`;
        }
      }
      if (val.name) return flattenTextField(val.name);
      if (val.credentialCategory) return flattenTextField(val.credentialCategory);
      if (val.description) return flattenTextField(val.description);
    }
    return '';
  };

  const extractJsonLdJobPosting = () => {
    const scripts = Array.from(document.querySelectorAll('script[type="application/ld+json"]'));
    const found = [];

    const visit = (node, depth = 0) => {
      if (!node || depth > 5) return;
      if (Array.isArray(node)) {
        node.forEach(item => visit(item, depth + 1));
        return;
      }
      if (typeof node !== 'object') return;
      const t = node['@type'];
      const isJob = t === 'JobPosting' || (Array.isArray(t) && t.includes('JobPosting'));
      if (isJob) found.push(node);
      if (node['@graph']) visit(node['@graph'], depth + 1);
      if (node.mainEntity) visit(node.mainEntity, depth + 1);
    };

    for (const s of scripts) {
      const raw = (s.textContent || '').trim();
      if (!raw) continue;
      try {
        visit(JSON.parse(raw), 0);
      } catch (_) {}
    }

    if (found.length === 0) return null;
    // Prefer the richest non-expired JobPosting when multiple entries exist (e.g. inside @graph)
    const isEntryExpired = (entry) => {
      if (!entry?.validThrough) return false;
      const vt = Date.parse(entry.validThrough);
      return Number.isFinite(vt) && Date.now() > vt + 86400000;
    };
    const scoreEntry = (entry) => {
      const len = flattenTextField(entry?.description).length + flattenTextField(entry?.qualifications).length;
      return (isEntryExpired(entry) ? 0 : 1000000) + len;
    };
    const jp = found.slice().sort((a, b) => scoreEntry(b) - scoreEntry(a))[0];

    const title = norm(jp.title || '').trim();
    const company = typeof jp.hiringOrganization === 'string'
      ? norm(jp.hiringOrganization).trim()
      : norm(jp.hiringOrganization?.name || '').trim();

    const locParts = [];
    const jobLocType = Array.isArray(jp.jobLocationType) ? jp.jobLocationType.join(' ') : String(jp.jobLocationType || '');
    if (/telecommute|remote/i.test(jobLocType)) locParts.push('Remote');
    const rawLocs = Array.isArray(jp.jobLocation) ? jp.jobLocation : (jp.jobLocation ? [jp.jobLocation] : []);
    for (const loc of rawLocs) {
      const addr = loc?.address || loc;
      if (typeof addr === 'string') {
        locParts.push(norm(addr).trim());
      } else if (addr && typeof addr === 'object') {
        const country = typeof addr.addressCountry === 'object' ? addr.addressCountry?.name : addr.addressCountry;
        const piece = [addr.addressLocality, addr.addressRegion, country].filter(Boolean).map(v => norm(v).trim()).join(', ');
        if (piece) locParts.push(piece);
      }
    }
    const location = Array.from(new Set(locParts.filter(Boolean))).join(' | ');

    let salary = '';
    const bs = jp.baseSalary;
    if (bs && typeof bs === 'object') {
      const currency = norm(bs.currency || bs.value?.currency || '').trim();
      const valObj = (bs.value && typeof bs.value === 'object') ? bs.value : bs;
      const minV = valObj.minValue;
      const maxV = valObj.maxValue;
      const exactV = valObj.value;
      const unit = norm(valObj.unitText || bs.unitText || '').trim();
      const rangeStr = (minV !== undefined && maxV !== undefined)
        ? `${minV} - ${maxV}`
        : (exactV !== undefined ? `${exactV}` : (minV !== undefined ? `${minV}` : (maxV !== undefined ? `${maxV}` : '')));
      if (rangeStr) {
        salary = `${currency ? currency + ' ' : ''}${rangeStr}${unit ? ' per ' + unit : ''}`.trim();
      }
    } else if (typeof bs === 'string') {
      salary = norm(bs).trim();
    }

    const sections = [
      flattenTextField(jp.description),
      flattenTextField(jp.qualifications),
      flattenTextField(jp.responsibilities),
      flattenTextField(jp.skills),
      flattenTextField(jp.experienceRequirements),
      flattenTextField(jp.educationRequirements)
    ].filter(Boolean);
    const description = cleanLines(sections.join('\n'));

    let isExpired = false;
    if (jp.validThrough) {
      const vt = Date.parse(jp.validThrough);
      if (Number.isFinite(vt) && Date.now() > vt + 86400000) {
        isExpired = true;
      }
    }

    return { title, company, location, salary, description, isExpired };
  };

  const isVisibleEl = (el) => {
    if (!el) return false;
    // Walk el and its ancestors so elements with visibility:hidden or inside display:none/aria-hidden containers are never treated as visible
    let cur = el;
    let depth = 0;
    while (cur && depth < 30) {
      if (cur.hidden) return false;
      if (cur.getAttribute && cur.getAttribute('aria-hidden') === 'true') return false;
      if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) return false;
      const style = window.getComputedStyle ? window.getComputedStyle(cur) : null;
      if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
      cur = cur.parentElement || null;
      depth++;
    }
    return true;
  };

  const isInChromeRegion = (el) => {
    if (!el || typeof el.closest !== 'function') return false;
    if (el.getAttribute && (el.getAttribute('itemprop') || el.getAttribute('data-automation-id'))) return false;
    return Boolean(el.closest('header, nav, footer, aside, [role="banner"], [role="navigation"], [role="contentinfo"]'));
  };

  const pickShortText = (selectors, requireDigit = false, options = {}) => {
    const excludeChrome = Boolean(options.excludeChrome);
    const ignorePattern = options.ignorePattern || null;
    for (const sel of selectors) {
      const nodes = document.querySelectorAll(sel);
      for (const el of nodes) {
        if (!isVisibleEl(el)) continue;
        if (excludeChrome && isInChromeRegion(el)) continue;
        const txt = norm(el.textContent || '').replace(/\s+/g, ' ').trim();
        if (!txt || txt.length > 140) continue;
        if (requireDigit && !/\d/.test(txt)) continue;
        if (ignorePattern && ignorePattern.test(txt)) continue;
        return txt;
      }
    }
    return '';
  };

  const frameUrl = window.location.href || '';
  const isTopFrame = window === window.top;
  const pageTitle = norm(document.title || '').trim();
  const h1Text = pickShortText(['[data-automation-id="jobPostingHeader"]', 'h1[itemprop="title"]', 'h1']);
  const ogTitle = norm(document.querySelector('meta[property="og:title"]')?.getAttribute('content') || '').trim();
  const stripSiteSuffix = (t) => t.replace(/\s*[|\-–—]\s*(?:careers?|jobs?|apply|greenhouse|lever|workday|ashby|smartrecruiters|naukri|linkedin|indeed).*$/i, '').trim();

  const jsonLd = extractJsonLdJobPosting();

  const dedicatedSelectors = [
    '[data-automation-id="jobPostingDescription"]',
    '#jobDescriptionText',
    '[data-testid="jobDescriptionText"]',
    '[data-qa="job-description"]',
    '[data-test="job-description"]',
    '[itemprop="description"]',
    '[data-testid*="job-description" i]',
    '[data-testid*="jobDescription" i]',
    '.job__description',
    '[class*="job-post-content" i]',
    '.posting-page .content',
    '.section-wrapper.page-full-width',
    '.job-sections',
    '[class*="ashby-job-posting-brief-description" i]',
    '.ashby-job-posting-left-pane',
    '.iCIMS_JobContent',
    '.iCIMS_InfoMsg_Job',
    '.BambooHR-ATS-Description',
    '.ResAts__content',
    '.requisitionDescriptionInterface',
    '.job-details__description',
    '[data-bind*="description"]',
    '[class*="jd-container" i]',
    '[class*="job-desc" i]',
    '[class*="jobDesc" i]',
    '[id*="job-desc" i]',
    '[id*="jobDesc" i]',
    '.show-more-less-html__markup',
    '.description__text',
    '#content .job-post'
  ];

  let domDesc = '';
  let hasDedicatedDescSelector = false;
  for (const sel of dedicatedSelectors) {
    const matches = Array.from(document.querySelectorAll(sel));
    for (const el of matches) {
      if (!isVisibleEl(el)) continue;
      const txt = nodeToStructuredText(el, true);
      if (txt.length >= 80 && txt.length > domDesc.length) {
        domDesc = txt;
        hasDedicatedDescSelector = true;
      }
    }
    if (hasDedicatedDescSelector && domDesc.length >= 200) break;
  }

  let fallbackDesc = '';
  if (!hasDedicatedDescSelector) {
    const mainCandidates = [
      document.querySelector('article'),
      document.querySelector('main'),
      document.querySelector('[role="main"]'),
      document.body
    ].filter(Boolean);
    for (const root of mainCandidates) {
      const txt = nodeToStructuredText(root, true);
      if (txt.length > fallbackDesc.length) {
        fallbackDesc = txt;
        if (txt.length >= 250) break;
      }
    }
  }

  const domLocation = pickShortText([
    '[data-automation-id="locations"]',
    '[itemprop="jobLocation"]',
    '.posting-categories .location',
    '.location',
    '[data-testid*="location" i]',
    '[class*="job-location" i]',
    '[class*="jobLocation" i]'
  ], false, {
    excludeChrome: true,
    ignorePattern: /^(?:locations?|all\s+locations?|view\s+all\s+locations?|select\s+(?:a\s+)?location|change\s+location)$/i
  });

  const domSalary = pickShortText([
    '[itemprop="baseSalary"]',
    '[data-testid*="salary" i]',
    '[class*="salary" i]',
    '[data-automation-id*="compensation" i]'
  ], true, { excludeChrome: true });

  const domCompany = norm(
    document.querySelector('meta[property="og:site_name"]')?.getAttribute('content') ||
    pickShortText(['[itemprop="hiringOrganization"]', '[data-testid*="company-name" i]', '[class*="company-name" i]', '[class*="companyName" i]'], false, { excludeChrome: true }) ||
    ''
  ).trim();

  const title = (jsonLd?.title || h1Text || stripSiteSuffix(ogTitle) || stripSiteSuffix(pageTitle) || '').trim();
  const company = (jsonLd?.company || domCompany || '').trim();
  const location = (jsonLd?.location || domLocation || '').trim();
  const salary = (jsonLd?.salary || domSalary || '').trim();

  let description = '';
  if (jsonLd?.description && hasDedicatedDescSelector) {
    const combined = `${jsonLd.description}\n${domDesc}`;
    description = cleanLines(combined);
  } else if (jsonLd?.description && jsonLd.description.length >= 100) {
    description = jsonLd.description;
  } else if (hasDedicatedDescSelector) {
    description = domDesc;
  } else {
    description = fallbackDesc;
  }

  const descLength = description.length;
  // Strip <script>, <style>, <noscript>, <svg>, <template> before checking page text length/phrases
  // so inline JS/CSS bundles on 404/expired/CAPTCHA pages never bypass detection.
  const lowerBody = nodeToStructuredText(document.body, false).toLowerCase();
  const lowerTitle = `${pageTitle}\n${h1Text}`.toLowerCase();
  const lowerUrl = frameUrl.toLowerCase();

  // Expired / closed check (explicit banner or short page)
  const expiredBannerRe = /\b(?:this\s+)?job(?:\s+posting)?\s+(?:is\s+)?(?:no\s+longer\s+(?:available|open)|has\s+(?:been\s+)?(?:expired|closed|removed|filled)|posting\s+(?:has|is)\s+(?:been\s+)?closed|not\s+found)\b|\bjob\s+you\s+(?:are|'re)\s+looking\s+for\s+is\s+(?:no\s+longer\s+(?:open|available)|expired|closed)\b|\bposition\s+(?:has\s+been\s+filled|is\s+no\s+longer\s+(?:available|open)|is\s+closed|has\s+expired)\b|\bno\s+longer\s+accepting\s+applications\b|\bthis\s+role\s+(?:has\s+been\s+filled|is\s+closed|is\s+no\s+longer\s+(?:open|available))\b|\brequisition\s+(?:is\s+)?(?:closed|no\s+longer\s+open)\b|\bthe\s+page\s+you\s+(?:are|'re)\s+looking\s+for\s+doesn'?t\s+exist\b/i;
  const notFoundRe = /\b(?:404\s*(?:error|not\s+found)|page\s+not\s+found|sorry,?\s*we\s+couldn'?t\s+find\s+(?:that|this|anything)\s+(?:page|job|here))\b/i;

  if (jsonLd?.isExpired) {
    return {
      frameUrl, isTopFrame, status: 'expired', detail: 'JobPosting validThrough expired',
      title, company, location, salary, description, hasJobPostingJsonLd: true, hasDedicatedDescSelector, descLength
    };
  }
  if (expiredBannerRe.test(lowerTitle) || (lowerBody.length < 1800 && (expiredBannerRe.test(lowerBody) || notFoundRe.test(lowerBody))) || notFoundRe.test(lowerTitle)) {
    return {
      frameUrl, isTopFrame, status: 'expired', detail: 'Job posting expired or not found',
      title, company, location, salary, description, hasJobPostingJsonLd: Boolean(jsonLd), hasDedicatedDescSelector, descLength
    };
  }

  // Explicit closed-banner element even when stale JD still renders below
  const bannerEls = Array.from(document.querySelectorAll('[role="alert"], [class*="closed" i], [class*="expired" i], [class*="banner" i], [data-automation-id*="error" i]'));
  for (const b of bannerEls) {
    if (!isVisibleEl(b)) continue;
    const bt = norm(b.textContent || '').trim();
    if (bt.length > 0 && bt.length < 220 && expiredBannerRe.test(bt)) {
      return {
        frameUrl, isTopFrame, status: 'expired', detail: bt.slice(0, 80),
        title, company, location, salary, description, hasJobPostingJsonLd: Boolean(jsonLd), hasDedicatedDescSelector, descLength
      };
    }
  }

  // Captcha / Cloudflare bot wall (only if no genuine JD is visible)
  const hasStrongJd = Boolean((jsonLd?.description && jsonLd.description.length >= 120) || (hasDedicatedDescSelector && descLength >= 250) || descLength >= 500);
  if (!hasStrongJd) {
    const hasChallengeDom = Boolean(document.querySelector('#challenge-running, #cf-challenge-running, iframe[src*="challenges.cloudflare.com"], form#challenge-form'));
    const captchaTitle = /\b(?:just\s+a\s+moment|attention\s+required|access\s+denied|verify\s+you\s+are\s+human)\b/i.test(pageTitle);
    const captchaBody = lowerBody.length < 1500 && /\b(?:checking\s+your\s+browser|verify\s+you\s+are\s+human|unusual\s+traffic|enable\s+javascript\s+and\s+cookies|access\s+denied|are\s+you\s+a\s+robot)\b/i.test(lowerBody);
    if (hasChallengeDom || captchaTitle || captchaBody) {
      return {
        frameUrl, isTopFrame, status: 'captcha', detail: 'CAPTCHA or bot protection detected',
        title, company, location, salary, description, hasJobPostingJsonLd: Boolean(jsonLd), hasDedicatedDescSelector, descLength
      };
    }
  }

  // Login wall (only if no genuine JD is visible)
  const hasVisiblePassword = Array.from(document.querySelectorAll('input[type="password"]')).some(isVisibleEl);
  const loginUrl = /\/(?:login|signin|sign-in|log-in|sso)(?:\/|\?|$)/i.test(lowerUrl);
  const loginTitle = /^(?:sign\s*in|log\s*in|login|create\s+an?\s+account)\b/i.test(pageTitle);
  if (!hasStrongJd && descLength < 300 && (hasVisiblePassword || loginUrl || loginTitle)) {
    return {
      frameUrl, isTopFrame, status: 'login_wall', detail: 'Login required to view job description',
      title, company, location, salary, description, hasJobPostingJsonLd: Boolean(jsonLd), hasDedicatedDescSelector, descLength
    };
  }

  // Still loading / skeleton
  if (descLength < 80) {
    return {
      frameUrl, isTopFrame, status: 'loading', detail: 'Waiting for page content',
      title, company, location, salary, description, hasJobPostingJsonLd: Boolean(jsonLd), hasDedicatedDescSelector, descLength
    };
  }

  // Generic careers landing/listing page guard (avoid scanning unrelated job links)
  if (!jsonLd && !hasDedicatedDescSelector) {
    const jobLinks = document.querySelectorAll('a[href*="job"], a[href*="career"], a[href*="position"], a[href*="opening"]').length;
    const hasJdCues = /\b(?:responsibilities|requirements|qualifications|about\s+the\s+role|job\s+description|what\s+you(?:'ll|\s+will)\s+do|what\s+we(?:'re|\s+are)\s+looking\s+for|skills\s+required|key\s+skills|experience\s+required|years?\s+of\s+experience|role\s+and\s+responsibilities)\b/i.test(description);
    if (jobLinks >= 6 && !hasJdCues) {
      return {
        frameUrl, isTopFrame, status: 'not_a_job_page', detail: 'Redirected to generic careers listing',
        title, company, location, salary, description, hasJobPostingJsonLd: false, hasDedicatedDescSelector: false, descLength
      };
    }
  }

  return {
    frameUrl,
    isTopFrame,
    status: 'ok',
    detail: jsonLd ? 'json-ld' : (hasDedicatedDescSelector ? 'jd-selector' : 'main-content'),
    title,
    company,
    location,
    salary,
    description,
    hasJobPostingJsonLd: Boolean(jsonLd && jsonLd.description && jsonLd.description.length >= 80),
    hasDedicatedDescSelector,
    descLength
  };
}

function isIgnoredFrameUrl(url) {
  if (!url) return false;
  const lower = String(url).toLowerCase();
  return /recaptcha|hcaptcha|doubleclick|googlesyndication|googletagmanager|google-analytics|facebook\.com\/tr|linkedin\.com\/px|hotjar|clarity\.ms|about:blank/i.test(lower);
}

function mergeExternalFrameResults(frameResults, tabUrl) {
  const valid = (frameResults || [])
    .map(f => f?.result)
    .filter(r => r && !isIgnoredFrameUrl(r.frameUrl));

  if (valid.length === 0) {
    return { status: 'loading', detail: 'No accessible frames yet', finalUrl: tabUrl || '' };
  }

  const topFrame = valid.find(r => r.isTopFrame) || valid[0];
  const okFrames = valid.filter(r => r.status === 'ok');

  let best = null;
  const jsonLdOk = okFrames.filter(r => r.hasJobPostingJsonLd);
  if (jsonLdOk.length > 0) {
    best = jsonLdOk.find(r => r.isTopFrame) || jsonLdOk.sort((a, b) => b.descLength - a.descLength)[0];
  } else {
    const dedicatedOk = okFrames.filter(r => r.hasDedicatedDescSelector && r.descLength >= 120);
    if (dedicatedOk.length > 0) {
      best = dedicatedOk.sort((a, b) => b.descLength - a.descLength)[0];
    } else {
      const genericOk = okFrames.filter(r => r.descLength >= 180);
      if (genericOk.length > 0) {
        best = genericOk.sort((a, b) => b.descLength - a.descLength)[0];
      }
    }
  }

  if (best) {
    return {
      status: 'ok',
      detail: best.detail,
      finalUrl: tabUrl || best.frameUrl || '',
      title: best.title || topFrame.title || '',
      company: best.company || topFrame.company || '',
      location: best.location || topFrame.location || '',
      salary: best.salary || topFrame.salary || '',
      description: best.description || '',
      hasJobPostingJsonLd: best.hasJobPostingJsonLd,
      hasDedicatedDescSelector: best.hasDedicatedDescSelector,
      descLength: best.descLength
    };
  }

  const expiredFrame = valid.find(r => r.status === 'expired');
  if (expiredFrame && !okFrames.some(r => r.descLength >= 250)) {
    return {
      status: 'expired',
      detail: expiredFrame.detail || 'Job expired',
      finalUrl: tabUrl || expiredFrame.frameUrl || ''
    };
  }

  return {
    status: topFrame.status || 'loading',
    detail: topFrame.detail || '',
    finalUrl: tabUrl || topFrame.frameUrl || '',
    title: topFrame.title || '',
    company: topFrame.company || '',
    location: topFrame.location || '',
    salary: topFrame.salary || '',
    description: topFrame.description || '',
    hasJobPostingJsonLd: topFrame.hasJobPostingJsonLd,
    hasDedicatedDescSelector: topFrame.hasDedicatedDescSelector,
    descLength: topFrame.descLength || 0
  };
}

async function closeExternalCheckTab(tabId, sourceTabId) {
  if (!tabId) return;
  try {
    // Only refocus sourceTabId and remove tabId if the verification tab actually still exists
    if (chrome.tabs.get) {
      try {
        await chrome.tabs.get(tabId);
      } catch (_) {
        return;
      }
    }
    if (sourceTabId && sourceTabId !== tabId) {
      await chrome.tabs.update(sourceTabId, { active: true }).catch(() => {});
    }
    await chrome.tabs.remove(tabId).catch(() => {});
  } catch (_) {}
}

function delayMs(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function finishExternalCheck(checkId, update) {
  let tabToClose = null;
  let sourceTabId = null;

  await enqueueStorageOp(async () => {
    const data = await chrome.storage.local.get(['pendingExternalCheck']);
    const pending = data.pendingExternalCheck;
    if (!pending || pending.id !== checkId) return;
    if (pending.status === 'verified' || pending.status === 'expired' || pending.status === 'failed' || pending.status === 'cancelled') {
      return;
    }
    Object.assign(pending, update, { completedAt: Date.now(), lastActivityAt: Date.now() });
    tabToClose = pending.tabId || null;
    sourceTabId = pending.sourceTabId || null;
    await chrome.storage.local.set({ pendingExternalCheck: pending });
  });

  if (tabToClose && tabToClose !== sourceTabId) {
    await closeExternalCheckTab(tabToClose, sourceTabId);
  }
}

async function runExternalJobVerification(checkId) {
  if (!checkId || activeExternalVerifications.has(checkId)) return;
  activeExternalVerifications.add(checkId);

  const startedAt = Date.now();
  const maxWaitMs = 22000;
  let lastExpiredAt = 0;
  let blockerSince = 0;
  let blockerStatus = null;
  let shortOkSince = 0;
  let firstShortJd = null;
  let redirectWaitLogged = false;

  try {
    while (Date.now() - startedAt < maxWaitMs) {
      const state = await chrome.storage.local.get(['pendingExternalCheck', 'autoApplySession']);
      const pending = state.pendingExternalCheck;
      if (!pending || pending.id !== checkId) return;
      if (pending.status === 'cancelled' || pending.status === 'verified' || pending.status === 'expired' || pending.status === 'failed') {
        return;
      }
      if (state.autoApplySession && !state.autoApplySession.isRunning) {
        await finishExternalCheck(checkId, { status: 'cancelled', reason: 'halted', detail: 'Session stopped' });
        return;
      }

      const tabId = pending.tabId;
      if (!tabId) {
        if (Date.now() - startedAt >= 6000) {
          await finishExternalCheck(checkId, { status: 'failed', reason: 'no_tab_opened', detail: 'External link did not open a tab' });
          return;
        }
        await delayMs(400);
        continue;
      }

      let tab;
      try {
        tab = await chrome.tabs.get(tabId);
      } catch (_) {
        await finishExternalCheck(checkId, { status: 'failed', reason: 'tab_closed', detail: 'External tab was closed' });
        return;
      }

      const tabUrl = tab.url || tab.pendingUrl || '';
      const elapsed = Date.now() - startedAt;

      if (isIndeedApplyOnlyUrl(tabUrl)) {
        await finishExternalCheck(checkId, { status: 'failed', reason: 'redirected_to_indeed_apply', detail: 'Redirected to Indeed Apply wizard', finalUrl: tabUrl });
        return;
      }

      if (isNonScriptableUrl(tabUrl)) {
        await finishExternalCheck(checkId, { status: 'failed', reason: 'non_html_page', detail: 'Non-HTML or restricted URL', finalUrl: tabUrl });
        return;
      }

      if (!tabUrl || isExternalRedirectUrl(tabUrl)) {
        if (!redirectWaitLogged && elapsed > 4000) {
          redirectWaitLogged = true;
          await appendSessionLog('⏳ Waiting for Indeed redirect to reach external website...', 'info');
        }
        if (elapsed >= 14000) {
          await finishExternalCheck(checkId, { status: 'failed', reason: 'redirect_stuck', detail: 'Redirect did not reach company site', finalUrl: tabUrl });
          return;
        }
        await delayMs(700);
        continue;
      }

      // Give brand-new navigation a brief moment before first script injection
      if (tab.status === 'loading' && elapsed < 3000) {
        await delayMs(700);
        continue;
      }

      let frameResults = null;
      try {
        frameResults = await chrome.scripting.executeScript({
          target: { tabId, allFrames: true },
          func: extractExternalJobPage
        });
      } catch (execErr) {
        await delayMs(900);
        continue;
      }

      const merged = mergeExternalFrameResults(frameResults, tabUrl);

      if (merged.status === 'ok') {
        blockerStatus = null;
        blockerSince = 0;
        lastExpiredAt = 0;

        // Require JSON-LD, a substantial dedicated JD container, or a completed load with >=600 chars
        const isRich = merged.hasJobPostingJsonLd ||
          (merged.hasDedicatedDescSelector && merged.descLength >= 300) ||
          (tab.status === 'complete' && merged.descLength >= 600);
        if (isRich) {
          await finishExternalCheck(checkId, {
            status: 'verified',
            reason: 'ok',
            detail: merged.detail,
            finalUrl: tabUrl,
            externalJob: merged
          });
          return;
        }

        if (!firstShortJd) {
          firstShortJd = merged;
          shortOkSince = Date.now();
        } else if (merged.descLength > firstShortJd.descLength) {
          firstShortJd = merged;
        }
        if (Date.now() - shortOkSince >= 1800) {
          await finishExternalCheck(checkId, {
            status: 'verified',
            reason: 'ok',
            detail: firstShortJd.detail,
            finalUrl: tabUrl,
            externalJob: firstShortJd
          });
          return;
        }
        await delayMs(900);
        continue;
      }

      if (merged.status === 'expired') {
        if (!lastExpiredAt) {
          lastExpiredAt = Date.now();
        } else if (Date.now() - lastExpiredAt >= 1800 && (tab.status === 'complete' || elapsed >= 6000)) {
          await finishExternalCheck(checkId, {
            status: 'expired',
            reason: 'expired',
            detail: merged.detail || 'Job posting expired or closed',
            finalUrl: tabUrl
          });
          return;
        }
        await delayMs(900);
        continue;
      }

      if (merged.status === 'captcha' || merged.status === 'login_wall' || merged.status === 'not_a_job_page') {
        if (blockerStatus !== merged.status) {
          blockerStatus = merged.status;
          blockerSince = Date.now();
        } else if ((tab.status === 'complete' || elapsed >= 10000) && Date.now() - blockerSince >= (merged.status === 'not_a_job_page' ? 3000 : 4500)) {
          await finishExternalCheck(checkId, {
            status: 'failed',
            reason: merged.status,
            detail: merged.detail,
            finalUrl: tabUrl
          });
          return;
        }
        await delayMs(1000);
        continue;
      }

      // loading / empty
      if (firstShortJd && tab.status === 'complete' && Date.now() - shortOkSince >= 2500) {
        await finishExternalCheck(checkId, {
          status: 'verified',
          reason: 'ok',
          detail: firstShortJd.detail,
          finalUrl: firstShortJd.finalUrl || tabUrl,
          externalJob: firstShortJd
        });
        return;
      }
      await delayMs(900);
    }

    if (firstShortJd) {
      await finishExternalCheck(checkId, {
        status: 'verified',
        reason: 'ok',
        detail: firstShortJd.detail,
        finalUrl: firstShortJd.finalUrl || '',
        externalJob: firstShortJd
      });
    } else {
      await finishExternalCheck(checkId, {
        status: 'failed',
        reason: blockerStatus || 'timeout',
        detail: blockerStatus ? `${blockerStatus} persisted` : 'Timed out waiting for external job description'
      });
    }
  } catch (err) {
    await finishExternalCheck(checkId, {
      status: 'failed',
      reason: 'error',
      detail: err?.message || 'Verification error'
    });
  } finally {
    activeExternalVerifications.delete(checkId);
  }
}

async function handleStartExternalJobCheck(job, targetUrl, sender) {
  const sourceTabId = sender?.tab?.id || null;
  const checkId = `ext_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  const hasTargetUrl = Boolean(targetUrl && /^https?:\/\//i.test(targetUrl));

  // Clean up any stale previous external check tab first, and abort before opening a tab if session already stopped
  let prevTabToClose = null;
  let sessionStopped = false;
  await enqueueStorageOp(async () => {
    const prevData = await chrome.storage.local.get(['pendingExternalCheck', 'autoApplySession']);
    const prevTabId = prevData.pendingExternalCheck?.tabId || null;
    const prevSourceTabId = prevData.pendingExternalCheck?.sourceTabId || null;
    const sessionTabId = prevData.autoApplySession?.tabId || null;
    if (prevTabId && prevTabId !== sourceTabId && prevTabId !== prevSourceTabId && prevTabId !== sessionTabId) {
      prevTabToClose = prevTabId;
    }
    if (prevData.autoApplySession && !prevData.autoApplySession.isRunning) {
      sessionStopped = true;
      await chrome.storage.local.set({ pendingExternalCheck: null });
      return;
    }
    const pendingExternalCheck = {
      id: checkId,
      job: { ...job },
      targetUrl: targetUrl || '',
      sourceTabId,
      tabId: null,
      awaitingTab: !hasTargetUrl,
      status: 'pending',
      reason: null,
      detail: null,
      finalUrl: '',
      externalJob: null,
      createdAt: Date.now(),
      lastActivityAt: Date.now(),
      completedAt: null
    };
    await chrome.storage.local.set({ pendingExternalCheck });
  });

  if (prevTabToClose) {
    await closeExternalCheckTab(prevTabToClose, sourceTabId);
  }
  if (sessionStopped) {
    return { success: false, checkId: null, cancelled: true };
  }

  if (hasTargetUrl) {
    try {
      const createOpts = { url: targetUrl, active: true };
      if (sourceTabId) createOpts.openerTabId = sourceTabId;
      const newTab = await chrome.tabs.create(createOpts);
      let shouldCloseOrphan = false;
      await enqueueStorageOp(async () => {
        const data = await chrome.storage.local.get(['pendingExternalCheck', 'autoApplySession']);
        const ext = data.pendingExternalCheck;
        if (!ext || ext.id !== checkId || ext.status === 'cancelled' || (data.autoApplySession && !data.autoApplySession.isRunning)) {
          shouldCloseOrphan = true;
          return;
        }
        if (ext.status === 'pending') {
          ext.tabId = newTab.id;
          ext.status = 'checking';
          ext.lastActivityAt = Date.now();
          await chrome.storage.local.set({ pendingExternalCheck: ext });
        }
      });
      if (shouldCloseOrphan) {
        await closeExternalCheckTab(newTab.id, sourceTabId);
        return { success: false, checkId, tabId: newTab.id, cancelled: true };
      }
      runExternalJobVerification(checkId).catch(() => {});
      return { success: true, checkId, tabId: newTab.id };
    } catch (err) {
      await finishExternalCheck(checkId, { status: 'failed', reason: 'tab_create_failed', detail: err?.message || 'Failed to open external tab' });
      return { success: false, checkId, error: err?.message || 'Failed to open external tab' };
    }
  }

  // No direct URL (e.g. button triggering window.open); caller may click and chrome.tabs.onCreated attaches tabId
  runExternalJobVerification(checkId).catch(() => {});
  return { success: true, checkId, tabId: null, awaitingTab: true };
}

function handleGetExternalCheckStatus(checkId) {
  return enqueueStorageOp(async () => {
    const data = await chrome.storage.local.get(['pendingExternalCheck']);
    const pending = data.pendingExternalCheck;
    if (!pending || (checkId && pending.id !== checkId)) {
      return { status: 'failed', reason: 'missing', detail: 'External check record missing' };
    }
    if (pending.status === 'checking' && pending.tabId && !activeExternalVerifications.has(pending.id) && (Date.now() - (pending.createdAt || 0)) < 25000) {
      runExternalJobVerification(pending.id).catch(() => {});
    }
    return {
      status: pending.status,
      reason: pending.reason,
      detail: pending.detail,
      finalUrl: pending.finalUrl,
      externalJob: pending.externalJob,
      tabId: pending.tabId
    };
  });
}

async function handleCancelExternalCheck(checkId) {
  let tabToClose = null;
  let sourceTabId = null;
  await enqueueStorageOp(async () => {
    const data = await chrome.storage.local.get(['pendingExternalCheck']);
    const pending = data.pendingExternalCheck;
    if (!pending || (checkId && pending.id !== checkId)) return;
    if (pending.status === 'verified' || pending.status === 'expired' || pending.status === 'failed' || pending.status === 'cancelled') return;
    tabToClose = pending.tabId || null;
    sourceTabId = pending.sourceTabId || null;
    pending.status = 'cancelled';
    pending.reason = 'halted';
    pending.completedAt = Date.now();
    await chrome.storage.local.set({ pendingExternalCheck: pending });
  });
  if (tabToClose && tabToClose !== sourceTabId) {
    await closeExternalCheckTab(tabToClose, sourceTabId);
  }
  return { ok: true };
}

// Track crawler-spawned application tabs (e.g., smartapply.indeed.com opening in target="_blank")
if (chrome.tabs) {
  chrome.tabs.onCreated.addListener((tab) => {
    enqueueStorageOp(async () => {
      const data = await chrome.storage.local.get(['pendingExternalCheck', 'pendingApply']);

      // Attach popup-spawned external verification tab only when button had no direct URL
      const ext = data.pendingExternalCheck;
      if (ext && ext.awaitingTab && ext.status === 'pending' && !ext.tabId && (Date.now() - ext.createdAt) <= 10000) {
        if (ext.sourceTabId && tab.openerTabId === ext.sourceTabId) {
          ext.tabId = tab.id;
          ext.status = 'checking';
          ext.lastActivityAt = Date.now();
          await chrome.storage.local.set({ pendingExternalCheck: ext });
          runExternalJobVerification(ext.id).catch(() => {});
          return;
        }
      }

      const pending = data.pendingApply;
      if (!pending || pending.status !== 'pending' || pending.applyTabId) return;
      if ((Date.now() - pending.createdAt) > 20000) return;

      const tabUrl = tab.pendingUrl || tab.url || '';
      if ((pending.sourceTabId && tab.openerTabId === pending.sourceTabId) || isApplyWizardOrAuthUrl(tabUrl)) {
        pending.applyTabId = tab.id;
        pending.status = tabUrl.toLowerCase().includes('secure.indeed.com') ? 'auth_required' : 'in_progress';
        pending.lastActivityAt = Date.now();
        await chrome.storage.local.set({ pendingApply: pending });
      }
    }).catch(() => {});
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    const url = changeInfo.url || tab?.url || '';
    if (!url && changeInfo.status !== 'complete') return;

    enqueueStorageOp(async () => {
      const data = await chrome.storage.local.get(['pendingApply']);
      const pending = data.pendingApply;
      if (!pending) return;

      if (pending.status === 'pending' && !pending.applyTabId && (Date.now() - pending.createdAt) <= 20000) {
        if (tabId !== pending.sourceTabId && isApplyWizardOrAuthUrl(url)) {
          pending.applyTabId = tabId;
          pending.status = url.toLowerCase().includes('secure.indeed.com') ? 'auth_required' : 'in_progress';
          pending.lastActivityAt = Date.now();
          await chrome.storage.local.set({ pendingApply: pending });
          return;
        }
      }

      if (pending.applyTabId === tabId && (pending.status === 'pending' || pending.status === 'in_progress' || pending.status === 'auth_required')) {
        if (url.toLowerCase().includes('secure.indeed.com')) {
          if (pending.status !== 'auth_required') {
            pending.status = 'auth_required';
            await appendSessionLog('🔐 Indeed sign-in required in application tab. Waiting for sign-in...', 'warning');
          }
        } else if (isApplyWizardOrAuthUrl(url) && pending.status === 'auth_required') {
          pending.status = 'in_progress';
        }
        pending.lastActivityAt = Date.now();
        await chrome.storage.local.set({ pendingApply: pending });
      }
    }).catch(() => {});
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    enqueueStorageOp(async () => {
      const data = await chrome.storage.local.get(['pendingApply', 'pendingExternalCheck']);
      const ext = data.pendingExternalCheck;
      if (ext && ext.tabId === tabId && (ext.status === 'pending' || ext.status === 'checking')) {
        ext.status = 'failed';
        ext.reason = 'tab_closed';
        ext.detail = 'External tab closed before verification finished';
        ext.completedAt = Date.now();
        await chrome.storage.local.set({ pendingExternalCheck: ext });
      }
      const pending = data.pendingApply;
      if (!pending || pending.applyTabId !== tabId) return;
      if (pending.status === 'pending' || pending.status === 'in_progress' || pending.status === 'auth_required') {
        pending.status = 'closed';
        pending.failureReason = 'tab_closed';
        pending.completedAt = Date.now();
        await chrome.storage.local.set({ pendingApply: pending });
      }
    }).catch(() => {});
  });
}

// Notification click to switch to CAPTCHA tab
if (chrome.notifications) {
  chrome.notifications.onClicked.addListener((notifId) => {
    const target = notificationTabMap.get(notifId);
    if (target) {
      chrome.tabs.update(target.tabId, { active: true });
      chrome.windows.update(target.windowId, { focused: true });
      chrome.notifications.clear(notifId);
      notificationTabMap.delete(notifId);
    }
  });
}

// Initialize default profile and settings on installation
chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get(['userProfile'], (result) => {
    if (!result.userProfile) {
      fetch(chrome.runtime.getURL('data/default_profile.json'))
        .then(res => res.json())
        .then(data => {
          chrome.storage.local.set({
            userProfile: data,
            savedJobs: [],
            appliedJobs: [],
            sessionLogs: [],
            autoApplySession: { isRunning: false, stats: { scanned: 0, applied: 0, saved: 0, skipped: 0 }, skipReasons: createEmptySkipReasons() },
            analyticsHistory: {},
            sessionHistory: []
          }, () => {
            console.log('[Auto-Applier Background] Default profile initialized.');
          });
        })
        .catch(err => console.error('[Auto-Applier Background] Install init error:', err));
    }
  });
});

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    isExternalRedirectUrl,
    isNonScriptableUrl,
    isIndeedApplyOnlyUrl,
    createEmptySkipReasons,
    extractExternalJobPage,
    mergeExternalFrameResults,
    handleStartExternalJobCheck,
    handleGetExternalCheckStatus,
    handleCancelExternalCheck,
    handleSessionCompletedInternal,
    handleSessionCompleted,
    handleStopAutoApply,
    handleStartAutoApply,
    handleSaveJob,
    runExternalJobVerification
  };
}
