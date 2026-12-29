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
  let lastObservedApplyKey = '';
  let consecutiveStuckPolls = 0;
  let postSubmitWatchTimer = null;
  const originalDocumentTitle = document.title || 'Indeed Job Application';

  function resetApplicationStateIfChanged(sessionKey, title, company) {
    if (!sessionKey) return;
    const isRealTitle = Boolean(title && title !== 'Unknown Role');
    const isRealCompany = Boolean(company && company !== 'Unknown Company');
    const prevParts = lastObservedApplyKey ? lastObservedApplyKey.split('|') : [];
    const prevSession = prevParts[0] || '';
    const prevTitle = prevParts[1] || '';
    const sessionChanged = Boolean(prevSession && prevSession !== sessionKey);
    const titleChanged = Boolean(prevTitle && prevTitle !== 'Unknown Role' && isRealTitle && prevTitle !== title);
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
    const storedTitle = isRealTitle ? title : (sessionChanged ? 'Unknown Role' : (prevTitle || 'Unknown Role'));
    lastObservedApplyKey = `${sessionKey}|${storedTitle}`;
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
    if (window !== window.top && container) return true;
    if (!container || container === document || container === document.body) {
      return Boolean(document.querySelector('[data-testid="ia-container"], #ia-container, [data-testid="ia-SuccessView"], .ia-SuccessView, [data-testid="ia-Confirmation"], .ia-Confirmation'));
    }
    if (container.matches) {
      return container.matches('[data-testid="ia-container"], #ia-container, [data-testid="ia-modal"], [data-testid="ia-JobApplication"], [data-testid*="smartapply"], .ia-BasePage, .ia-Container, .ia-SuccessView, .ia-Confirmation, .ia-Questions, form[action*="apply"]') ||
        Boolean(container.querySelector('.ia-Questions-item, [data-testid*="ia-"], [data-testid="ia-SuccessView"], [data-testid="ia-Confirmation"], form[action*="apply"]'));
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

  function loadProfile(callback) {
    chrome.storage.local.get(['userProfile', 'autoApplierSettings'], (res) => {
      const prof = res?.userProfile || null;
      if (prof) {
        if (!prof.autoApplierSettings && res.autoApplierSettings) {
          prof.autoApplierSettings = res.autoApplierSettings;
        }
      }
      activeProfile = prof;
      if (callback) callback(activeProfile);
    });
  }

  chrome.storage.onChanged.addListener((changes, namespace) => {
    if (namespace === 'local') {
      if (changes.userProfile) {
        const prevSettings = activeProfile?.autoApplierSettings;
        const nextProf = changes.userProfile.newValue ? { ...changes.userProfile.newValue } : null;
        if (nextProf && !nextProf.autoApplierSettings && prevSettings) {
          nextProf.autoApplierSettings = prevSettings;
        }
        activeProfile = nextProf;
      }
      if (changes.autoApplierSettings && activeProfile) {
        activeProfile.autoApplierSettings = changes.autoApplierSettings.newValue;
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

  // Detect whether an input is a date picker field
  function isDateField(el) {
    if (!el) return false;
    if (el.type === 'date') return true;
    if (el.getAttribute('aria-haspopup') === 'dialog' || el.getAttribute('aria-haspopup') === 'true') return true;

    const id = (el.id || '').toLowerCase();
    const name = (el.name || '').toLowerCase();
    const placeholder = (el.placeholder || '').toLowerCase();
    const cls = (el.className || '').toLowerCase();
    const ariaLabel = (el.getAttribute('aria-label') || '').toLowerCase();

    if (placeholder.includes('yyyy') || placeholder.includes('dd/mm') || placeholder.includes('mm/dd') || placeholder.includes('date') || placeholder.includes('select date')) return true;
    if (id.includes('date') || name.includes('date') || cls.includes('date') || cls.includes('datepicker') || cls.includes('calendar')) return true;
    if (ariaLabel.includes('date') || ariaLabel.includes('calendar')) return true;

    const parent = el.closest('.ia-Questions-item, [class*="FormGroup"], div[class*="Question"]') || el.parentElement;
    if (parent) {
      const hasCalBtn = parent.querySelector('button[aria-label*="calendar" i], button[aria-label*="date" i], [class*="calendar" i], [data-testid*="calendar" i], svg[class*="calendar" i], [aria-haspopup="dialog"]');
      if (hasCalBtn) return true;
      const header = parent.querySelector('legend, h1, h2, h3, h4, label, [class*="label"], [class*="title"], p');
      if (header) {
        const txt = header.textContent.toLowerCase();
        if ((txt.includes('when are you available') || txt.includes('start date') || txt.includes('earliest date')) && parent.querySelector('button, svg')) {
          return true;
        }
      }
    }
    return false;
  }

  // Convert text answers (e.g. "Immediate to 15 Days") into valid formatted date string for datepickers
  function getValidDateForInput(input, preferredValue) {
    const now = new Date();
    let targetDate = new Date();

    const valStr = String(preferredValue || '').toLowerCase().trim();
    if (valStr.includes('immediate') || valStr.includes('0 day') || valStr.includes('now') || !preferredValue) {
      targetDate = now;
    } else {
      const unitMatch = valStr.match(/(\d+)\s*(months?|mos?|weeks?|wks?|days?)?/i);
      if (unitMatch) {
        const amount = parseInt(unitMatch[1], 10);
        const unit = (unitMatch[2] || 'day').toLowerCase();
        let days = amount;
        if (unit.startsWith('month') || unit.startsWith('mo')) {
          days = amount * 30;
        } else if (unit.startsWith('week') || unit.startsWith('wk')) {
          days = amount * 7;
        }
        if (days > 0 && days <= 365) {
          targetDate = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
        }
      }
    }

    const yyyy = targetDate.getFullYear();
    const mm = String(targetDate.getMonth() + 1).padStart(2, '0');
    const dd = String(targetDate.getDate()).padStart(2, '0');

    const placeholder = (input.placeholder || '').toLowerCase();
    if (placeholder.includes('yyyy-mm-dd') || input.type === 'date') {
      return `${yyyy}-${mm}-${dd}`;
    }
    if (placeholder.includes('mm/dd') || placeholder.includes('mm-dd')) {
      return `${mm}/${dd}/${yyyy}`;
    }

    // Default Indian / international format (DD/MM/YYYY)
    return `${dd}/${mm}/${yyyy}`;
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

      // 1. Commute / Relocate
      if (window.SpeedFillMatcher?.isOfficeOrCommuteQuestion(questionText)) {
        targetRadio = radios.find(r => {
          const txt = getRadioLabelText(r, group);
          return txt && (txt.includes('yes') || txt.includes('relocate') || txt.includes('commute'));
        });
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

      // 3. Screening QA Bank keywords (word-boundary safe, non-empty radio label guard)
      if (!targetRadio && prof.screening && Array.isArray(prof.screening)) {
        for (const item of prof.screening) {
          if (!item.keywords || !item.answer) continue;
          const kws = item.keywords.toLowerCase().split(/[,/|]/).map(k => k.trim()).filter(k => k.length >= 2);
          if (kws.some(kw => questionText.includes(kw))) {
            const ansLower = item.answer.toLowerCase().trim();
            targetRadio = radios.find(r => {
              const txt = getRadioLabelText(r, group).trim();
              if (!txt || !ansLower) return false;
              return txt === ansLower || (ansLower.length >= 2 && txt.includes(ansLower)) || (txt.length >= 2 && ansLower.includes(txt));
            });
            if (targetRadio) break;
          }
        }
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
            const kws = item.keywords.toLowerCase().split(/[,/|]/).map(k => k.trim()).filter(k => k.length >= 2);
            if (kws.some(kw => questionText.includes(kw) || kw.includes('shift'))) {
              const ansLower = item.answer.toLowerCase().trim();
              const checkAllFlexible = /\b(?:any|all|flexible)\b/.test(ansLower) || (checkboxes.length === 1 && /\byes\b/.test(ansLower));
              checkboxes.forEach(cb => {
                const label = getCheckboxLabelText(cb, group);
                if (!label || isBlacklistedShiftLabel(label)) return;
                if (checkAllFlexible || (ansLower.length >= 2 && (ansLower.includes(label) || label.includes(ansLower)))) {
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

      // 3. Screening QA Bank keywords (never blindly check all checkboxes on generic "yes")
      if (prof.screening && Array.isArray(prof.screening)) {
        let matched = false;
        for (const item of prof.screening) {
          if (!item.keywords || !item.answer) continue;
          const kws = item.keywords.toLowerCase().split(/[,/|]/).map(k => k.trim()).filter(k => k.length >= 2);
          if (kws.some(kw => questionText.includes(kw))) {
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

      // 4. Fallback for required checkbox group if error is visible (e.g. "Choose an option to continue")
      const groupText = (group.textContent || '').toLowerCase();
      const hasError = groupText.includes('choose an option') || groupText.includes('to continue') || group.querySelector('[class*="error" i], [role="alert" i]');
      if (hasError && !checkboxes.some(cb => cb.checked) && checkboxes.length > 0) {
        const firstCb = checkboxes[0];
        if (window.SpeedFillMatcher?.setNativeCheckboxRadio) {
          window.SpeedFillMatcher.setNativeCheckboxRadio(firstCb, true);
        } else {
          firstCb.click();
        }
        count++;
      }
    });

    // Also check standalone checkboxes not in groups
    const standaloneCheckboxes = Array.from(container.querySelectorAll('input[type="checkbox"]'))
      .filter(cb => !processedCheckboxes.has(cb) && !cb.checked);

    standaloneCheckboxes.forEach(cb => {
      if (window.SpeedFillMatcher?.isInsideExcludedContainer(cb)) return;
      if (document.activeElement === cb || cb.dataset.speedfillUserEdited === 'true') return;

      const label = getCheckboxLabelText(cb, container);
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

    // 🛡️ GLOBAL TYPING GUARD: Pause if user is actively typing in an input or textarea
    const activeEl = document.activeElement;
    if (activeEl && ['INPUT', 'TEXTAREA', 'SELECT'].includes(activeEl.tagName) && appContainer.contains(activeEl)) {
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
    const inputs = appContainer.querySelectorAll('input[type="text"], input[type="email"], input[type="tel"], input[type="number"], input:not([type]), textarea, select');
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
        const isRequired = group.hasAttribute('aria-required') ||
                           group.querySelector('[aria-required="true"]') ||
                           groupText.includes('*') ||
                           groupText.includes('required') ||
                           groupText.includes('choose an option') ||
                           groupText.includes('to continue') ||
                           group.querySelector('[class*="error" i], [role="alert" i]');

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
    const storageFlag = `ia_speedfill_reported_${applyKey}`;
    try {
      if (applyKey !== 'default' && sessionStorage.getItem(storageFlag) === 'true') {
        hasReportedApplication = true;
        return;
      }
    } catch (_) {}

    hasReportedApplication = true;
    try {
      if (applyKey !== 'default') sessionStorage.setItem(storageFlag, 'true');
    } catch (_) {}

    if (window._captchaMonitorInterval) {
      clearInterval(window._captchaMonitorInterval);
      window._captchaMonitorInterval = null;
    }

    extractJobDetailsEarly();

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

    // Exclude job description panes so job text never triggers false confirmation
    let rawText = '';
    if (scope === document || scope === document.body) {
      const clone = document.body ? document.body.cloneNode(true) : null;
      if (clone) {
        clone.querySelectorAll('#jobDescriptionText, .jobsearch-jobDescriptionText, #jobsearch-ViewjobPaneWrapper, .job_seen_beacon').forEach(el => el.remove());
        rawText = clone.innerText || clone.textContent || '';
      }
    } else {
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

  /**
   * Inject 1-click "💾 Save to SpeedFill" button for user to instantly save manual answers into QA Bank
   */
  function injectSaveButton(container, inputEl = null) {
    if (container.querySelector('.speedfill-save-btn')) return;
    if (container.parentElement && container.parentElement.querySelector('.speedfill-save-btn')) return;
    if (container.dataset.speedfillSaveInjected === 'true') return;

    container.dataset.speedfillSaveInjected = 'true';

    const btn = document.createElement('button');
    btn.className = 'speedfill-save-btn';
    btn.type = 'button';
    btn.innerHTML = '💾 Save to SpeedFill';

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();

      const targetInput = inputEl || container;
      const appContainer = window.SpeedFillMatcher?.getAppContainer() || document;

      let headerEl = null;
      if (inputEl && inputEl.type === 'radio') {
        headerEl = container.querySelector('legend, h1, h2, h3, h4, label, [class*="label"], [class*="header"]');
      } else {
        headerEl = appContainer.querySelector(`label[for="${CSS.escape(targetInput.id)}"]`) || container.closest('label') || container.previousElementSibling;
      }

      let questionText = '';
      if (headerEl) {
        const clone = headerEl.cloneNode(true);
        clone.querySelectorAll('.speedfill-save-btn').forEach(b => b.remove());
        questionText = clone.textContent.trim();
      }

      if (!questionText && container.parentElement) {
        const clone = container.parentElement.cloneNode(true);
        clone.querySelectorAll('.speedfill-save-btn').forEach(b => b.remove());
        questionText = clone.innerText ? clone.innerText.split('\n')[0] : clone.textContent.trim();
      }

      if (!questionText) questionText = 'Unknown Question';

      questionText = questionText
        .replace(/how would you rate your/gi, '')
        .replace(/what is/gi, '')
        .replace(/please select/gi, '')
        .replace(/[^a-zA-Z0-9 ]/g, '')
        .toLowerCase()
        .substring(0, 80)
        .trim();

      let answerText = '';
      if (inputEl && inputEl.type === 'radio') {
        const selected = container.querySelector('input[type="radio"]:checked');
        answerText = selected ? getRadioLabelText(selected, container) : '';
      } else if (inputEl && inputEl.type === 'checkbox') {
        const checked = Array.from(container.querySelectorAll('input[type="checkbox"]:checked'));
        answerText = checked.map(cb => getCheckboxLabelText(cb, container)).filter(Boolean).join(', ');
      } else if (targetInput && targetInput.tagName === 'SELECT') {
        const opt = targetInput.options?.[targetInput.selectedIndex];
        answerText = (opt?.text || targetInput.value || '').trim();
      } else {
        answerText = targetInput.value;
      }

      if (!answerText) {
        btn.innerHTML = '❌ Empty';
        setTimeout(() => btn.innerHTML = '💾 Save to SpeedFill', 1500);
        return;
      }

      chrome.storage.local.get(['userProfile', 'autoApplierSettings'], (res) => {
        const p = res?.userProfile ? { ...res.userProfile } : (activeProfile ? { ...activeProfile } : {});
        if (!Array.isArray(p.screening)) p.screening = [];
        p.screening = [...p.screening, { keywords: questionText, answer: answerText }];
        chrome.storage.local.set({ userProfile: p }, () => {
          activeProfile = {
            ...p,
            autoApplierSettings: p.autoApplierSettings || res?.autoApplierSettings || activeProfile?.autoApplierSettings
          };
          btn.innerHTML = '✅ Saved!';
          btn.classList.add('saved');
          btn.disabled = true;
          console.log('[Indeed Auto-Applier] Saved new Q&A to QA Bank:', questionText, '->', answerText);

          setTimeout(() => {
            handleUserManualInput({ isTrusted: true, target: targetInput });
          }, 300);
        });
      });
    });

    if (inputEl && inputEl.type === 'radio') {
      const header = container.querySelector('legend, h1, h2, h3, h4, label, [class*="label"], [class*="header"]');
      if (header) {
        header.appendChild(btn);
      } else {
        container.appendChild(btn);
      }
    } else {
      const wrapper = container.closest('.ia-Questions-item') || container.parentElement;
      if (wrapper && wrapper.nextSibling) {
        wrapper.parentNode.insertBefore(btn, wrapper.nextSibling);
      } else if (wrapper) {
        wrapper.parentNode.appendChild(btn);
      } else {
        container.parentNode.insertBefore(btn, container.nextSibling);
      }
      btn.style.display = 'block';
      btn.style.marginTop = '6px';
      btn.style.marginLeft = '0';
    }
  }

  // Handle active user interaction: protect specifically focused/edited inputs
  function handleUserInteractionStart(e) {
    lastUserActivityAt = Date.now();
    consecutiveStuckPolls = 0;
    const target = e.target;
    if (!target) return;
    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') {
      target.dataset.speedfillUserEdited = 'true';
    }
  }

  function handleUserManualInput(e) {
    lastUserActivityAt = Date.now();
    consecutiveStuckPolls = 0;
    if (e && !e.isTrusted) return;

    const el = e.target;
    if (!el) return;

    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') {
      el.dataset.speedfillUserEdited = 'true';
    }
    const wrapper = el.closest('[class*="FormGroup"], .ia-Questions-item, div[class*="Question"]');

    if (!window.SpeedFillMatcher?.isSearchInput(el)) {
      if (wrapper && !wrapper.dataset.speedfillSaveInjected) {
        setTimeout(() => injectSaveButton(wrapper, el.tagName === 'INPUT' ? el : null), 200);
      } else if (el.type !== 'radio' && el.type !== 'checkbox' && el.tagName !== 'DIV' && !el.dataset.speedfillSaveInjected) {
        setTimeout(() => injectSaveButton(el), 200);
      }
    }

    const appContainer = window.SpeedFillMatcher?.getAppContainer() || document.querySelector('[data-testid="ia-container"], #ia-container, div[role="dialog"]');
    if (!appContainer) return;

    const remainingUnmatched = checkUnmatchedUnfilledFields(appContainer);

    if (remainingUnmatched === 0 && activeProfile?.autoApplierSettings?.autoAdvanceStep !== false) {
      const hasUnsaved = appContainer.querySelectorAll('.speedfill-save-btn:not(.saved)').length > 0;
      if (hasUnsaved) return;
      const delay = activeProfile?.autoApplierSettings?.stepDelayMs || 500;
      clearTimeout(window._speedfillAdvanceTimer);
      window._speedfillAdvanceTimer = setTimeout(() => clickContinueButton(appContainer), delay);
    }
  }

  function attachInteractiveAutoAdvanceListeners(containerArg) {
    const appContainer = containerArg || window.SpeedFillMatcher?.getAppContainer() || document.querySelector('[data-testid="ia-container"], #ia-container, div[role="dialog"]');
    if (!appContainer) return;

    if (appContainer.dataset.speedfillListenersAttached) return;

    appContainer.addEventListener('focusin', handleUserInteractionStart, true);
    appContainer.addEventListener('change', handleUserManualInput);
    appContainer.addEventListener('input', handleUserManualInput);
    appContainer.addEventListener('click', (e) => {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.type === 'radio' || e.target.type === 'checkbox')) {
        setTimeout(() => handleUserManualInput(e), 100);
      }
    });

    appContainer.dataset.speedfillListenersAttached = 'true';
  }

  /**
   * Autonomous fill & advance on current application step
   */
  function fillCurrentForm() {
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

    const prof = activeProfile;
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

    // 4. Text inputs, email, tel, number, textarea
    const inputs = container.querySelectorAll(
      'input[type="text"], input[type="email"], input[type="tel"], input[type="number"], input:not([type]), textarea'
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

        // 🛡️ GUARD 4: Date Field Protection
        // If this is a date field, convert text answers like "Immediate to 15 Days" into a valid date!
        if (isDateField(input)) {
          fillVal = getValidDateForInput(input, fillVal);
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

    const filled = fillCurrentForm();
    const delay = Math.max(800, (settings?.stepDelayMs || 1200));
    await new Promise(r => setTimeout(r, delay));

    if (isApplicationSubmitted(container)) {
      await reportApplicationSubmitted();
      closeModal();
      return { handled: true, action: 'submitted', filled };
    }

    const effSettings = settings || prof?.autoApplierSettings || activeProfile?.autoApplierSettings || {};
    const autoSubmit = effSettings.autoSubmit !== false;
    const pauseOnUnmatched = effSettings.pauseOnUnmatchedFields !== false;
    if (autoSubmit && (!pauseOnUnmatched || checkUnmatchedUnfilledFields(container) === 0) && !checkCaptcha()) {
      const submitClicked = clickSubmitButton(container);
      if (submitClicked) {
        await new Promise(r => setTimeout(r, 1500));
        if (isApplicationSubmitted(container)) {
          await reportApplicationSubmitted();
        }
        return { handled: true, action: 'submitted', filled };
      }
    }

    const advanced = clickContinueButton(container);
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
