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
    session.skipReasons = session.skipReasons || { blacklist: 0, location: 0, salary: 0, experience: 0, senior: 0, company: 0, easy_apply: 0, unrecognized: 0 };
    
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
        skipReasons: { blacklist: 0, location: 0, salary: 0, experience: 0, senior: 0, company: 0, easy_apply: 0, unrecognized: 0 },
        lastUpdated: Date.now()
      };
    }
    history[today].skipReasons = history[today].skipReasons || { blacklist: 0, location: 0, salary: 0, experience: 0, senior: 0, company: 0, easy_apply: 0, unrecognized: 0 };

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
      const data = await chrome.storage.local.get(['autoApplySession']);
      const session = data?.autoApplySession;
      if (!session || !session.isRunning) {
        return { isAllowed: false, reason: 'session_not_running' };
      }

      const senderUrl = sender?.tab?.url || '';
      if (isApplyWizardOrAuthUrl(senderUrl)) {
        return { isAllowed: false, reason: 'application_page' };
      }

      const senderTabId = sender?.tab?.id;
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

      if (sender.tab?.active) {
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
      await handleSessionCompletedInternal(request.summary);
      return { status: 'ok' };
    })
      .then(res => sendResponse(res))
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

  // Date posted filter: 'fromage=1' for Last 24 hours, sorted by date (newest first)
  let searchUrl = `https://in.indeed.com/jobs?q=${query}&l=${loc}&fromage=1&sort=date`;

  // 1. Find target tab: prioritize currently active tab if on Indeed, then any existing Indeed tab
  const activeTabs = await chrome.tabs.query({ active: true, currentWindow: true });
  let targetTab = null;
  if (activeTabs.length > 0 && activeTabs[0].url && activeTabs[0].url.includes('indeed.com')) {
    targetTab = activeTabs[0];
  } else {
    const existingTabs = await chrome.tabs.query({ url: ['https://*.indeed.com/*', 'https://indeed.com/*'] });
    if (existingTabs.length > 0) {
      targetTab = existingTabs[0];
    }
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
    skipReasons: { blacklist: 0, location: 0, salary: 0, experience: 0, senior: 0, company: 0, easy_apply: 0, unrecognized: 0 },
    processedJks: []
  };

  const today = getLocalDateKey();
  const history = data.analyticsHistory || {};
  if (!history[today]) {
    history[today] = {
      date: today,
      scanned: 0,
      applied: 0,
      saved: 0,
      skipped: 0,
      sessions: 0,
      skipReasons: { blacklist: 0, location: 0, salary: 0, experience: 0, senior: 0, company: 0, easy_apply: 0, unrecognized: 0 },
      lastUpdated: Date.now()
    };
  }
  history[today].sessions = (history[today].sessions || 0) + 1;
  history[today].lastUpdated = Date.now();

  await enqueueStorageOp(async () => {
    await chrome.storage.local.set({
      autoApplySession: session,
      sessionLogs: [],
      analyticsHistory: history,
      pendingApply: null
    });
  });

  await appendSessionLog(`🚀 Auto-Apply session started for "${rawQuery}" in "${settings.targetLocation || 'India'}" (Filter: Last 24 Hours)`, 'info');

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
  await enqueueStorageOp(async () => {
    const data = await chrome.storage.local.get(['autoApplySession', 'sessionHistory']);
    const session = data.autoApplySession || {};
    session.isRunning = false;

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
      await chrome.storage.local.set({ autoApplySession: session, sessionHistory, pendingApply: null });
    } else {
      await chrome.storage.local.set({ autoApplySession: session, pendingApply: null });
    }
  });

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
    if (pending && ((applyId && pending.id === applyId) || (job.jk && pending.job?.jk === job.jk))) {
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
    const loc = encodeURIComponent(session.settings?.targetLocation || 'Bangalore, Karnataka');
    const searchUrl = `https://in.indeed.com/jobs?q=${query}&l=${loc}&fromage=1&sort=date`;

    await appendSessionLog(`🔄 Multi-Role Queue: Advancing to next role [${nextIndex + 1}/${queue.length}]: "${nextQuery}"...`, 'info');
    await chrome.storage.local.set({ autoApplySession: session });

    let navigated = false;
    if (session.tabId) {
      try {
        await chrome.tabs.update(session.tabId, { url: searchUrl, active: true });
        navigated = true;
      } catch (err) {
        console.warn('[Background] Failed to update session tab:', err);
      }
    }

    if (!navigated) {
      try {
        const newTab = await chrome.tabs.create({ url: searchUrl, active: true });
        session.tabId = newTab.id;
        await chrome.storage.local.set({ autoApplySession: session });
        navigated = true;
      } catch (err) {
        console.error('[Background] Failed to create new tab for next role:', err);
      }
    }

    return { advanced: true, query: nextQuery };
  }

  // All queries in queue finished!
  await handleSessionCompleted(summary || session.stats);
  return { completed: true };
}

// Session complete handler (internal, called inside enqueueStorageOp or via handleSessionCompleted)
async function handleSessionCompletedInternal(summary = {}) {
  const data = await chrome.storage.local.get(['autoApplySession', 'sessionHistory']);
  const session = data.autoApplySession || {};
  session.isRunning = false;

  const finalStats = {
    scanned: Math.max(session.stats?.scanned || 0, summary.scanned || 0),
    applied: Math.max(session.stats?.applied || 0, summary.applied || 0),
    saved: Math.max(session.stats?.saved || 0, summary.saved || 0),
    skipped: Math.max(session.stats?.skipped || 0, summary.skipped || 0)
  };
  session.stats = finalStats;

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
      stats: { ...finalStats },
      skipReasons: { ...(session.skipReasons || {}) },
      status: 'completed'
    });
    if (sessionHistory.length > 100) sessionHistory.pop();
    await chrome.storage.local.set({ autoApplySession: session, sessionHistory, pendingApply: null });
  } else {
    await chrome.storage.local.set({ autoApplySession: session, pendingApply: null });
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
}

function handleSessionCompleted(summary = {}) {
  return enqueueStorageOp(() => handleSessionCompletedInternal(summary));
}

// Track crawler-spawned application tabs (e.g., smartapply.indeed.com opening in target="_blank")
if (chrome.tabs) {
  chrome.tabs.onCreated.addListener((tab) => {
    enqueueStorageOp(async () => {
      const data = await chrome.storage.local.get(['pendingApply']);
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
      const data = await chrome.storage.local.get(['pendingApply']);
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
            autoApplySession: { isRunning: false, stats: { scanned: 0, applied: 0, saved: 0, skipped: 0 }, skipReasons: { blacklist: 0, location: 0, salary: 0, experience: 0, senior: 0, company: 0, easy_apply: 0, unrecognized: 0 } },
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
