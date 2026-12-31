/**
 * Indeed Auto-Applier - Autonomous Form Filler Engine (v1.1.6)
 * Autonomous multi-step form completion, checkbox & shift group selection,
 * smart radio answering, CV/resume auto-selection and auto-advance,
 * custom dropdown handling, interactive auto-learning,
 * ironclad anti-overwrite protection for user-edited/date fields, and submit monitor.
 */

(function() {
  let hasNotifiedCaptcha = false;
  let hasNotifiedAuth = false;
  let hasReportedApplication = false;
  let hasReportedStuck = false;
  let activeProfile = null;
  let isObserverActive = false;
  let currentJobTitle = 'Unknown Role';
  let currentCompany = 'Unknown Company';
  let lastSubmitClickAt = 0;
  let lastUserActivityAt = Date.now();
  let lastReportedProgressKey = '';
  let lastObservedSessionKey = '';
  let lastObservedTitle = '';
  let lastTopLevelSettings = null;
  let lastActiveCalendarEl = null;
  let consecutiveStuckPolls = 0;
  let postSubmitWatchTimer = null;
  const originalDocumentTitle = document.title || 'Indeed Job Application';

  function resetApplicationStateIfChanged(sessionKey, title, company) {
    if (!sessionKey) return;
    const isRealTitle = Boolean(title && title !== 'Unknown Role');
    const isRealCompany = Boolean(company && company !== 'Unknown Company');
    const sessionChanged = Boolean(lastObservedSessionKey && lastObservedSessionKey !== sessionKey);
    const titleChanged = Boolean(lastObservedTitle && lastObservedTitle !== 'Unknown Role' && isRealTitle && lastObservedTitle !== title);
    if (sessionChanged || titleChanged) {
      hasReportedApplication = false;
      hasReportedStuck = false;
      hasNotifiedAuth = false;
      lastReportedProgressKey = '';
      if (sessionChanged) {
        currentJobTitle = isRealTitle ? title : 'Unknown Role';
        currentCompany = isRealCompany ? company : 'Unknown Company';
      }
      consecutiveStuckPolls = 0;
    }
    lastObservedSessionKey = sessionKey;
    lastObservedTitle = isRealTitle ? title : (sessionChanged ? 'Unknown Role' : (lastObservedTitle || 'Unknown Role'));
  }

  function getApplySessionKey() {
    try {
      const url = new URL(window.location.href);
      return (
        url.searchParams.get('indeedApplyableJobId') ||
        url.searchParams.get('jk') ||
        url.searchParams.get('vjk') ||
        url.pathname.replace(/\/(resume|questions|contact-info|review|post-apply|confirmation).*$/i, '') ||
        'default'
      );
    } catch (_) {
      return 'default';
    }
  }

  function isApplyWizardUrl() {
    return Boolean(window.SpeedFillMatcher?.isApplyWizardUrl?.(window.location.href));
  }

  function isAuthOrLoginPage() {
    const href = (window.location.href || '').toLowerCase();
    if (href.includes('secure.indeed.com')) return true;
    if (document.querySelector('input[type="password"]')) return true;
    const text = (document.body?.innerText || '').toLowerCase();
    return text.includes('create an account or sign in') || text.includes('ready to take the next step');
  }

  function isApplyPageContext(container) {
    if (isApplyWizardUrl()) return true;
    if (!container || container === document || container === document.body) {
      return Boolean(document.querySelector('[data-testid="ia-container"], #ia-container, [data-testid="ia-SuccessView"], .ia-SuccessView, [data-testid="ia-Confirmation"], .ia-Confirmation'));
    }
    if (container.matches) {
      return container.matches('[data-testid="ia-container"], #ia-container, [data-testid="ia-modal"], [data-testid="ia-JobApplication"], [data-testid*="smartapply"], .ia-BasePage, .ia-Container, .ia-SuccessView, .ia-Confirmation, .ia-Questions, form[action*="apply"]') ||
        Boolean(container.querySelector('.ia-Questions-item, [data-testid^="ia-"], [data-testid="ia-SuccessView"], [data-testid="ia-Confirmation"], form[action*="apply"]'));
    }
    return false;
  }

  function sendRuntimeMessageSafe(payload) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(payload, (resp) => {
          if (chrome.runtime.lastError) resolve(null);
          else resolve(resp || null);
        });
      } catch (_) {
        resolve(null);
      }
    });
  }

  function mergeProfileWithSettings(rawProfile, topLevelSettings) {
    if (!rawProfile) return null;
    const base = rawProfile.autoApplierSettings || {};
    const merged = { ...rawProfile };
    if (topLevelSettings && typeof topLevelSettings === 'object') {
      merged.autoApplierSettings = Object.assign({}, base, topLevelSettings);
    } else {
      merged.autoApplierSettings = Object.assign({}, base);
    }
    return merged;
  }

  function loadProfile(callback) {
    chrome.storage.local.get(['userProfile', 'autoApplierSettings'], (res) => {
      if (res && Object.prototype.hasOwnProperty.call(res, 'autoApplierSettings')) {
        lastTopLevelSettings = res.autoApplierSettings || null;
      }
      activeProfile = mergeProfileWithSettings(res?.userProfile || null, lastTopLevelSettings);
      if (callback) callback(activeProfile);
    });
  }

  chrome.storage.onChanged.addListener((changes, namespace) => {
    if (namespace === 'local') {
      if (changes.autoApplierSettings) {
        lastTopLevelSettings = changes.autoApplierSettings.newValue || null;
        if (activeProfile) {
          activeProfile = mergeProfileWithSettings(activeProfile, lastTopLevelSettings);
        }
      }
      if (changes.userProfile) {
        activeProfile = mergeProfileWithSettings(changes.userProfile.newValue || null, lastTopLevelSettings);
      }
    }
  });

  // Trigger realistic synthetic click for React & standard buttons
  function triggerClick(el) {
    if (!el) return;
    try {
      el.focus();
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
      el.click();
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } catch (e) {
      el.click();
    }
  }

  // Synthesize pleasant two-tone chime via Web Audio API (offline, zero assets)
  function playAudioChime() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(587.33, ctx.currentTime); // D5
      osc.frequency.setValueAtTime(880, ctx.currentTime + 0.15); // A5
      gain.gain.setValueAtTime(0.2, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.4);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.4);
    } catch (_) {}
  }

  // Extract job details early from application header or document title before "Review" step hides them
  function extractJobDetailsEarly(containerArg) {
    const applyKey = getApplySessionKey();
    try {
      const cachedRaw = sessionStorage.getItem('ia_speedfill_job_meta');
      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw);
        if (cached && cached.applyKey === applyKey && (Date.now() - cached.ts) < 600000) {
          if (currentJobTitle === 'Unknown Role' && cached.title && cached.title !== 'Unknown Role') {
            currentJobTitle = cached.title;
          }
          if (currentCompany === 'Unknown Company' && cached.company && cached.company !== 'Unknown Company') {
            currentCompany = cached.company;
          }
        }
      }
    } catch (_) {}

    const appContainer = containerArg || window.SpeedFillMatcher?.getAppContainer();
    const scope = appContainer || document;

    const ignoredHeadings = [
      'review', 'add a resume', 'upload a resume', 'contact information',
      'answer these questions', 'questions from', 'supporting documents',
      'application submitted', 'your application has been submitted',
      'ready to take the next step', 'create an account', 'sign in',
      'employer questions', 'work experience'
    ];

    const titleEl = scope.querySelector('.ia-JobHeader-title, [data-testid="ia-JobHeader-title"], [data-testid="job-title"], [class*="JobHeader"] h1, [class*="JobHeader"] h2, [class*="jobTitle"], h1, h2');
    const companyEl = scope.querySelector('.ia-JobHeader-company, [data-testid="ia-JobHeader-company"], [data-testid="company-name"], [class*="companyName"]');

    if (titleEl && titleEl.textContent) {
      const txt = titleEl.textContent.trim();
      const lower = txt.toLowerCase();
      if (!ignoredHeadings.some(h => lower.includes(h)) && txt.length > 2) {
        currentJobTitle = txt;
      }
    }

    if (companyEl && companyEl.textContent) {
      const txt = companyEl.textContent.trim();
      if (txt.length > 1) {
        currentCompany = txt;
      }
    }

    if (currentJobTitle === 'Unknown Role' || currentCompany === 'Unknown Company') {
      const pageTitle = document.title || '';
      let parsedTitle = pageTitle
        .replace(/\s*-\s*Indeed(?:\.com|\s+India|\s+Apply)?\s*$/i, '')
        .replace(/^Apply(?:\s+for|\s+to)?\s*[:\-]?\s*/i, '')
        .trim();

      if (parsedTitle.includes(' at ')) {
        const parts = parsedTitle.split(' at ');
        if (currentCompany === 'Unknown Company') currentCompany = parts.pop().trim();
        if (currentJobTitle === 'Unknown Role') currentJobTitle = parts.join(' at ').trim();
      } else if (parsedTitle.includes(' - ')) {
        const parts = parsedTitle.split(' - ');
        if (currentCompany === 'Unknown Company') currentCompany = parts.pop().trim();
        if (currentJobTitle === 'Unknown Role') currentJobTitle = parts.join(' - ').trim();
      } else if (parsedTitle && !parsedTitle.toLowerCase().includes('job search') && !ignoredHeadings.some(h => parsedTitle.toLowerCase().includes(h))) {
        if (currentJobTitle === 'Unknown Role') currentJobTitle = parsedTitle;
      }
    }

    try {
      if (currentJobTitle !== 'Unknown Role' || currentCompany !== 'Unknown Company') {
        sessionStorage.setItem('ia_speedfill_job_meta', JSON.stringify({
          applyKey,
          title: currentJobTitle,
          company: currentCompany,
          ts: Date.now()
        }));
      }
    } catch (_) {}
  }

  // Detect whether an input is a date picker field (boundary-safe to avoid candidate/update/validate)
  function isDateField(el) {
    if (!el) return false;
    if (el.type === 'date') return true;
    const dateTokenRe = /(?:\bdate\b|datepicker|date[-_]?(?:of|picker|input|field|value|birth|start)|calendar)/i;

    const id = (el.id || '').toLowerCase();
    const name = (el.name || '').toLowerCase();
    const placeholder = (el.placeholder || '').toLowerCase();
    const cls = (el.className || '').toString().toLowerCase();
    const ariaLabel = (el.getAttribute?.('aria-label') || '').toLowerCase();

    if (placeholder.includes('yyyy') || placeholder.includes('dd/mm') || placeholder.includes('mm/dd') || placeholder.includes('select date')) return true;
    if (dateTokenRe.test(placeholder) || dateTokenRe.test(id) || dateTokenRe.test(name) || dateTokenRe.test(cls) || dateTokenRe.test(ariaLabel)) return true;

    const parent = el.closest?.('.ia-Questions-item, [class*="FormGroup"], div[class*="Question"]') || el.parentElement;
    if (parent && parent.querySelector) {
      const hasCalBtn = Array.from(parent.querySelectorAll('button, [class*="calendar" i], [data-testid*="calendar" i], svg[class*="calendar" i]')).some(node => {
        const al = (node.getAttribute?.('aria-label') || '').toLowerCase();
        const nc = (node.className || '').toString().toLowerCase();
        const tid = (node.getAttribute?.('data-testid') || '').toLowerCase();
        return /calendar|datepicker|\bdate\b/i.test(`${al} ${nc} ${tid}`);
      });
      if (hasCalBtn) return true;
      if (el.getAttribute?.('aria-haspopup') === 'dialog' && /date|calendar|available|start/i.test(parent.textContent || '')) return true;
      const header = parent.querySelector('legend, h1, h2, h3, h4, label, [class*="label"], [class*="title"], p');
      if (header) {
        const txt = (header.textContent || '').toLowerCase();
        if ((txt.includes('when are you available') || txt.includes('start date') || txt.includes('earliest date')) && parent.querySelector('button, svg')) {
          return true;
        }
      }
    }
    return false;
  }

  // Convert explicit date strings OR relative notice periods (e.g. "Immediate to 15 Days") into formatted dates
  function getValidDateForInput(input, preferredValue) {
    const now = new Date();
    let targetDate = null;

    const rawStr = String(preferredValue || '').trim();
    const valStr = rawStr.toLowerCase();

    const formatOut = (d) => {
      const yyyy = d.getFullYear();
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      const placeholder = (input?.placeholder || '').toLowerCase();
      if (placeholder.includes('yyyy-mm-dd') || input?.type === 'date') return `${yyyy}-${mm}-${dd}`;
      if (placeholder.includes('mm/dd') || placeholder.includes('mm-dd')) return `${mm}/${dd}/${yyyy}`;
      return `${dd}/${mm}/${yyyy}`;
    };

    const isoMatch = rawStr.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (isoMatch) {
      const d = new Date(parseInt(isoMatch[1], 10), parseInt(isoMatch[2], 10) - 1, parseInt(isoMatch[3], 10));
      if (!isNaN(d.getTime())) return formatOut(d);
    }

    const slashMatch = rawStr.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
    if (slashMatch) {
      const a = parseInt(slashMatch[1], 10);
      const b = parseInt(slashMatch[2], 10);
      const y = parseInt(slashMatch[3], 10);
      const placeholder = (input?.placeholder || '').toLowerCase();
      const isMDY = placeholder.includes('mm/dd') || placeholder.includes('mm-dd') || (b > 12 && a <= 12);
      const d = isMDY ? new Date(y, a - 1, b) : new Date(y, b - 1, a);
      if (!isNaN(d.getTime())) return formatOut(d);
    }

    if (/[a-z]{3,}/i.test(rawStr) && /\d{4}/.test(rawStr)) {
      const parsedTs = Date.parse(rawStr);
      if (Number.isFinite(parsedTs)) return formatOut(new Date(parsedTs));
    }

    if (!rawStr) {
      return formatOut(now);
    }
    if (/\b(?:immediate(?:ly)?|available\s+now|0\s*days?|now)\b/i.test(valStr)) {
      targetDate = now;
    } else {
      const unitMatch = valStr.match(/\b(\d+)\s*(months?|mos?|weeks?|wks?|days?)\b/i);
      if (unitMatch) {
        const amount = parseInt(unitMatch[1], 10);
        const unit = unitMatch[2].toLowerCase();
        let days = amount;
        if (unit.startsWith('month') || unit.startsWith('mo')) days = amount * 30;
        else if (unit.startsWith('week') || unit.startsWith('wk')) days = amount * 7;
        if (days >= 0 && days <= 365) {
          targetDate = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
        }
      }
    }

    // Do not corrupt unrelated values (e.g. "2022" graduation year) into today's date
    if (!targetDate) return null;
    return formatOut(targetDate);
  }

  function setSelectValue(selectEl, value) {
    if (!selectEl || !value) return false;
    if (selectEl.disabled) return false;

    const targetVal = String(value).toLowerCase().trim();
    if (!targetVal) return false;

    let matchedOption = null;

    for (const option of selectEl.options) {
      const optText = (option.textContent || '').toLowerCase().trim();
      const optVal = (option.value || '').toLowerCase().trim();
      if (!optText && !optVal) continue;
      if (optVal === '' && optText.includes('select')) continue;

      if ((optText && optText === targetVal) || (optVal && optVal === targetVal) ||
          (optText && optText.includes(targetVal)) || (optVal && optVal.includes(targetVal))) {
        matchedOption = option;
        break;
      }
    }

    if (!matchedOption) {
      const tokens = targetVal.split(/\s+/).filter(t => t.length > 2);
      for (const option of selectEl.options) {
        const optText = (option.textContent || '').toLowerCase().trim();
        if (tokens.some(t => optText.includes(t))) {
          matchedOption = option;
          break;
        }
      }
    }

    if (!matchedOption && window.SpeedFillMatcher?.normalizeDegreeCategory) {
      const cat = window.SpeedFillMatcher.normalizeDegreeCategory(targetVal);
      if (cat) {
        for (const option of selectEl.options) {
          const optText = (option.textContent || '').toLowerCase().trim();
          if (window.SpeedFillMatcher.normalizeDegreeCategory(optText) === cat) {
            matchedOption = option;
            break;
          }
        }
      }
    }

    if (matchedOption) {
      if (selectEl.value === matchedOption.value) return false;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set;
      if (setter) setter.call(selectEl, matchedOption.value);
      else selectEl.value = matchedOption.value;

      selectEl.dispatchEvent(new Event('input', { bubbles: true }));
      selectEl.dispatchEvent(new Event('change', { bubbles: true }));
      selectEl.dispatchEvent(new Event('blur', { bubbles: true }));
      return true;
    }
    return false;
  }

  function getRadioLabelText(radioEl, container) {
    if (radioEl.id) {
      const lbl = container.querySelector(`label[for="${CSS.escape(radioEl.id)}"]`);
      if (lbl && lbl.textContent) return lbl.textContent.toLowerCase().trim();
    }
    const parentLbl = radioEl.closest('label');
    if (parentLbl && parentLbl.textContent) return parentLbl.textContent.toLowerCase().trim();
    return (radioEl.value || '').toLowerCase().trim();
  }

  function handleRadioGroups(container, profile) {
    const prof = profile || activeProfile;
    if (!container || !prof) return 0;
    let count = 0;
    const userCity = (prof.personal?.city || '').toLowerCase().trim();

    const groups = container.querySelectorAll('fieldset, [role="radiogroup"], .ia-Questions-item, div[class*="Question"]');
    groups.forEach(group => {
      if (window.SpeedFillMatcher?.isInsideExcludedContainer(group)) return;

      const radios = Array.from(group.querySelectorAll('input[type="radio"]'));
      if (radios.length === 0 || radios.some(r => r.checked)) return;

      let questionText = '';
      const header = group.querySelector('legend, [class*="question" i]:not([class*="error" i]), h1, h2, h3, h4, [class*="label" i]:not([class*="error" i]), [class*="title" i]');
      if (header && !window.SpeedFillMatcher?.isErrorOrAlertElement?.(header)) {
        questionText = header.textContent.toLowerCase().trim();
      }

      let targetRadio = null;

      // 1. Screening QA Bank keywords FIRST (so explicit user rules for relocate/commute/etc. override defaults)
      if (prof.screening && Array.isArray(prof.screening)) {
        for (const item of prof.screening) {
          if (!item.keywords || !item.answer) continue;
          if (matchesScreeningRule(questionText, item.keywords)) {
            const ansLower = item.answer.toLowerCase().trim();
            targetRadio = radios.find(r => getRadioLabelText(r, group).trim() === ansLower);
            if (!targetRadio && ansLower.length >= 2) {
              const ansRe = new RegExp(`(?<![a-z0-9_])${escapeRegexChar(ansLower)}(?![a-z0-9_])`, 'i');
              targetRadio = radios.find(r => {
                const txt = getRadioLabelText(r, group).trim();
                return txt && ansRe.test(txt);
              });
            }
            if (targetRadio) break;
          }
        }
      }

      // 2. City / Location (compare primary city name and aliases, not full "City, State" string)
      if (!targetRadio && (questionText.includes('located in') || questionText.includes('live in') || questionText.includes('based in'))) {
        const primaryCity = userCity ? userCity.split(',')[0].trim() : '';
        const cityAliases = primaryCity ? [primaryCity] : [];
        if (primaryCity === 'bangalore' || primaryCity === 'bengaluru') cityAliases.push('bangalore', 'bengaluru');
        if (['delhi', 'ncr', 'gurgaon', 'gurugram', 'noida'].includes(primaryCity)) {
          cityAliases.push('delhi', 'ncr', 'gurgaon', 'gurugram', 'noida');
        }
        const matchesCity = cityAliases.some(alias => alias && questionText.includes(alias));
        targetRadio = radios.find(r => {
          const txt = getRadioLabelText(r, group);
          if (!txt) return false;
          return matchesCity ? /\byes\b/.test(txt) : /\bno\b/.test(txt);
        });
      }

      // 3. Commute / Relocate fallback (avoid selecting negated options like "No, I cannot relocate")
      if (!targetRadio && window.SpeedFillMatcher?.isOfficeOrCommuteQuestion(questionText)) {
        targetRadio = radios.find(r => {
          const txt = getRadioLabelText(r, group);
          if (!txt || /\b(?:no|not|cannot|can'?t|unable|unwilling)\b/i.test(txt)) return false;
          return /\byes\b/i.test(txt) || txt.includes('relocate') || txt.includes('commute');
        });
      }

      // 4. Default yes / no fallback for eligibility
      if (!targetRadio) {
        if (questionText.includes('authorized') || questionText.includes('eligible') || questionText.includes('background check') || questionText.includes('18 years')) {
          targetRadio = radios.find(r => /\byes\b/.test(getRadioLabelText(r, group)));
        }
      }

      if (targetRadio) {
        if (window.SpeedFillMatcher?.setNativeCheckboxRadio) {
          window.SpeedFillMatcher.setNativeCheckboxRadio(targetRadio, true);
        } else {
          targetRadio.click();
        }
        count++;
      }
    });

    return count;
  }

  function getCheckboxLabelText(cbEl, groupContainer) {
    if (!cbEl) return '';
    let texts = [];
    if (cbEl.id) {
      const lbl = groupContainer.querySelector(`label[for="${CSS.escape(cbEl.id)}"]`);
      if (lbl && lbl.textContent) texts.push(lbl.textContent);
    }
    const parentLbl = cbEl.closest('label');
    if (parentLbl && parentLbl.textContent) texts.push(parentLbl.textContent);
    if (cbEl.getAttribute('aria-label')) texts.push(cbEl.getAttribute('aria-label'));
    if (cbEl.value && cbEl.value !== 'on') texts.push(cbEl.value);
    if (cbEl.nextElementSibling && cbEl.nextElementSibling.textContent) texts.push(cbEl.nextElementSibling.textContent);

    return texts.join(' ').toLowerCase().replace(/\s+/g, ' ').trim();
  }

  function handleCheckboxGroups(container, profile) {
    const prof = profile || activeProfile;
    if (!container || !prof) return 0;
    let count = 0;

    const groups = container.querySelectorAll('fieldset, [role="group"], .ia-Questions-item, div[class*="Question"], div[class*="FormGroup"]');
    const processedCheckboxes = new Set();

    groups.forEach(group => {
      if (window.SpeedFillMatcher?.isInsideExcludedContainer(group)) return;

      const checkboxes = Array.from(group.querySelectorAll('input[type="checkbox"]'));
      if (checkboxes.length === 0) return;

      checkboxes.forEach(cb => processedCheckboxes.add(cb));

      // If user is focused on or has edited any checkbox in this group, skip
      if (checkboxes.some(cb => document.activeElement === cb || cb.dataset.speedfillUserEdited === 'true')) return;

      // If any checkbox is ALREADY checked in this group, question is answered
      if (checkboxes.some(cb => cb.checked)) return;

      let questionText = '';
      const header = group.querySelector('legend, label, [class*="label" i]:not([class*="error" i]), [class*="title" i], [class*="header" i], [class*="question" i], h1, h2, h3, h4');
      if (header && !window.SpeedFillMatcher?.isErrorOrAlertElement?.(header)) {
        questionText = header.textContent.toLowerCase().trim();
      }

      // 1. Shift Availability / Schedule Questions (respect blacklisted shifts like "night shift")
      const hasExplicitBlacklist = prof?.autoApplierSettings?.blacklistKeywords !== undefined && prof?.autoApplierSettings?.blacklistKeywords !== null;
      const blacklistStr = hasExplicitBlacklist
        ? String(prof.autoApplierSettings.blacklistKeywords).toLowerCase()
        : 'intern, unpaid, bpo, telecaller, faculty, teaching, night shift';
      const blocksNightShift = /\bnight[\s-]*shifts?\b/.test(blacklistStr);
      const isBlacklistedShiftLabel = (lbl) => blocksNightShift && /\b(?:night|overnight|graveyard)\b/.test(lbl);

      const isShiftQuestion = questionText.includes('shift') || questionText.includes('schedule') ||
                              questionText.includes('availability') || questionText.includes('hours') ||
                              checkboxes.some(cb => getCheckboxLabelText(cb, group).includes('shift'));

      if (isShiftQuestion) {
        let matchedShift = false;
        if (prof.screening && Array.isArray(prof.screening)) {
          for (const item of prof.screening) {
            if (!item.keywords || !item.answer) continue;
            if (matchesScreeningRule(questionText, item.keywords)) {
              const ansLower = item.answer.toLowerCase().trim();
              const isNegatedAns = /\b(?:no|not|cannot|can'?t|never|unable|unwilling)\b/i.test(ansLower);
              const checkAllFlexible = !isNegatedAns && (/\b(?:any|all|flexible)\b/.test(ansLower) || (checkboxes.length === 1 && /\byes\b/.test(ansLower)));
              checkboxes.forEach(cb => {
                const label = getCheckboxLabelText(cb, group);
                if (!label || isBlacklistedShiftLabel(label)) return;
                const labelRe = label.length >= 2 ? new RegExp(`(?<![a-z0-9_])${escapeRegexChar(label)}(?![a-z0-9_])`, 'i') : null;
                const ansRe = ansLower.length >= 2 ? new RegExp(`(?<![a-z0-9_])${escapeRegexChar(ansLower)}(?![a-z0-9_])`, 'i') : null;
                if (checkAllFlexible || (!isNegatedAns && (label === ansLower || (labelRe && labelRe.test(ansLower)) || (ansRe && ansRe.test(label))))) {
                  if (window.SpeedFillMatcher?.setNativeCheckboxRadio) {
                    window.SpeedFillMatcher.setNativeCheckboxRadio(cb, true);
                  } else {
                    cb.click();
                  }
                  count++;
                  matchedShift = true;
                }
              });
              if (matchedShift) break;
            }
          }
        }

        if (!matchedShift) {
          checkboxes.forEach(cb => {
            const label = getCheckboxLabelText(cb, group);
            if (!label || isBlacklistedShiftLabel(label)) return;
            if (label.includes('day') || label.includes('morning') || label.includes('general') || label.includes('flexible') || label.includes('rotating') || checkboxes.length === 1) {
              if (window.SpeedFillMatcher?.setNativeCheckboxRadio) {
                window.SpeedFillMatcher.setNativeCheckboxRadio(cb, true);
              } else {
                cb.click();
              }
              count++;
              matchedShift = true;
            }
          });

          if (!matchedShift && checkboxes.length > 0) {
            const safeCb = checkboxes.find(cb => !isBlacklistedShiftLabel(getCheckboxLabelText(cb, group)));
            if (safeCb) {
              if (window.SpeedFillMatcher?.setNativeCheckboxRadio) {
                window.SpeedFillMatcher.setNativeCheckboxRadio(safeCb, true);
              } else {
                safeCb.click();
              }
              count++;
            }
          }
        }
        return;
      }

      // 2. Agreements, Declarations, Consents, Terms (never auto-check opt-outs, marketing, or do-not-contact boxes)
      const isOptOutOrMarketing = (txt) => /\b(?:do\s+not|don'?t|opt[\s-]?out|unsubscribe|marketing|promotional|newsletter|sms|text\s+message|whatsapp|contact\s+my\s+current\s+employer|not\s+to\s+be\s+contacted)\b/i.test(txt);
      const isAgreement = questionText.includes('agree') || questionText.includes('acknowledge') ||
                          questionText.includes('consent') || questionText.includes('certif') ||
                          questionText.includes('confirm') || questionText.includes('declaration') ||
                          checkboxes.some(cb => {
                            const l = getCheckboxLabelText(cb, group);
                            return l.includes('agree') || l.includes('acknowledge') || l.includes('certif') || l.includes('consent') || l.includes('confirm');
                          });

      if (isAgreement) {
        checkboxes.forEach(cb => {
          const l = getCheckboxLabelText(cb, group);
          if (isOptOutOrMarketing(l) || isOptOutOrMarketing(questionText)) return;
          if (window.SpeedFillMatcher?.setNativeCheckboxRadio) {
            window.SpeedFillMatcher.setNativeCheckboxRadio(cb, true);
          } else {
            cb.click();
          }
          count++;
        });
        return;
      }

      // 3. Screening QA Bank keywords (boundary-safe + multi-word token overlap; never blindly check all checkboxes on generic "yes")
      if (prof.screening && Array.isArray(prof.screening)) {
        let matched = false;
        for (const item of prof.screening) {
          if (!item.keywords || !item.answer) continue;
          if (matchesScreeningRule(questionText, item.keywords)) {
            const ansLower = item.answer.toLowerCase().trim();
            const singleYes = checkboxes.length === 1 && /\byes\b/.test(ansLower);
            checkboxes.forEach(cb => {
              const label = getCheckboxLabelText(cb, group);
              if (!label || isOptOutOrMarketing(label)) return;
              if (singleYes || (ansLower.length >= 2 && (ansLower.includes(label) || label.includes(ansLower)))) {
                if (window.SpeedFillMatcher?.setNativeCheckboxRadio) {
                  window.SpeedFillMatcher.setNativeCheckboxRadio(cb, true);
                } else {
                  cb.click();
                }
                count++;
                matched = true;
              }
            });
            if (matched) break;
          }
        }
        if (matched) return;
      }

      // 4. Fallback for required checkbox group if error is visible (never auto-check opt-outs, marketing, or blacklisted shifts)
      const groupText = (group.textContent || '').toLowerCase();
      const hasError = groupText.includes('choose an option') || groupText.includes('to continue') || group.querySelector('[class*="error" i], [role="alert" i]');
      if (hasError && !checkboxes.some(cb => cb.checked) && checkboxes.length > 0 && !isOptOutOrMarketing(questionText)) {
        const safeCb = checkboxes.find(cb => {
          const lbl = getCheckboxLabelText(cb, group);
          return !isOptOutOrMarketing(lbl) && !isBlacklistedShiftLabel(lbl);
        });
        if (safeCb) {
          if (window.SpeedFillMatcher?.setNativeCheckboxRadio) {
            window.SpeedFillMatcher.setNativeCheckboxRadio(safeCb, true);
          } else {
            safeCb.click();
          }
          count++;
        }
      }
    });

    // Also check standalone checkboxes not in groups
    const isStandaloneOptOut = (txt) => /\b(?:do\s+not|don'?t|opt[\s-]?out|unsubscribe|marketing|promotional|newsletter|sms|text\s+message|whatsapp|contact\s+my\s+current\s+employer|not\s+to\s+be\s+contacted)\b/i.test(txt);
    const standaloneCheckboxes = Array.from(container.querySelectorAll('input[type="checkbox"]'))
      .filter(cb => !processedCheckboxes.has(cb) && !cb.checked);

    standaloneCheckboxes.forEach(cb => {
      if (window.SpeedFillMatcher?.isInsideExcludedContainer(cb)) return;
      if (document.activeElement === cb || cb.dataset.speedfillUserEdited === 'true') return;

      const label = getCheckboxLabelText(cb, container);
      if (isStandaloneOptOut(label)) return;
      if (label.includes('agree') || label.includes('acknowledge') || label.includes('certif') || label.includes('consent') || label.includes('confirm') || label.includes('authorized')) {
        if (window.SpeedFillMatcher?.setNativeCheckboxRadio) {
          window.SpeedFillMatcher.setNativeCheckboxRadio(cb, true);
        } else {
          cb.click();
        }
        count++;
      }
    });

    return count;
  }

  /**
   * Handle "Add a resume" step:
   * 1. Detects selectable resume cards (PDF/Doc/Uploaded) and selects user's target resume.
   * 2. Detects embedded document preview with "CV options" toolbar (Indeed's modern UI).
   * 3. Confirms no Q&A questions are present on screen, then triggers auto-advance.
   */
  function handleResumeStep(containerArg) {
    const appContainer = containerArg || window.SpeedFillMatcher?.getAppContainer() || document.querySelector('[data-testid="ia-container"], #ia-container, div[role="dialog"]');
    if (!appContainer || !isApplyPageContext(appContainer)) return false;

    // 🚨 PHYSICAL GUARD: If there are radio buttons, checkboxes, text areas, or dropdowns, this is a Q&A page. Abort!
    const hasQAElements = appContainer.querySelector('input[type="radio"], input[type="checkbox"], textarea, select, .ia-Questions');
    if (hasQAElements) {
      return false;
    }

    const headings = Array.from(appContainer.querySelectorAll('h1, h2, h3, [class*="title"], [class*="heading"]'));
    const isResumeHeading = headings.some(h => {
      if (h.offsetWidth === 0 && h.offsetHeight === 0) return false;
      const t = (h.textContent || '').toLowerCase();
      return (t.includes('resume') || t.includes('cv') || t.includes('curriculum')) && !t.includes('review');
    });

    // Detect CV options button or document preview viewer (Indeed's newer embedded PDF resume screen)
    const hasCVOptions = !!appContainer.querySelector('button[aria-label*="cv" i], [class*="cv-options" i], [aria-label*="CV options" i], [data-testid*="cv-options" i]') ||
                         Array.from(appContainer.querySelectorAll('button, span, div')).some(el => (el.textContent || '').trim().toLowerCase() === 'cv options');
    const hasDocPreview = !!appContainer.querySelector('[class*="document-viewer" i], [class*="ResumeDocumentViewer" i], canvas[class*="pdf" i], embed[type="application/pdf"], iframe[src*="pdf"]');

    if (!isResumeHeading && !hasCVOptions && !hasDocPreview) {
      return false;
    }

    // Check for selectable resume cards
    const potentialCards = Array.from(appContainer.querySelectorAll('[data-testid*="resume"], [class*="ResumeCard"], [class*="resume-card"], [class*="resume-option"]'));
    const resumeCards = potentialCards.filter(card => {
      if (card.offsetWidth === 0 && card.offsetHeight === 0) return false;
      const txt = (card.textContent || '').toLowerCase();
      return txt.includes('.pdf') || txt.includes('.doc') || txt.includes('uploaded');
    });

    if (resumeCards.length > 0) {
      let targetCard = null;
      const prof = activeProfile;
      const targetName = (prof?.autoApplierSettings?.targetResumeName || prof?.work?.targetRole?.targetResumeName || '').toLowerCase().trim();
      if (targetName) {
        targetCard = resumeCards.find(card => (card.textContent || '').toLowerCase().includes(targetName));
      }
      if (!targetCard) {
        targetCard = resumeCards[0];
      }

      const isAlreadySelected = targetCard &&
        (targetCard.classList.contains('selected') ||
         targetCard.getAttribute('aria-checked') === 'true' ||
         targetCard.getAttribute('aria-selected') === 'true');

      if (targetCard && !isAlreadySelected) {
        console.log('[Indeed Auto-Applier] Auto-selecting resume card...');
        triggerClick(targetCard);
      }
    }

    // Auto-advance step since no unfilled questions exist on the resume step
    const autoAdvance = activeProfile?.autoApplierSettings?.autoAdvanceStep !== false;
    const delay = Math.max(400, activeProfile?.autoApplierSettings?.stepDelayMs || 600);

    if (autoAdvance) {
      if (!window._speedfillAdvanceTimer) {
        window._speedfillAdvanceTimer = setTimeout(() => {
          window._speedfillAdvanceTimer = null;
          console.log('[Indeed Auto-Applier] Auto-advancing past Resume step...');
          clickContinueButton(appContainer);
        }, delay);
      }
      return true;
    }

    return false;
  }

  /**
   * Check for empty/unfilled inputs that could not be matched with profile data
   */
  function checkUnmatchedUnfilledFields(containerArg) {
    const appContainer = containerArg || window.SpeedFillMatcher?.getAppContainer() || document.querySelector('[data-testid="ia-container"], #ia-container, div[role="dialog"]');
    if (!appContainer) return 0;

    let unmatchedCount = 0;

    // 🛡️ GLOBAL TYPING GUARD: Pause if user is actively typing in a text/select input (don't block on radio/checkbox focus)
    const activeEl = document.activeElement;
    const isTypingControl = activeEl && (
      activeEl.tagName === 'TEXTAREA' ||
      activeEl.tagName === 'SELECT' ||
      (activeEl.tagName === 'INPUT' && activeEl.type !== 'radio' && activeEl.type !== 'checkbox' && activeEl.type !== 'button' && activeEl.type !== 'submit')
    );
    if (isTypingControl && appContainer.contains(activeEl)) {
      unmatchedCount++;
    }

    const isFieldRequired = (el, wrapper) => {
      const container = wrapper || el?.closest?.('.ia-Questions-item, [class*="FormGroup"], fieldset, div[class*="Question"]') || null;
      const hasError = Boolean(
        container && (
          container.querySelector?.('[class*="error" i], [role="alert" i]') ||
          /\b(?:choose an option|to continue|answer this question|this field is required)\b/i.test(container.textContent || '')
        )
      );
      if (hasError) return true;
      if (el?.required || el?.getAttribute?.('aria-required') === 'true') return true;
      if (container?.hasAttribute?.('aria-required') && container.getAttribute('aria-required') === 'true') return true;
      if (container?.querySelector?.('[aria-required="true"]')) return true;
      const labelText = (el ? (window.SpeedFillMatcher?.getElementLabelText?.(el) || '') : '') + ' ' + (container?.querySelector?.('legend, label, [class*="label" i], [class*="title" i]')?.textContent || '');
      if (/\boptional\b/i.test(labelText)) return false;
      if (labelText.includes('*') || /\brequired\b/i.test(labelText)) return true;
      // If no explicit optional marker exists and element is inside an Indeed question item, treat conservatively as optional only if no required cue
      return false;
    };

    // 1. Standard Inputs (only block auto-advance on required empty fields)
    const inputs = appContainer.querySelectorAll('input[type="text"], input[type="email"], input[type="tel"], input[type="number"], input[type="url"], input[type="date"], input:not([type]), textarea, select');
    inputs.forEach(el => {
      if ((el.offsetWidth === 0 && el.offsetHeight === 0) || el.disabled || el.readOnly) return;
      if (window.SpeedFillMatcher?.isNonApplicationInput(el)) return;

      const isSelect = el.tagName.toLowerCase() === 'select';
      const valStr = el.value !== null && el.value !== undefined ? String(el.value) : '';
      const isValEmpty = isSelect ? (!el.value || el.value === '') : !valStr.trim();

      if (isValEmpty && isFieldRequired(el)) {
        unmatchedCount++;
        el.classList.add('speedfill-warning');
      } else {
        el.classList.remove('speedfill-warning');
      }
    });

    // 2. Custom React Dropdowns (Catches hidden native selects by checking visible button text)
    const customDropdowns = appContainer.querySelectorAll('button[aria-haspopup="listbox"], [role="combobox"]');
    customDropdowns.forEach(dropdown => {
      if (dropdown.offsetWidth === 0 && dropdown.offsetHeight === 0) return;
      const text = (dropdown.textContent || '').toLowerCase().trim();
      if ((text.includes('select ') || text === 'select' || text.includes('choose ')) && isFieldRequired(dropdown)) {
        unmatchedCount++;
        dropdown.classList.add('speedfill-warning');
      } else {
        dropdown.classList.remove('speedfill-warning');
      }
    });

    // 3. Radio Groups
    const radioContainers = appContainer.querySelectorAll('fieldset, [role="radiogroup"], .ia-Questions-item, div[class*="Question"]');
    radioContainers.forEach(container => {
      if (window.SpeedFillMatcher?.isInsideExcludedContainer(container)) return;

      const radios = Array.from(container.querySelectorAll('input[type="radio"]'));
      if (radios.length > 0) {
        if (radios.some(r => window.SpeedFillMatcher?.isNonApplicationInput(r))) return;

        if (!radios.some(r => r.checked) && (radios.some(r => r.required || r.getAttribute?.('aria-required') === 'true') || isFieldRequired(null, container))) {
          unmatchedCount++;
          container.classList.add('speedfill-warning');
        } else {
          container.classList.remove('speedfill-warning');
        }
      }
    });

    // 4. Checkbox Groups
    const checkboxContainers = appContainer.querySelectorAll('fieldset, [role="group"], .ia-Questions-item, div[class*="Question"]');
    checkboxContainers.forEach(group => {
      if (window.SpeedFillMatcher?.isInsideExcludedContainer(group)) return;

      const checkboxes = Array.from(group.querySelectorAll('input[type="checkbox"]'));
      if (checkboxes.length > 0) {
        if (checkboxes.some(c => window.SpeedFillMatcher?.isNonApplicationInput(c))) return;

        if (checkboxes.some(c => c.checked)) {
          group.classList.remove('speedfill-warning');
          return;
        }

        const groupText = (group.textContent || '').toLowerCase();
        const isOptExplicit = /\boptional\b/i.test(groupText) && !group.querySelector('[aria-required="true"]');
        const hasVisibleError = Array.from(group.querySelectorAll('[class*="error" i], [role="alert" i]'))
          .some(n => (n.offsetWidth > 0 || n.offsetHeight > 0) && (n.textContent || '').trim().length > 0 && !/\b(?:no[-_\s]?error|error[-_\s]?free)\b/i.test(n.className || ''));
        const hasRequiredCue = /\brequired\b/i.test(groupText.replace(/\b(?:not|no\s+\w+)\s+required\b/gi, ' '));
        const isRequired = !isOptExplicit && (
          group.getAttribute('aria-required') === 'true' ||
          Boolean(group.querySelector('[aria-required="true"]')) ||
          groupText.includes('*') ||
          hasRequiredCue ||
          groupText.includes('choose an option') ||
          groupText.includes('to continue') ||
          hasVisibleError
        );

        if (isRequired) {
          unmatchedCount++;
          group.classList.add('speedfill-warning');
        } else {
          group.classList.remove('speedfill-warning');
        }
      }
    });

    return unmatchedCount;
  }

  /**
   * Find and click "Continue", "Next", or "Review your application" button
   */
  function clickContinueButton(containerArg) {
    clearTimeout(window._speedfillAdvanceTimer);
    window._speedfillAdvanceTimer = null;
    const appContainer = containerArg || window.SpeedFillMatcher?.getAppContainer() || document.querySelector('[data-testid="ia-container"], #ia-container, div[role="dialog"]');
    if (!appContainer || !isApplyPageContext(appContainer)) return false;

    const buttons = Array.from(appContainer.querySelectorAll('button, a[role="button"], input[type="button"], input[type="submit"]'));
    const continueBtn = buttons.find(b => {
      if (b.offsetWidth === 0 && b.offsetHeight === 0) return false;
      const testId = (b.getAttribute('data-testid') || '').toLowerCase();
      const aria = (b.getAttribute('aria-label') || '').toLowerCase();
      const text = (b.textContent || b.value || '').toLowerCase().trim();
      const isDisabled = b.disabled || b.getAttribute('aria-disabled') === 'true' || b.classList.contains('disabled');

      if (testId.includes('submit') || aria.includes('submit') || text.includes('submit')) return false;

      return (
        testId.includes('continue') || aria.includes('continue') || text === 'continue' || text.includes('continue') ||
        testId.includes('review') || aria.includes('review') || text.includes('review your application') || text.includes('review application') ||
        testId.includes('next') || aria.includes('next') || text === 'next' || text.includes('next')
      ) && !isDisabled;
    });

    if (continueBtn) {
      autoLearnStepAnswers(appContainer, 'continue');
      console.log('[Indeed Auto-Applier] Clicking Continue/Next button:', continueBtn.textContent?.trim());
      triggerClick(continueBtn);
      return true;
    }
    return false;
  }

  /**
   * Find and click "Submit your application" button as soon as it becomes enabled
   */
  function clickSubmitButton(containerArg) {
    if (Date.now() - lastSubmitClickAt < 4000) return false;

    const appContainer = containerArg || window.SpeedFillMatcher?.getAppContainer();
    if (!isApplyPageContext(appContainer)) return false;
    const searchRoot = isApplyWizardUrl() ? document : appContainer;
    if (!searchRoot || typeof searchRoot.querySelectorAll !== 'function') return false;

    const buttons = Array.from(searchRoot.querySelectorAll('button, a[role="button"], input[type="submit"], div[role="button"]'));
    const submitBtn = buttons.find(b => {
      if (b.offsetWidth === 0 && b.offsetHeight === 0) return false;
      if (window.SpeedFillMatcher?.isInsideExcludedContainer?.(b)) return false;
      const testId = (b.getAttribute('data-testid') || '').toLowerCase();
      const aria = (b.getAttribute('aria-label') || '').toLowerCase();
      const text = (b.textContent || b.innerText || b.value || '').toLowerCase().trim();
      const isDisabled = b.disabled || b.getAttribute('aria-disabled') === 'true' || b.classList.contains('disabled');
      if (text.includes('feedback') || text.includes('report')) return false;

      return (
        testId.includes('submit') || aria.includes('submit') ||
        text === 'submit your application' || text === 'submit application' ||
        text.includes('submit your application') || text.includes('submit application')
      ) && !isDisabled;
    });

    if (submitBtn) {
      lastSubmitClickAt = Date.now();
      autoLearnStepAnswers(appContainer, 'submit');
      extractJobDetailsEarly(containerArg);
      console.log('[Indeed Auto-Applier] Auto-submitting application...');
      sendRuntimeMessageSafe({ action: 'APPLICATION_PROGRESS', status: 'submitting' });
      triggerClick(submitBtn);
      startPostSubmitWatcher();
      return true;
    }
    return false;
  }

  function startPostSubmitWatcher() {
    if (postSubmitWatchTimer) clearInterval(postSubmitWatchTimer);
    let checks = 0;
    postSubmitWatchTimer = setInterval(() => {
      checks++;
      const container = window.SpeedFillMatcher?.getAppContainer() || document.body;
      if (isApplicationSubmitted(container)) {
        clearInterval(postSubmitWatchTimer);
        postSubmitWatchTimer = null;
        reportApplicationSubmitted();
        return;
      }
      if (checks >= 50) { // ~15s max
        clearInterval(postSubmitWatchTimer);
        postSubmitWatchTimer = null;
      }
    }, 300);
  }

  async function reportApplicationSubmitted() {
    if (hasReportedApplication) return;
    const applyKey = getApplySessionKey();
    const isGenericPathKey = applyKey === 'default' || applyKey.startsWith('/');
    const titleSlug = (currentJobTitle && currentJobTitle !== 'Unknown Role')
      ? currentJobTitle.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 40)
      : '';
    const storageFlag = isGenericPathKey
      ? (titleSlug ? `ia_speedfill_reported_${applyKey}_${titleSlug}` : '')
      : `ia_speedfill_reported_${applyKey}`;
    try {
      if (storageFlag && sessionStorage.getItem(storageFlag) === 'true') {
        hasReportedApplication = true;
        return;
      }
    } catch (_) {}

    hasReportedApplication = true;
    try {
      if (storageFlag) sessionStorage.setItem(storageFlag, 'true');
    } catch (_) {}

    if (window._captchaMonitorInterval) {
      clearInterval(window._captchaMonitorInterval);
      window._captchaMonitorInterval = null;
    }

    extractJobDetailsEarly();
    autoLearnStepAnswers(window.SpeedFillMatcher?.getAppContainer() || document.body, 'submitted');

    let jk = '';
    try {
      const u = new URL(window.location.href);
      jk = u.searchParams.get('jk') || u.searchParams.get('vjk') || '';
    } catch (_) {}

    let pendingJob = null;
    const pendingRes = await sendRuntimeMessageSafe({ action: 'GET_PENDING_APPLICATION' });
    if (pendingRes?.pendingApply?.job) {
      pendingJob = pendingRes.pendingApply.job;
    }

    const title = (currentJobTitle && currentJobTitle !== 'Unknown Role')
      ? currentJobTitle
      : (pendingJob?.title || 'Indeed Job');
    const company = (currentCompany && currentCompany !== 'Unknown Company')
      ? currentCompany
      : (pendingJob?.company || 'Company on Indeed');
    const finalJk = jk || pendingJob?.jk || '';
    const applyUrl = window.location.href.split('#')[0];

    const fallbackOrigin = /^https?:\/\/[^/]*indeed\./i.test(window.location.href || '') && !isApplyWizardUrl()
      ? window.location.origin
      : 'https://in.indeed.com';
    const jobPayload = {
      jk: finalJk,
      title,
      company,
      location: pendingJob?.location || '',
      salary: pendingJob?.salary || '',
      url: pendingJob?.url || (finalJk ? `${fallbackOrigin}/viewjob?jk=${finalJk}` : applyUrl),
      applyUrl
    };

    console.log('[Indeed Auto-Applier] Reporting submitted application:', jobPayload);
    await sendRuntimeMessageSafe({
      action: 'JOB_APPLIED',
      fromFormFiller: true,
      job: jobPayload
    });
  }

  function checkCaptcha() {
    if (!isApplyPageContext()) {
      hasNotifiedCaptcha = false;
      return false;
    }

    const captchaEls = Array.from(document.querySelectorAll('iframe[src*="recaptcha"], iframe[title*="recaptcha"], .g-recaptcha, [class*="captcha" i], [id*="captcha" i]'));
    const hasCaptchaEl = captchaEls.some(el => {
      if (el.offsetWidth === 0 && el.offsetHeight === 0) return false;
      if (el.closest?.('#jobDescriptionText, .jobsearch-jobDescriptionText, #jobsearch-ViewjobPaneWrapper, .job_seen_beacon')) return false;
      return true;
    });

    let bodyText = '';
    if (document.body) {
      const clone = document.body.cloneNode(true);
      clone.querySelectorAll?.('#jobDescriptionText, .jobsearch-jobDescriptionText, #jobsearch-ViewjobPaneWrapper, .job_seen_beacon, script, style').forEach(el => el.remove());
      bodyText = clone.innerText || clone.textContent || '';
    }
    const hasCaptchaText = bodyText.includes("I'm not a robot") || bodyText.includes("Security Verification") || bodyText.includes("reCAPTCHA");

    if (hasCaptchaEl || hasCaptchaText) {
      if (!hasNotifiedCaptcha) {
        hasNotifiedCaptcha = true;
        playAudioChime();
        if (!document.title.includes('🚨 CAPTCHA')) {
          document.title = `🚨 CAPTCHA REQUIRED - ${originalDocumentTitle}`;
        }
        chrome.runtime.sendMessage({ action: 'NOTIFY_CAPTCHA' }).catch(() => {});
      }
      return true;
    }
    hasNotifiedCaptcha = false;
    return false;
  }

  /**
   * Continuous monitor watching for reCAPTCHA resolution and submit button enablement
   */
  function monitorCaptchaAndSubmit(containerArg) {
    if (!isApplyPageContext(containerArg)) {
      if (window._captchaMonitorInterval) {
        clearInterval(window._captchaMonitorInterval);
        window._captchaMonitorInterval = null;
      }
      return;
    }

    checkCaptcha();

    if (window._captchaMonitorInterval) clearInterval(window._captchaMonitorInterval);
    let monitorTicks = 0;

    window._captchaMonitorInterval = setInterval(() => {
      monitorTicks++;
      const appContainer = (containerArg && (!document.contains || document.contains(containerArg)))
        ? containerArg
        : (window.SpeedFillMatcher?.getAppContainer() || document.querySelector('[data-testid="ia-container"], #ia-container, div[role="dialog"]'));
      if (!appContainer || !isApplyPageContext(appContainer)) {
        clearInterval(window._captchaMonitorInterval);
        window._captchaMonitorInterval = null;
        return;
      }

      // Check CAPTCHA every ~1.5s inside the 150ms interval to avoid cloning large DOMs on every tick
      if (monitorTicks % 10 === 0 && checkCaptcha()) return;
      if (hasNotifiedCaptcha) return;

      const autoSubmit = activeProfile?.autoApplierSettings?.autoSubmit !== false;
      if (autoSubmit) {
        // Enforce pause guards BEFORE clicking submit if pauseOnUnmatchedFields is enabled
        const pauseOnUnmatched = activeProfile?.autoApplierSettings?.pauseOnUnmatchedFields !== false;
        if (pauseOnUnmatched && checkUnmatchedUnfilledFields(appContainer) > 0) {
          return;
        }
        const submitted = clickSubmitButton(appContainer);
        if (submitted) {
          clearInterval(window._captchaMonitorInterval);
          window._captchaMonitorInterval = null;
        }
      }
    }, 150);
  }

  function isApplicationSubmitted(container) {
    if (isAuthOrLoginPage()) return false;

    const scope = container || document;
    if (!scope || !isApplyPageContext(scope)) return false;

    const successBadge = typeof scope.querySelector === 'function' ? scope.querySelector(
      '[data-testid="ia-SuccessView"], .ia-SuccessView, [data-testid="ia-Confirmation"], .ia-Confirmation, [data-testid*="post-apply" i], [class*="PostApply" i], [aria-label*="Application submitted" i]'
    ) : null;
    if (successBadge) return true;

    const href = (window.location.href || '').toLowerCase();
    const isPostApplyUrl = isApplyWizardUrl() && (href.includes('post-apply') || href.includes('/confirmation'));

    // Exclude job description panes so job text never triggers false confirmation (regardless of scope)
    let rawText = '';
    if (scope && typeof scope.cloneNode === 'function') {
      const targetNode = (scope === document) ? document.body : scope;
      const clone = targetNode ? targetNode.cloneNode(true) : null;
      if (clone) {
        clone.querySelectorAll?.('#jobDescriptionText, .jobsearch-jobDescriptionText, #jobsearch-ViewjobPaneWrapper, .job_seen_beacon').forEach(el => el.remove());
        rawText = clone.innerText || clone.textContent || '';
      }
    } else if (scope) {
      rawText = scope.innerText || scope.textContent || '';
    }
    const text = rawText.toLowerCase();

    if (isPostApplyUrl && text.trim().length > 20 && !text.includes('something went wrong') && !text.includes('try again')) {
      return true;
    }

    const confirmations = [
      'your application has been submitted',
      'your application was submitted',
      'application has been submitted',
      'application submitted',
      'your application was sent',
      'application has been sent',
      'you applied to this job',
      'you applied for this job',
      'successfully applied',
      'application received'
    ];

    if (confirmations.some(c => text.includes(c))) {
      return true;
    }

    if (isApplyWizardUrl() && text.includes('thank you for applying')) {
      return true;
    }

    return false;
  }

  function checkAndReportSubmission(containerArg) {
    const scope = containerArg || window.SpeedFillMatcher?.getAppContainer() || document.body;
    if (isApplicationSubmitted(scope)) {
      reportApplicationSubmitted();
      return true;
    }
    return false;
  }

  const LEARN_STOP_WORDS = new Set([
    'what', 'your', 'with', 'have', 'from', 'this', 'that', 'rate', 'how', 'are', 'you', 'the', 'for', 'and',
    'many', 'does', 'will', 'would', 'could', 'can', 'please', 'select', 'choose', 'enter', 'provide'
  ]);
  const SENSITIVE_LEARN_RE = /\b(?:password|passcode|otp|one[\s-]?time|verification\s+code|security\s+code|captcha|aadhaar|aadhar|pan\s+(?:card|number|no)|ssn|social\s+security|bank\s+account|account\s+number|credit\s+card|debit\s+card|cvv|cvc|signature|cover\s+letter)\b/i;
  const STANDARD_PROFILE_LEARN_RE = /^(?:(?:your\s+)?(?:first|last|full|given|family)\s+name|(?:your\s+)?email(?:\s+address)?|(?:your\s+)?(?:phone|mobile|contact)(?:\s+number)?|(?:your\s+)?(?:linkedin|github|portfolio)(?:\s+(?:profile|url))?|(?:your\s+)?(?:current\s+)?(?:city|location)|(?:your\s+)?(?:university|college|school|institution)|(?:your\s+)?graduation\s+year|(?:your\s+)?(?:current\s+)?(?:company|employer)(?:\s+name)?|resume|cv)$/i;
  const DROPDOWN_PLACEHOLDER_RE = /^(?:select|choose|pick|please\s+select|select\s+an?\s+option|choose\s+an?\s+option|--+|-?\s*none\s*-?)$/i;
  let globalInteractiveListenersAttached = false;
  let lastActiveDropdownEl = null;

  function escapeRegexChar(s) {
    return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function matchBoundaryKeyword(text, key) {
    const k = String(key || '').toLowerCase().trim();
    if (!k) return false;
    const left = k.startsWith('.') ? '(?:(?<![a-z0-9_])|(?<=\\basp)|(?<=\\bvb)|(?<=\\bado))' : '(?<![a-z0-9_])';
    const right = /[+#]$/.test(k) ? '(?![a-z_+#])' : '(?![a-z0-9_])';
    return new RegExp(`${left}${escapeRegexChar(k)}${right}`, 'i').test(text);
  }

  /**
   * Match a question string against comma/slash/pipe-separated screening keywords
   * using boundary-safe phrase match plus multi-word token overlap (preserving C++, C#, .NET, Node.js).
   */
  function matchesScreeningRule(questionText, keywordsStr) {
    if (!questionText || !keywordsStr) return false;
    const rawQ = String(questionText).toLowerCase();
    const cleanQ = rawQ.replace(/[^a-z0-9+#. ]/g, ' ').replace(/\s+/g, ' ').trim();
    const rawKeywords = String(keywordsStr).toLowerCase().split(/[,/|]/).map(k => k.trim()).filter(Boolean);

    for (const rawKw of rawKeywords) {
      const kw = rawKw
        .replace(/[^a-z0-9+#. ]/g, ' ')
        .replace(/^\.+(?![a-z0-9])/g, '')
        .replace(/\.+$/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!kw || kw.length < 2) continue;

      if (matchBoundaryKeyword(cleanQ, kw) || matchBoundaryKeyword(rawQ, rawKw)) {
        return true;
      }

      const kwTokens = kw.split(' ').filter(t => t.length > 2 && !LEARN_STOP_WORDS.has(t));
      if (kwTokens.length >= 2 && kwTokens.every(tok => matchBoundaryKeyword(cleanQ, tok))) {
        return true;
      }
    }
    return false;
  }

  function isCustomDropdownEl(el) {
    if (!el || el.nodeType !== 1) return false;
    return el.matches?.('button[aria-haspopup="listbox"], [role="combobox"], [role="button"][aria-haspopup="listbox"]') || false;
  }

  function findQuestionWrapper(el) {
    if (!el || !el.closest) return null;
    return el.closest('.ia-Questions-item, [class*="FormGroup"], fieldset, [role="radiogroup"], [role="group"], div[class*="Question"]');
  }

  function cleanCloneText(el) {
    if (!el) return '';
    const clone = el.cloneNode(true);
    clone.querySelectorAll?.('.speedfill-save-btn, [class*="error" i], [role="alert" i], select, option, textarea, input, button').forEach(n => n.remove());
    return (clone.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function normalizeQuestionKeywords(rawText) {
    if (!rawText) return '';
    let q = String(rawText)
      .replace(/choose an option to continue\.?/gi, ' ')
      .replace(/answer this question to continue\.?/gi, ' ')
      .replace(/please answer this question\.?/gi, ' ')
      .replace(/this (?:field|question) is required\.?/gi, ' ')
      .replace(/\(\s*(?:required|optional)\s*\)/gi, ' ')
      .replace(/\b(?:required|optional)\b\s*$/gi, ' ')
      .replace(/how would you rate your/gi, ' ')
      .replace(/what is your/gi, ' ')
      .replace(/what is/gi, ' ')
      .replace(/please select/gi, ' ')
      .replace(/please choose/gi, ' ')
      .replace(/please enter/gi, ' ')
      .replace(/please provide/gi, ' ')
      .replace(/please specify/gi, ' ')
      .replace(/do you have any/gi, ' ')
      .replace(/do you have/gi, ' ')
      .replace(/are you comfortable with/gi, ' ')
      .replace(/are you willing to/gi, ' ')
      .replace(/tell us about your/gi, ' ')
      // Preserve +, #, . for tech keywords like C++, C#, .NET, ASP.NET, Node.js
      .replace(/[^a-zA-Z0-9+#. ]/g, ' ')
      .replace(/\s+/g, ' ')
      .toLowerCase()
      .replace(/(^|\s)\.(?=\s|$)/g, '$1')
      .replace(/^\.+(?![a-z0-9])/g, '')
      .replace(/\.+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (q.length > 100) {
      const cut = q.slice(0, 100);
      const lastSpace = cut.lastIndexOf(' ');
      q = (lastSpace > 40 ? cut.slice(0, lastSpace) : cut).replace(/^\.+(?![a-z0-9])/g, '').replace(/\.+$/g, '').trim();
    }
    return q;
  }

  function isGroupOptionLabel(labelEl) {
    if (!labelEl) return false;
    if (labelEl.querySelector?.('input[type="radio"], input[type="checkbox"]')) return true;
    const forId = labelEl.getAttribute?.('for');
    if (forId) {
      const target = document.getElementById(forId);
      if (target && (target.type === 'radio' || target.type === 'checkbox')) return true;
    }
    return false;
  }

  function extractQuestionHeaderEl(container, targetInput) {
    const isGroupChoice = targetInput && (targetInput.type === 'radio' || targetInput.type === 'checkbox');
    if (isGroupChoice && container && container.querySelectorAll) {
      const headerCandidates = container.querySelectorAll(
        'legend, [class*="question" i]:not([class*="error" i]), h1, h2, h3, h4, [class*="title" i], [class*="header" i], label:not([class*="error" i]), [class*="label" i]:not([class*="error" i])'
      );
      for (const cand of headerCandidates) {
        if (window.SpeedFillMatcher?.isErrorOrAlertElement?.(cand)) continue;
        if (isGroupOptionLabel(cand)) continue;
        const txt = cleanCloneText(cand);
        if (txt) return cand;
      }
      return null;
    }

    const appContainer = window.SpeedFillMatcher?.getAppContainer() || document;
    if (targetInput && targetInput.id) {
      try {
        const forLbl = appContainer.querySelector(`label[for="${CSS.escape(targetInput.id)}"]`);
        if (forLbl && !window.SpeedFillMatcher?.isErrorOrAlertElement?.(forLbl)) return forLbl;
      } catch (_) {}
    }

    if (targetInput && targetInput.getAttribute?.('aria-labelledby')) {
      const ids = targetInput.getAttribute('aria-labelledby').split(/\s+/).filter(Boolean);
      for (const id of ids) {
        const el = document.getElementById(id);
        if (el && !window.SpeedFillMatcher?.isErrorOrAlertElement?.(el) && !isGroupOptionLabel(el)) return el;
      }
    }

    if (container && container.querySelectorAll) {
      const candidates = container.querySelectorAll('legend, label:not([class*="error" i]), [class*="label" i]:not([class*="error" i]), [class*="title" i], [class*="header" i], [class*="question" i]:not([class*="error" i]), h1, h2, h3, h4');
      for (const cand of candidates) {
        if (window.SpeedFillMatcher?.isErrorOrAlertElement?.(cand)) continue;
        if (cand.contains?.(targetInput) && targetInput && targetInput.tagName !== 'DIV') continue;
        if (isGroupOptionLabel(cand)) continue;
        const txt = cleanCloneText(cand);
        if (txt) return cand;
      }
    }

    if (targetInput?.closest?.('label')) return targetInput.closest('label');
    if (container?.previousElementSibling && !window.SpeedFillMatcher?.isErrorOrAlertElement?.(container.previousElementSibling)) {
      return container.previousElementSibling;
    }
    return null;
  }

  function extractQuestionKeywords(container, inputEl = null) {
    const targetInput = inputEl || container;
    const headerEl = extractQuestionHeaderEl(container, targetInput);
    let questionText = headerEl ? cleanCloneText(headerEl) : '';

    if (!questionText && targetInput?.getAttribute?.('aria-label')) {
      questionText = targetInput.getAttribute('aria-label').trim();
    }

    if (!questionText && container) {
      const raw = container.innerText ? container.innerText.split('\n') : [cleanCloneText(container)];
      const firstMeaningful = raw.map(s => s.trim()).find(s => s && !/^(?:save to speedfill|saved!|empty|\*)$/i.test(s));
      questionText = firstMeaningful || '';
    }

    return normalizeQuestionKeywords(questionText);
  }

  function extractFieldAnswer(container, inputEl = null) {
    const targetInput = inputEl || container;
    if (!targetInput) return '';

    if (targetInput.type === 'radio') {
      const scope = container || findQuestionWrapper(targetInput) || document;
      const selected = scope.querySelector?.('input[type="radio"]:checked');
      if (!selected) return '';
      const lbl = getRadioLabelText(selected, scope);
      return String(lbl || selected.value || '').replace(/\s+/g, ' ').trim();
    }

    if (targetInput.type === 'checkbox') {
      const scope = container || findQuestionWrapper(targetInput) || document;
      const checked = Array.from(scope.querySelectorAll?.('input[type="checkbox"]:checked') || []);
      return checked.map(cb => getCheckboxLabelText(cb, scope)).filter(Boolean).join(', ').trim();
    }

    if (targetInput.tagName === 'SELECT') {
      const opt = targetInput.options?.[targetInput.selectedIndex];
      const val = String(targetInput.value || '').trim();
      const text = String(opt?.text || val || '').replace(/\s+/g, ' ').trim();
      if (!val || DROPDOWN_PLACEHOLDER_RE.test(text)) return '';
      return text;
    }

    if (isCustomDropdownEl(targetInput)) {
      const text = String(targetInput.textContent || targetInput.innerText || '').replace(/\s+/g, ' ').trim();
      if (!text || DROPDOWN_PLACEHOLDER_RE.test(text)) return '';
      return text;
    }

    if (targetInput.tagName === 'INPUT' || targetInput.tagName === 'TEXTAREA') {
      if (targetInput.type === 'password' || targetInput.type === 'file' || targetInput.type === 'hidden') return '';
      return String(targetInput.value ?? '').trim();
    }

    // Fallback when container was passed without direct input reference
    if (container && container.querySelector) {
      const nestedInput = container.querySelector('textarea, select, input[type="text"], input[type="number"], input[type="email"], input[type="tel"], input[type="date"], input[type="url"], input:not([type]), button[aria-haspopup="listbox"], [role="combobox"]');
      if (nestedInput && nestedInput !== container) {
        return extractFieldAnswer(container, nestedInput);
      }
      const checkedRadio = container.querySelector('input[type="radio"]:checked');
      if (checkedRadio) return extractFieldAnswer(container, checkedRadio);
      const checkedCb = container.querySelector('input[type="checkbox"]:checked');
      if (checkedCb) return extractFieldAnswer(container, checkedCb);
    }

    return '';
  }

  function persistLearnedRules(rules, options = {}) {
    if (!Array.isArray(rules) || rules.length === 0) return Promise.resolve(null);
    const skipIfExists = options.skipIfExists !== false;

    const applyLocalScreening = (screening) => {
      if (!Array.isArray(screening)) return;
      if (!activeProfile) activeProfile = {};
      activeProfile = { ...activeProfile, screening };
    };

    const fallbackLocalSave = () => new Promise((resolve) => {
      chrome.storage.local.get(['userProfile', 'autoApplierSettings'], (res) => {
        const p = res?.userProfile ? { ...res.userProfile } : (activeProfile ? { ...activeProfile } : {});
        const screening = Array.isArray(p.screening) ? [...p.screening] : [];
        const normKey = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
        const added = [];
        const updated = [];
        let changed = false;

        for (const rule of rules) {
          const keywords = String(rule?.keywords || '').replace(/\s+/g, ' ').trim();
          const answer = String(rule?.answer || '').replace(/\s+/g, ' ').trim();
          if (!keywords || !answer) continue;
          const kwNorm = normKey(keywords);
          const ansNorm = normKey(answer);
          if (screening.some(item => normKey(item.keywords) === kwNorm && normKey(item.answer) === ansNorm)) continue;
          const kwIdx = screening.findIndex(item => normKey(item.keywords) === kwNorm);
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
          p.screening = screening;
          chrome.storage.local.set({ userProfile: p }, () => {
            const topSettings = res?.autoApplierSettings || lastTopLevelSettings;
            if (topSettings) lastTopLevelSettings = topSettings;
            activeProfile = mergeProfileWithSettings(p, topSettings || activeProfile?.autoApplierSettings);
            resolve({ success: true, screening, added, updated, changed });
          });
        } else {
          applyLocalScreening(screening);
          resolve({ success: true, screening, added, updated, changed: false });
        }
      });
    });

    if (rules.length === 1 && options.useSingleAction) {
      return sendRuntimeMessageSafe({
        action: 'UPSERT_QA_RULE',
        rule: rules[0],
        skipIfExists
      }).then(resp => {
        if (resp?.success) {
          applyLocalScreening(resp.screening);
          return resp;
        }
        return fallbackLocalSave();
      });
    }

    return sendRuntimeMessageSafe({
      action: 'UPSERT_QA_RULES_BATCH',
      rules,
      skipIfExists
    }).then(resp => {
      if (resp?.success) {
        applyLocalScreening(resp.screening);
        return resp;
      }
      return fallbackLocalSave();
    });
  }

  let saveBtnOwnerCounter = 0;

  function markSaveButtonForScopeAsSaved(scope) {
    if (!scope) return;
    const ownerId = scope.dataset?.speedfillOwnerId;
    const markBtn = (btn) => {
      if (!btn || btn.classList.contains('saved')) return;
      btn.innerHTML = '✅ Saved!';
      btn.classList.add('saved');
      btn.disabled = true;
    };
    if (ownerId && scope.ownerDocument) {
      scope.ownerDocument.querySelectorAll(`.speedfill-save-btn[data-speedfill-owner="${ownerId}"]:not(.saved)`).forEach(markBtn);
    } else if (scope.querySelectorAll) {
      scope.querySelectorAll('.speedfill-save-btn:not(.saved)').forEach(btn => {
        if (!btn.dataset?.speedfillOwner) markBtn(btn);
      });
    }
  }

  function hasExistingSaveButtonForScope(container) {
    if (!container) return false;
    if (container.dataset?.speedfillSaveInjected === 'true') return true;
    const ownerId = container.dataset?.speedfillOwnerId;
    if (ownerId && document.querySelector(`.speedfill-save-btn[data-speedfill-owner="${ownerId}"]`)) return true;
    return false;
  }

  /**
   * Automatically learn user-answered questions on step advance or application submit
   */
  function autoLearnStepAnswers(containerArg, triggerReason = 'advance') {
    const appContainer = containerArg || window.SpeedFillMatcher?.getAppContainer();
    if (!appContainer || !isApplyPageContext(appContainer)) return [];

    const rulesByKw = new Map();
    const learnedScopes = [];
    const seenGroups = new Set();

    const recordCandidate = (scope, inputEl) => {
      if (!scope && !inputEl) return;
      const target = inputEl || scope;
      if (window.SpeedFillMatcher?.isNonApplicationInput?.(target)) return;
      if (target.type === 'password' || target.type === 'file' || target.type === 'hidden') return;

      const keywords = extractQuestionKeywords(scope || target, target);
      if (!keywords || keywords.length < 2 || keywords === 'unknown question') return;
      if (SENSITIVE_LEARN_RE.test(keywords) || STANDARD_PROFILE_LEARN_RE.test(keywords)) return;

      const answer = extractFieldAnswer(scope || target, target);
      if (!answer || answer.length > 250 || DROPDOWN_PLACEHOLDER_RE.test(answer)) return;

      const ownerScope = inputEl?.dataset?.speedfillOwnerId ? inputEl : scope;
      rulesByKw.set(keywords, { keywords, answer, scope: ownerScope });
    };

    // 1. User-edited radio & checkbox groups (skip outer wrappers that contain multiple distinct choice groups)
    const groups = appContainer.querySelectorAll?.('fieldset, [role="radiogroup"], [role="group"], .ia-Questions-item, div[class*="Question"], [class*="FormGroup"]') || [];
    groups.forEach(group => {
      if (window.SpeedFillMatcher?.isInsideExcludedContainer?.(group)) return;
      const choices = Array.from(group.querySelectorAll?.('input[type="radio"], input[type="checkbox"]') || []);
      if (choices.length === 0) return;

      const distinctGroupNames = new Set(choices.map(c => `${c.type}:${c.name || c.id || ''}`));
      const hasMultipleTypes = new Set(choices.map(c => c.type)).size > 1;
      const hasMultipleRadioNames = new Set(choices.filter(c => c.type === 'radio' && c.name).map(c => c.name)).size > 1;
      const hasNestedChoiceGroup = Boolean(group.querySelector?.('fieldset, [role="radiogroup"], [role="group"]'));
      if (hasMultipleTypes || hasMultipleRadioNames || (hasNestedChoiceGroup && distinctGroupNames.size > 1)) return;

      const groupEdited = group.dataset?.speedfillUserEdited === 'true' || choices.some(c => c.dataset?.speedfillUserEdited === 'true');
      if (!groupEdited) return;
      const hasIdentifier = choices.some(c => c.name || c.id);
      const groupKey = choices.map(c => c.name || c.id || '').join('|');
      if (hasIdentifier && seenGroups.has(groupKey)) return;
      if (hasIdentifier) seenGroups.add(groupKey);
      const checkedChoice = choices.find(c => c.checked);
      if (checkedChoice) {
        recordCandidate(group, checkedChoice);
      }
    });

    // 2. User-edited text, number, email, tel, date, url, textarea, select
    const editedFields = appContainer.querySelectorAll?.(
      'input[data-speedfill-user-edited="true"], textarea[data-speedfill-user-edited="true"], select[data-speedfill-user-edited="true"]'
    ) || [];
    editedFields.forEach(el => {
      if (el.type === 'radio' || el.type === 'checkbox') return;
      const wrapper = findQuestionWrapper(el) || el;
      recordCandidate(wrapper, el);
    });

    // 3. User-edited custom React dropdowns
    const editedDropdowns = appContainer.querySelectorAll?.(
      'button[aria-haspopup="listbox"][data-speedfill-user-edited="true"], [role="combobox"][data-speedfill-user-edited="true"]'
    ) || [];
    editedDropdowns.forEach(el => {
      const wrapper = findQuestionWrapper(el) || el;
      recordCandidate(wrapper, el);
    });

    const entries = Array.from(rulesByKw.values());
    const rules = entries.map(({ keywords, answer }) => ({ keywords, answer }));
    if (rules.length === 0) return [];

    // Do not overwrite manually curated rules; only mark Save buttons once persistence actually succeeds
    persistLearnedRules(rules, { skipIfExists: true }).then(resp => {
      if (!resp?.success) return;
      const savedSet = new Set([
        ...(resp.added || []).map(r => String(r.keywords || '').toLowerCase().trim()),
        ...(resp.updated || []).map(r => String(r.keywords || '').toLowerCase().trim())
      ]);
      const addedCount = resp?.added?.length || 0;
      const updatedCount = resp?.updated?.length || 0;
      if (addedCount > 0 || updatedCount > 0) {
        console.log(`[Indeed Auto-Applier] Auto-learned ${addedCount} new / ${updatedCount} updated Q&A rule(s) on ${triggerReason}:`, resp.added, resp.updated);
      }
      entries.forEach(({ keywords, scope }) => {
        if (scope && savedSet.has(String(keywords || '').toLowerCase().trim())) {
          markSaveButtonForScopeAsSaved(scope);
        }
      });
    }).catch(() => {});

    return rules;
  }

  /**
   * Inject 1-click "💾 Save to SpeedFill" button for user to instantly save manual answers into QA Bank
   */
  function injectSaveButton(container, inputEl = null) {
    if (!container) return;
    if (hasExistingSaveButtonForScope(container)) return;

    const targetInput = inputEl || container;
    if (targetInput.type === 'password' || targetInput.type === 'file') return;

    const ownerId = container.dataset.speedfillOwnerId || `sf_${++saveBtnOwnerCounter}`;
    container.dataset.speedfillOwnerId = ownerId;
    container.dataset.speedfillSaveInjected = 'true';

    const btn = document.createElement('button');
    btn.className = 'speedfill-save-btn';
    btn.type = 'button';
    btn.dataset.speedfillOwner = ownerId;
    btn.innerHTML = '💾 Save to SpeedFill';

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();

      const liveTarget = inputEl || container;
      const questionText = extractQuestionKeywords(container, liveTarget);
      const answerText = extractFieldAnswer(container, liveTarget);

      if (!questionText || questionText.length < 2) {
        btn.innerHTML = '❌ No Question';
        setTimeout(() => { if (!btn.classList.contains('saved')) btn.innerHTML = '💾 Save to SpeedFill'; }, 1500);
        return;
      }

      if (!answerText) {
        btn.innerHTML = '❌ Empty';
        setTimeout(() => { if (!btn.classList.contains('saved')) btn.innerHTML = '💾 Save to SpeedFill'; }, 1500);
        return;
      }

      persistLearnedRules([{ keywords: questionText, answer: answerText }], {
        skipIfExists: false,
        useSingleAction: true
      }).then((resp) => {
        if (!resp?.success) {
          btn.innerHTML = '❌ Retry Save';
          setTimeout(() => { if (!btn.classList.contains('saved')) btn.innerHTML = '💾 Save to SpeedFill'; }, 1500);
          return;
        }
        btn.innerHTML = '✅ Saved!';
        btn.classList.add('saved');
        btn.disabled = true;
        console.log('[Indeed Auto-Applier] Saved new Q&A to QA Bank:', questionText, '->', answerText);

        setTimeout(() => {
          handleUserManualInput({ isTrusted: true, target: liveTarget });
        }, 300);
      }).catch(() => {
        btn.innerHTML = '❌ Retry Save';
        setTimeout(() => { if (!btn.classList.contains('saved')) btn.innerHTML = '💾 Save to SpeedFill'; }, 1500);
      });
    });

    const isGroupChoice = targetInput && (targetInput.type === 'radio' || targetInput.type === 'checkbox');
    if (isGroupChoice) {
      const header = extractQuestionHeaderEl(container, targetInput);
      if (header) {
        header.appendChild(btn);
      } else {
        container.appendChild(btn);
      }
    } else {
      const wrapper = container.closest?.('.ia-Questions-item') || container.parentElement;
      if (wrapper && wrapper.parentNode) {
        if (wrapper.nextSibling) {
          wrapper.parentNode.insertBefore(btn, wrapper.nextSibling);
        } else {
          wrapper.parentNode.appendChild(btn);
        }
      } else if (container.parentNode) {
        container.parentNode.insertBefore(btn, container.nextSibling);
      }
      btn.style.display = 'block';
      btn.style.marginTop = '6px';
      btn.style.marginLeft = '0';
    }
  }

  function markFieldAndWrapperUserEdited(el) {
    if (!el) return;
    if (el.dataset) el.dataset.speedfillUserEdited = 'true';
    const wrapper = findQuestionWrapper(el);
    if (wrapper && (el.type === 'radio' || el.type === 'checkbox' || isCustomDropdownEl(el))) {
      wrapper.dataset.speedfillUserEdited = 'true';
    }
  }

  // Handle active user interaction: protect specifically focused/edited inputs
  function handleUserInteractionStart(e) {
    lastUserActivityAt = Date.now();
    consecutiveStuckPolls = 0;
    const target = e.target;
    if (!target) return;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || isCustomDropdownEl(target)) {
      markFieldAndWrapperUserEdited(target);
    }
  }

  function resolveChoiceInputFromClickTarget(target) {
    if (!target) return null;
    if (target.tagName === 'INPUT' && (target.type === 'radio' || target.type === 'checkbox')) return target;
    const lbl = target.closest?.('label');
    if (lbl) {
      const forId = lbl.getAttribute?.('for');
      if (forId) {
        const linked = document.getElementById(forId);
        if (linked && (linked.type === 'radio' || linked.type === 'checkbox')) return linked;
      }
      const nested = lbl.querySelector?.('input[type="radio"], input[type="checkbox"]');
      if (nested) return nested;
    }
    return null;
  }

  function isAdvanceActionButton(btn) {
    if (!btn) return false;
    const testId = (btn.getAttribute?.('data-testid') || '').toLowerCase();
    const aria = (btn.getAttribute?.('aria-label') || '').toLowerCase();
    const text = (btn.textContent || btn.innerText || btn.value || '').toLowerCase().trim();
    if (text.includes('feedback') || text.includes('report') || text.includes('save to speedfill')) return false;
    return (
      testId.includes('continue') || aria.includes('continue') || text === 'continue' || text.includes('continue') ||
      testId.includes('review') || aria.includes('review') || text.includes('review your application') || text.includes('review application') ||
      testId.includes('next') || aria.includes('next') || text === 'next' || text.includes('next') ||
      testId.includes('submit') || aria.includes('submit') || text.includes('submit your application') || text.includes('submit application')
    );
  }

  function handleUserManualInput(e) {
    lastUserActivityAt = Date.now();
    consecutiveStuckPolls = 0;
    if (e && !e.isTrusted) return;

    const el = e.target;
    if (!el) return;

    const isEditableControl = ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || isCustomDropdownEl(el);
    if (!isEditableControl) return;

    markFieldAndWrapperUserEdited(el);
    const wrapper = findQuestionWrapper(el);

    if (!window.SpeedFillMatcher?.isSearchInput(el) && el.type !== 'password' && el.type !== 'file') {
      if (wrapper && !wrapper.dataset.speedfillSaveInjected) {
        setTimeout(() => injectSaveButton(wrapper, el), 200);
      } else if (el.type !== 'radio' && el.type !== 'checkbox' && el.tagName !== 'DIV' && !el.dataset.speedfillSaveInjected) {
        setTimeout(() => injectSaveButton(el, el), 200);
      }
    }

    const appContainer = window.SpeedFillMatcher?.getAppContainer() || document.querySelector('[data-testid="ia-container"], #ia-container, div[role="dialog"]');
    if (!appContainer || !isApplyPageContext(appContainer)) return;

    const remainingUnmatched = checkUnmatchedUnfilledFields(appContainer);

    if (remainingUnmatched === 0 && activeProfile?.autoApplierSettings?.autoAdvanceStep !== false) {
      const hasUnsaved = appContainer.querySelectorAll('.speedfill-save-btn:not(.saved)').length > 0;
      if (hasUnsaved) return;
      const delay = activeProfile?.autoApplierSettings?.stepDelayMs || 500;
      clearTimeout(window._speedfillAdvanceTimer);
      window._speedfillAdvanceTimer = setTimeout(() => clickContinueButton(appContainer), delay);
    }
  }

  function attachInteractiveAutoAdvanceListeners() {
    if (globalInteractiveListenersAttached) return;
    globalInteractiveListenersAttached = true;

    const isTargetInApplyContext = (target) => {
      if (!target || target.nodeType !== 1) return false;
      const appContainer = window.SpeedFillMatcher?.getAppContainer() || document.querySelector('[data-testid="ia-container"], #ia-container, div[role="dialog"]');
      if (!appContainer || !isApplyPageContext(appContainer)) return false;
      return appContainer.contains(target);
    };

    document.addEventListener('focusin', (e) => {
      if (!isTargetInApplyContext(e.target)) return;
      handleUserInteractionStart(e);
    }, true);

    document.addEventListener('change', (e) => {
      if (!e.isTrusted || !isTargetInApplyContext(e.target)) return;
      handleUserManualInput(e);
    }, true);

    document.addEventListener('input', (e) => {
      if (!e.isTrusted || !isTargetInApplyContext(e.target)) return;
      handleUserManualInput(e);
    }, true);

    document.addEventListener('click', (e) => {
      if (!e.isTrusted) return;
      const target = e.target;
      if (!target || target.nodeType !== 1) return;

      // Track clicks on custom React dropdown triggers and their listbox options (listbox may be portaled outside container)
      const dropdownTrigger = target.closest?.('button[aria-haspopup="listbox"], [role="combobox"], [role="button"][aria-haspopup="listbox"]');
      if (dropdownTrigger && isTargetInApplyContext(dropdownTrigger)) {
        lastActiveDropdownEl = dropdownTrigger;
        markFieldAndWrapperUserEdited(dropdownTrigger);
        return;
      }

      const listboxOption = target.closest?.('[role="option"], [role="listbox"] li, [role="listbox"] button');
      if (listboxOption && lastActiveDropdownEl && (!document.contains || document.contains(lastActiveDropdownEl))) {
        const triggerRef = lastActiveDropdownEl;
        markFieldAndWrapperUserEdited(triggerRef);
        setTimeout(() => handleUserManualInput({ isTrusted: true, target: triggerRef }), 150);
        return;
      }

      // Catch clicks on portaled calendar day cells when a calendar trigger was opened inside the form
      const gridCell = target.closest?.('[role="gridcell"]');
      if (gridCell && lastActiveCalendarEl && (!document.contains || document.contains(lastActiveCalendarEl))) {
        markFieldAndWrapperUserEdited(lastActiveCalendarEl);
        return;
      }

      if (!isTargetInApplyContext(target)) return;

      // Catch clicks on calendar / datepicker triggers inside a question wrapper (avoid matching "Update"/"Candidate")
      const calendarEl = target.closest?.('[aria-label*="calendar" i], [class*="calendar" i], [class*="datepicker" i], [data-testid*="calendar" i], [role="gridcell"]');
      if (calendarEl) {
        const calWrapper = findQuestionWrapper(calendarEl);
        if (calWrapper) {
          const dateInput = calWrapper.querySelector?.('input[type="date"], input[type="text"], input:not([type])');
          if (dateInput) {
            lastActiveCalendarEl = dateInput;
            markFieldAndWrapperUserEdited(dateInput);
          }
        }
      }

      // Catch clicks on wrapped radio/checkbox labels or styled option cards
      const choiceInput = resolveChoiceInputFromClickTarget(target);
      if (choiceInput) {
        markFieldAndWrapperUserEdited(choiceInput);
        setTimeout(() => handleUserManualInput({ isTrusted: true, target: choiceInput }), 100);
        return;
      }

      // Catch manual Continue / Next / Review / Submit clicks to auto-learn all edited answers on the step
      const btn = target.closest?.('button, a[role="button"], input[type="button"], input[type="submit"], div[role="button"]');
      if (btn && !window.SpeedFillMatcher?.isInsideExcludedContainer?.(btn) && isAdvanceActionButton(btn)) {
        const appContainer = window.SpeedFillMatcher?.getAppContainer() || document.querySelector('[data-testid="ia-container"], #ia-container, div[role="dialog"]');
        const isSubmit = /submit/i.test(`${btn.getAttribute?.('data-testid') || ''} ${btn.getAttribute?.('aria-label') || ''} ${btn.textContent || btn.value || ''}`);
        autoLearnStepAnswers(appContainer, isSubmit ? 'manual_submit' : 'manual_continue');
      }
    }, true);
  }

  /**
   * Autonomous fill & advance on current application step
   */
  function fillCurrentForm(profileOverride = null) {
    if (isAuthOrLoginPage()) {
      if (!hasNotifiedAuth && isApplyWizardUrl()) {
        hasNotifiedAuth = true;
        sendRuntimeMessageSafe({ action: 'APPLICATION_AUTH_REQUIRED' });
      }
      return 0;
    }
    hasNotifiedAuth = false;

    const container = window.SpeedFillMatcher?.getAppContainer() || document.querySelector('[data-testid="ia-container"], #ia-container, div[role="dialog"]');
    if (checkAndReportSubmission(container)) {
      return 0;
    }

    const prof = profileOverride || activeProfile;
    if (!container || !prof || !isApplyPageContext(container)) return 0;

    extractJobDetailsEarly(container);
    resetApplicationStateIfChanged(getApplySessionKey(), currentJobTitle, currentCompany);

    if (isApplyWizardUrl() || window !== window.top) {
      const progressKey = `${window.location.href.split('#')[0]}|${getApplySessionKey()}`;
      if (progressKey !== lastReportedProgressKey) {
        lastReportedProgressKey = progressKey;
        sendRuntimeMessageSafe({ action: 'APPLICATION_PROGRESS', status: 'in_progress' });
      }
    }

    // 1. Resume step detection & auto-advance
    const handledResume = handleResumeStep(container);

    let filledCount = 0;

    // 2. Radio button groups
    filledCount += handleRadioGroups(container, prof);

    // 3. Checkbox groups (Shifts, Agreements, Eligibility)
    filledCount += handleCheckboxGroups(container, prof);

    // 4. Text inputs, email, tel, number, url, date, textarea
    const inputs = container.querySelectorAll(
      'input[type="text"], input[type="email"], input[type="tel"], input[type="number"], input[type="url"], input[type="date"], input:not([type]), textarea'
    );

    inputs.forEach(input => {
      if (input.offsetWidth === 0 && input.offsetHeight === 0) return;
      if (window.SpeedFillMatcher?.isNonApplicationInput(input)) return;

      // 🛡️ GUARD 1: User is currently typing, focused, or active in this input
      if (document.activeElement === input) return;

      // 🛡️ GUARD 2: Field has been edited/touched by user
      if (input.dataset.speedfillUserEdited === 'true') return;

      // 🛡️ GUARD 3: NEVER OVERWRITE AN ALREADY FILLED FIELD!
      // If input already has a non-empty value, DO NOT OVERWRITE IT!
      const currentVal = (input.value !== null && input.value !== undefined) ? String(input.value).trim() : '';
      if (currentVal !== '') {
        return;
      }

      const match = window.SpeedFillMatcher?.matchField(input, prof);
      if (match && match.value) {
        let fillVal = match.value;

        // 🛡️ GUARD 4: Date Field Protection (skip filling if value isn't a valid date or notice duration)
        if (isDateField(input)) {
          const dateVal = getValidDateForInput(input, fillVal);
          if (!dateVal) return;
          fillVal = dateVal;
        }

        const success = window.SpeedFillMatcher.setNativeInputValue(input, fillVal);
        if (success) {
          input.dataset.speedfillAutoFilled = 'true';
          filledCount++;
        }
      }
    });

    // 5. Select dropdowns
    const selects = container.querySelectorAll('select');
    selects.forEach(select => {
      if (select.offsetWidth === 0 && select.offsetHeight === 0) return;
      if (window.SpeedFillMatcher?.isNonApplicationInput(select)) return;

      if (document.activeElement === select) return;
      if (select.dataset.speedfillUserEdited === 'true') return;

      // If already has a selected value other than placeholder
      if (select.value && select.value !== '' && select.selectedIndex > 0) {
        const selectedText = (select.options[select.selectedIndex]?.text || '').toLowerCase();
        if (!selectedText.includes('select') && !selectedText.includes('choose')) {
          return;
        }
      }

      const match = window.SpeedFillMatcher?.matchField(select, prof);
      if (match && match.value) {
        const success = setSelectValue(select, match.value);
        if (success) filledCount++;
      }
    });

    if (filledCount > 0) {
      console.log(`[Indeed Auto-Applier] Auto-filled ${filledCount} field(s).`);
      if (isApplyWizardUrl() || window !== window.top) {
        sendRuntimeMessageSafe({ action: 'APPLICATION_PROGRESS', status: 'in_progress' });
      }
    }

    // Attach interactive auto-advance listeners and Save buttons
    attachInteractiveAutoAdvanceListeners(container);

    // 5. Evaluate unmatched fields and auto-advance / submit
    const stepDelay = activeProfile?.autoApplierSettings?.stepDelayMs !== undefined ? activeProfile.autoApplierSettings.stepDelayMs : 600;
    const runUnmatchedCheck = () => {
      const unmatchedCount = checkUnmatchedUnfilledFields(container);

      // Check for submit button (respect pauseOnUnmatchedFields and CAPTCHA state)
      const autoSubmit = activeProfile?.autoApplierSettings?.autoSubmit !== false;
      const pauseOnUnmatched = activeProfile?.autoApplierSettings?.pauseOnUnmatchedFields !== false;
      if (autoSubmit) {
        if ((!pauseOnUnmatched || unmatchedCount === 0) && !checkCaptcha()) {
          setTimeout(() => {
            if (!checkCaptcha() && (!pauseOnUnmatched || checkUnmatchedUnfilledFields(container) === 0)) {
              clickSubmitButton(container);
            }
          }, stepDelay);
        }
        monitorCaptchaAndSubmit(container);
      }

      // Auto-advance intermediate step if all fields are filled and not on resume step (handled separately)
      const autoAdvance = activeProfile?.autoApplierSettings?.autoAdvanceStep !== false;
      if (unmatchedCount === 0 && !handledResume && autoAdvance) {
        const hasUnsaved = container.querySelectorAll('.speedfill-save-btn:not(.saved)').length > 0;
        if (!hasUnsaved) {
          if (!window._speedfillAdvanceTimer) {
            window._speedfillAdvanceTimer = setTimeout(() => {
              window._speedfillAdvanceTimer = null;
              clickContinueButton(container);
            }, stepDelay);
          }
        }
      }
    };

    if (filledCount > 0) {
      setTimeout(runUnmatchedCheck, 350);
    } else {
      runUnmatchedCheck();
    }

    return filledCount;
  }

  // Autonomous step execution (fill + wait + advance/submit)
  async function handleStepFillAndAdvance(profile, settings) {
    if (isAuthOrLoginPage()) {
      return { handled: true, action: 'auth_required' };
    }

    const prof = profile || activeProfile;
    const container = window.SpeedFillMatcher?.getAppContainer() || document.querySelector('[data-testid="ia-container"], #ia-container, div[role="dialog"], form');
    if (!container) return { handled: false, reason: 'no_container' };

    if (checkCaptcha()) {
      return { handled: true, action: 'captcha_detected' };
    }

    if (isApplicationSubmitted(container)) {
      await reportApplicationSubmitted();
      closeModal();
      return { handled: true, action: 'submitted' };
    }

    const filled = fillCurrentForm(prof);
    const delay = Math.max(800, (settings?.stepDelayMs || 1200));
    await new Promise(r => setTimeout(r, delay));

    const postDelayContainer = window.SpeedFillMatcher?.getAppContainer() || document.body;
    if (isApplicationSubmitted(postDelayContainer)) {
      await reportApplicationSubmitted();
      closeModal();
      return { handled: true, action: 'submitted', filled };
    }

    const effSettings = settings || prof?.autoApplierSettings || activeProfile?.autoApplierSettings || {};
    const autoSubmit = effSettings.autoSubmit !== false;
    const pauseOnUnmatched = effSettings.pauseOnUnmatchedFields !== false;
    if (autoSubmit && (!pauseOnUnmatched || checkUnmatchedUnfilledFields(postDelayContainer) === 0) && !checkCaptcha()) {
      const submitClicked = clickSubmitButton(postDelayContainer);
      if (submitClicked) {
        await new Promise(r => setTimeout(r, 1500));
        const postSubmitContainer = window.SpeedFillMatcher?.getAppContainer() || document.body;
        if (isApplicationSubmitted(postSubmitContainer)) {
          await reportApplicationSubmitted();
          return { handled: true, action: 'submitted', filled };
        }
        return { handled: true, action: 'submit_pending', filled };
      }
    }

    const advanced = clickContinueButton(postDelayContainer);
    if (advanced) {
      return { handled: true, action: 'advanced', filled };
    }

    return { handled: true, action: 'none', filled };
  }

  function closeModal() {
    const closeBtn = document.querySelector(
      'button[aria-label*="close" i], button[data-testid*="close" i], button.ia-CloseButton, [data-testid="ia-close-button"], [data-testid="modal-close-button"], div[role="dialog"] button[aria-label*="close" i], button[id="close-button"]'
    );
    if (closeBtn) {
      try {
        closeBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        closeBtn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
        closeBtn.click();
      } catch (_) {
        closeBtn.click();
      }
    }
  }

  function shouldTopFrameSkipMessage() {
    if (window !== window.top) return false;
    if (isApplyWizardUrl()) return false;
    const hasApplyIframe = Boolean(document.querySelector('iframe[name*="indeedapply"], iframe[id*="indeedapply"], iframe[src*="smartapply"], iframe[src*="indeedapply"], div[role="dialog"] iframe'));
    if (hasApplyIframe) return true;
    const explicitLocal = document.querySelector('[data-testid="ia-container"], #ia-container, [data-testid="ia-modal"], [data-testid="ia-JobApplication"]');
    return !explicitLocal;
  }

  // Cross-frame runtime message listener
  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === 'IA_FILL_AND_ADVANCE') {
      if (shouldTopFrameSkipMessage()) return false;
      // Let sibling/real smartapply iframes answer if this child frame (e.g. about:blank) has no apply container
      if (window !== window.top && !window.SpeedFillMatcher?.getAppContainer()) return false;
      handleStepFillAndAdvance(request.profile, request.settings)
        .then(res => sendResponse(res))
        .catch(err => sendResponse({ handled: false, error: err.message }));
      return true;
    }

    if (request.action === 'IA_CHECK_STATUS') {
      if (shouldTopFrameSkipMessage()) return false;
      const container = window.SpeedFillMatcher?.getAppContainer() || document.querySelector('[data-testid="ia-container"], #ia-container, div[role="dialog"], form');
      const submitted = isApplicationSubmitted(container);
      if (submitted) reportApplicationSubmitted();
      sendResponse({
        hasContainer: !!container,
        isSubmitted: submitted,
        hasCaptcha: checkCaptcha()
      });
      return true;
    }

    if (request.action === 'IA_CLOSE_MODAL') {
      if (shouldTopFrameSkipMessage()) return false;
      closeModal();
      sendResponse({ ok: true });
      return true;
    }
  });

  // Watch manual Submit Application clicks so standalone/manual submissions are also tracked
  document.addEventListener('click', (e) => {
    if (!e.isTrusted) return;
    lastUserActivityAt = Date.now();
    consecutiveStuckPolls = 0;

    const btn = e.target?.closest?.('button, a[role="button"], input[type="submit"], div[role="button"]');
    if (!btn || window.SpeedFillMatcher?.isInsideExcludedContainer?.(btn)) return;
    const testId = (btn.getAttribute('data-testid') || '').toLowerCase();
    const aria = (btn.getAttribute('aria-label') || '').toLowerCase();
    const text = (btn.textContent || btn.innerText || btn.value || '').toLowerCase().trim();
    if (!text.includes('feedback') && !text.includes('report') && (
      testId.includes('submit') || aria.includes('submit') ||
      text === 'submit your application' || text === 'submit application' ||
      text.includes('submit your application') || text.includes('submit application')
    )) {
      extractJobDetailsEarly();
      sendRuntimeMessageSafe({ action: 'APPLICATION_PROGRESS', status: 'submitting' });
      startPostSubmitWatcher();
    }
  }, true);

  // Monitor standalone apply wizard pages for stuck unresolved questions during active Auto-Apply sessions
  function startApplyWizardStuckMonitor() {
    if (window !== window.top || !isApplyWizardUrl()) return;
    if (window._iaStuckMonitorInterval) clearInterval(window._iaStuckMonitorInterval);

    window._iaStuckMonitorInterval = setInterval(() => {
      if (hasReportedApplication || hasReportedStuck || isAuthOrLoginPage() || checkCaptcha()) {
        consecutiveStuckPolls = 0;
        return;
      }

      const container = window.SpeedFillMatcher?.getAppContainer() || document.body;
      if (checkAndReportSubmission(container)) {
        clearInterval(window._iaStuckMonitorInterval);
        return;
      }

      const unmatched = checkUnmatchedUnfilledFields(container);
      const idleMs = Date.now() - lastUserActivityAt;
      if (unmatched > 0 && idleMs > 18000) {
        consecutiveStuckPolls++;
        if (consecutiveStuckPolls >= 5) {
          chrome.storage.local.get(['autoApplySession'], (res) => {
            if (res?.autoApplySession?.isRunning && !hasReportedApplication && !hasReportedStuck) {
              hasReportedStuck = true;
              sendRuntimeMessageSafe({ action: 'APPLICATION_STUCK', reason: 'unresolved_fields' });
            }
          });
        }
      } else {
        consecutiveStuckPolls = 0;
      }
    }, 2000);
  }

  // Setup autonomous MutationObserver
  function setupDOMObserver() {
    if (isObserverActive) return;

    const observer = new MutationObserver((mutations) => {
      let shouldFill = false;
      for (const m of mutations) {
        if (m.addedNodes.length > 0) {
          const isOwnMutation = Array.from(m.addedNodes).every(node => {
            if (node.nodeType !== 1) return true;
            const cls = (node.className || '').toString();
            return cls.includes('speedfill') || cls.includes('indeed-auto-applier');
          });
          if (!isOwnMutation) {
            shouldFill = true;
            break;
          }
        }
      }

      if (shouldFill) {
        clearTimeout(window._speedfillTimer);
        window._speedfillTimer = setTimeout(() => {
          const container = window.SpeedFillMatcher?.getAppContainer() || document.querySelector('[data-testid="ia-container"], #ia-container, div[role="dialog"]');
          if (checkAndReportSubmission(container)) return;
          if (container) {
            fillCurrentForm();
          }
        }, 350);
      }
    });

    if (document.body) {
      observer.observe(document.body, { childList: true, subtree: true });
      isObserverActive = true;
    }
  }

  // Initialization & autonomous start
  attachInteractiveAutoAdvanceListeners();
  checkAndReportSubmission();
  loadProfile(() => {
    setupDOMObserver();
    startApplyWizardStuckMonitor();
    setTimeout(checkAndReportSubmission, 200);
    setTimeout(fillCurrentForm, 200);
    setTimeout(fillCurrentForm, 600);
    setTimeout(fillCurrentForm, 1200);
    monitorCaptchaAndSubmit();
  });

  const api = {
    fillCurrentStep: fillCurrentForm,
    fillCurrentForm,
    advanceOrSubmit: async (container) => {
      const autoSubmit = activeProfile?.autoApplierSettings?.autoSubmit !== false;
      const pauseOnUnmatched = activeProfile?.autoApplierSettings?.pauseOnUnmatchedFields !== false;
      if (autoSubmit && (!pauseOnUnmatched || checkUnmatchedUnfilledFields(container) === 0) && !checkCaptcha()) {
        const submitted = clickSubmitButton(container);
        if (submitted) return { action: 'submitted' };
      }
      const advanced = clickContinueButton(container);
      if (advanced) return { action: 'advanced' };
      return { action: 'none' };
    },
    clickContinueButton,
    clickSubmitButton,
    handleStepFillAndAdvance,
    handleRadioGroups,
    handleCheckboxGroups,
    checkUnmatchedUnfilledFields,
    extractQuestionKeywords,
    extractFieldAnswer,
    matchesScreeningRule,
    matchBoundaryKeyword,
    normalizeQuestionKeywords,
    isDateField,
    autoLearnStepAnswers,
    injectSaveButton,
    getValidDateForInput,
    checkCaptcha,
    isApplicationSubmitted,
    isApplyPageContext,
    closeModal,
    loadProfile
  };

  window.IndeedAutoFormFiller = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }

  console.log('[Indeed Auto-Applier] Autonomous Form Filler engine loaded.');
})();
