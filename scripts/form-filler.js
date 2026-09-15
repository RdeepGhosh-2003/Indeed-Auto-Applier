/**
 * Indeed Auto-Applier - Autonomous Form Filler Engine (v1.1.6)
 * Autonomous multi-step form completion, checkbox & shift group selection,
 * smart radio answering, CV/resume auto-selection and auto-advance,
 * custom dropdown handling, interactive auto-learning,
 * ironclad anti-overwrite protection for user-edited/date fields, and submit monitor.
 */

(function() {
  let hasNotifiedCaptcha = false;
  let activeProfile = null;
  let isObserverActive = false;
  let currentJobTitle = 'Unknown Role';
  let currentCompany = 'Unknown Company';
  const originalDocumentTitle = document.title || 'Indeed Job Application';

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
        activeProfile = changes.userProfile.newValue;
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
    const appContainer = containerArg || window.SpeedFillMatcher?.getAppContainer();
    const scope = appContainer || document;

    const titleEl = scope.querySelector('.ia-JobHeader-title, h1, h2, [class*="jobTitle"]');
    const companyEl = scope.querySelector('.ia-JobHeader-company, [class*="companyName"]');

    if (titleEl && titleEl.textContent) {
      const txt = titleEl.textContent.trim();
      if (!txt.toLowerCase().includes('review') && !txt.toLowerCase().includes('add a resume') && txt.length > 3) {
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
      let parsedTitle = pageTitle.replace(' - Indeed', '').replace('Apply for ', '').replace('Apply: ', '').trim();

      if (parsedTitle.includes(' at ')) {
        const parts = parsedTitle.split(' at ');
        if (currentCompany === 'Unknown Company') currentCompany = parts.pop().trim();
        if (currentJobTitle === 'Unknown Role') currentJobTitle = parts.join(' at ').trim();
      } else if (parsedTitle.includes(' - ')) {
        const parts = parsedTitle.split(' - ');
        if (currentCompany === 'Unknown Company') currentCompany = parts.pop().trim();
        if (currentJobTitle === 'Unknown Role') currentJobTitle = parts.join(' - ').trim();
      } else if (parsedTitle && !parsedTitle.toLowerCase().includes('job search')) {
        if (currentJobTitle === 'Unknown Role') currentJobTitle = parsedTitle;
      }
    }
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
      const numMatch = valStr.match(/\d+/);
      if (numMatch) {
        const days = parseInt(numMatch[0], 10);
        if (days > 0 && days <= 90) {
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
      const header = group.querySelector('legend, h1, h2, h3, h4, [class*="label"], [class*="title"], p, span');
      if (header) questionText = header.textContent.toLowerCase().trim();

      let targetRadio = null;

      // 1. Commute / Relocate
      if (window.SpeedFillMatcher?.isOfficeOrCommuteQuestion(questionText)) {
        targetRadio = radios.find(r => {
          const txt = getRadioLabelText(r, group);
          return txt.includes('yes') || txt.includes('relocate') || txt.includes('commute');
        });
      }

      // 2. City / Location
      if (!targetRadio && (questionText.includes('located in') || questionText.includes('live in') || questionText.includes('based in'))) {
        const matchesCity = userCity ? questionText.includes(userCity) : false;
        targetRadio = radios.find(r => {
          const txt = getRadioLabelText(r, group);
          return matchesCity ? txt.includes('yes') : txt.includes('no');
        });
      }

      // 3. Screening QA Bank keywords
      if (!targetRadio && prof.screening && Array.isArray(prof.screening)) {
        for (const item of prof.screening) {
          if (!item.keywords || !item.answer) continue;
          const kws = item.keywords.toLowerCase().split(/[,/|]/).map(k => k.trim());
          if (kws.some(kw => kw && questionText.includes(kw))) {
            const ansLower = item.answer.toLowerCase();
            targetRadio = radios.find(r => {
              const txt = getRadioLabelText(r, group);
              return txt.includes(ansLower) || ansLower.includes(txt);
            });
            if (targetRadio) break;
          }
        }
      }

      // 4. Default yes / no fallback for eligibility
      if (!targetRadio) {
        if (questionText.includes('authorized') || questionText.includes('eligible') || questionText.includes('background check') || questionText.includes('18 years')) {
          targetRadio = radios.find(r => getRadioLabelText(r, group).includes('yes'));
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

      // 1. Shift Availability / Schedule Questions
      const isShiftQuestion = questionText.includes('shift') || questionText.includes('schedule') ||
                              questionText.includes('availability') || questionText.includes('hours') ||
                              checkboxes.some(cb => getCheckboxLabelText(cb, group).includes('shift'));

      if (isShiftQuestion) {
        let matchedShift = false;
        if (prof.screening && Array.isArray(prof.screening)) {
          for (const item of prof.screening) {
            if (!item.keywords || !item.answer) continue;
            const kws = item.keywords.toLowerCase().split(/[,/|]/).map(k => k.trim());
            if (kws.some(kw => kw && (questionText.includes(kw) || kw.includes('shift')))) {
              const ansLower = item.answer.toLowerCase();
              checkboxes.forEach(cb => {
                const label = getCheckboxLabelText(cb, group);
                if (label && (ansLower.includes(label) || label.includes(ansLower) || ansLower.includes('yes') || ansLower.includes('any') || ansLower.includes('all') || ansLower.includes('flexible'))) {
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
            if (label.includes('shift') || label.includes('day') || label.includes('night') || label.includes('morning') || label.includes('rotating') || label.includes('flexible') || checkboxes.length === 1) {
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
            const firstCb = checkboxes[0];
            if (window.SpeedFillMatcher?.setNativeCheckboxRadio) {
              window.SpeedFillMatcher.setNativeCheckboxRadio(firstCb, true);
            } else {
              firstCb.click();
            }
            count++;
          }
        }
        return;
      }

      // 2. Agreements, Declarations, Consents, Terms
      const isAgreement = questionText.includes('agree') || questionText.includes('acknowledge') ||
                          questionText.includes('consent') || questionText.includes('certif') ||
                          questionText.includes('confirm') || questionText.includes('declaration') ||
                          checkboxes.some(cb => {
                            const l = getCheckboxLabelText(cb, group);
                            return l.includes('agree') || l.includes('acknowledge') || l.includes('certif') || l.includes('consent') || l.includes('confirm');
                          });

      if (isAgreement) {
        checkboxes.forEach(cb => {
          if (window.SpeedFillMatcher?.setNativeCheckboxRadio) {
            window.SpeedFillMatcher.setNativeCheckboxRadio(cb, true);
          } else {
            cb.click();
          }
          count++;
        });
        return;
      }

      // 3. Screening QA Bank keywords
      if (prof.screening && Array.isArray(prof.screening)) {
        let matched = false;
        for (const item of prof.screening) {
          if (!item.keywords || !item.answer) continue;
          const kws = item.keywords.toLowerCase().split(/[,/|]/).map(k => k.trim());
          if (kws.some(kw => kw && questionText.includes(kw))) {
            const ansLower = item.answer.toLowerCase();
            checkboxes.forEach(cb => {
              const label = getCheckboxLabelText(cb, group);
              if (label && (ansLower.includes(label) || label.includes(ansLower) || ansLower.includes('yes'))) {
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
    if (!appContainer) return false;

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

    // 1. Standard Inputs
    const inputs = appContainer.querySelectorAll('input[type="text"], input[type="email"], input[type="tel"], input[type="number"], input:not([type]), textarea, select');
    inputs.forEach(el => {
      if ((el.offsetWidth === 0 && el.offsetHeight === 0) || el.disabled || el.readOnly) return;
      if (window.SpeedFillMatcher?.isNonApplicationInput(el)) return;

      const isSelect = el.tagName.toLowerCase() === 'select';
      const valStr = el.value !== null && el.value !== undefined ? String(el.value) : '';
      const isValEmpty = isSelect ? (!el.value || el.value === '') : !valStr.trim();

      if (isValEmpty) {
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
      if (text.includes('select ') || text === 'select' || text.includes('choose ')) {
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

        if (!radios.some(r => r.checked)) {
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
    if (!appContainer) return false;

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
    const buttons = Array.from(document.querySelectorAll('button, a[role="button"], input[type="submit"], div[role="button"]'));
    const submitBtn = buttons.find(b => {
      if (b.offsetWidth === 0 && b.offsetHeight === 0) return false;
      const testId = (b.getAttribute('data-testid') || '').toLowerCase();
      const aria = (b.getAttribute('aria-label') || '').toLowerCase();
      const text = (b.textContent || b.innerText || b.value || '').toLowerCase().trim();
      const isDisabled = b.disabled || b.getAttribute('aria-disabled') === 'true' || b.classList.contains('disabled');

      return (
        testId.includes('submit') || aria.includes('submit') ||
        text === 'submit your application' || text === 'submit application' ||
        text.includes('submit your application') || text.includes('submit application')
      ) && !isDisabled;
    });

    if (submitBtn) {
      console.log('[Indeed Auto-Applier] Auto-submitting application...');
      triggerClick(submitBtn);
      return true;
    }
    return false;
  }

  function checkCaptcha() {
    const hasCaptchaEl = document.querySelector('iframe[src*="recaptcha"], iframe[title*="recaptcha"], .g-recaptcha, [class*="captcha"], [id*="captcha"]');
    const bodyText = (document.body?.innerText || '');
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
    checkCaptcha();

    if (window._captchaMonitorInterval) clearInterval(window._captchaMonitorInterval);

    window._captchaMonitorInterval = setInterval(() => {
      checkCaptcha();

      const appContainer = containerArg || window.SpeedFillMatcher?.getAppContainer() || document.querySelector('[data-testid="ia-container"], #ia-container, div[role="dialog"]');
      if (!appContainer) return;

      const autoSubmit = activeProfile?.autoApplierSettings?.autoSubmit !== false;
      if (autoSubmit) {
        // Try to submit FIRST. If Indeed enabled the submit button, application is ready.
        const submitted = clickSubmitButton(appContainer);
        if (submitted) {
          clearInterval(window._captchaMonitorInterval);
          return;
        }

        // Enforce pause guards for intermediate steps if pauseOnUnmatchedFields is enabled
        const pauseOnUnmatched = activeProfile?.autoApplierSettings?.pauseOnUnmatchedFields !== false;
        if (pauseOnUnmatched) {
          const unmatched = checkUnmatchedUnfilledFields(appContainer);
          if (unmatched > 0) return;
        }
      }
    }, 150);
  }

  function isApplicationSubmitted(container) {
    const scope = container || document;
    const text = (scope.innerText || scope.textContent || '').toLowerCase();

    const confirmations = [
      'your application has been submitted',
      'application submitted',
      'your application was sent',
      'application has been sent',
      'you applied to this job',
      'thank you for applying',
      'successfully applied'
    ];

    if (confirmations.some(c => text.includes(c))) {
      return true;
    }

    const successBadge = scope.querySelector('[data-testid="ia-SuccessView"], .ia-SuccessView, [aria-label*="Application submitted"]');
    if (successBadge) return true;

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
      } else {
        answerText = targetInput.value;
      }

      if (!answerText) {
        btn.innerHTML = '❌ Empty';
        setTimeout(() => btn.innerHTML = '💾 Save to SpeedFill', 1500);
        return;
      }

      chrome.storage.local.get(['userProfile'], (res) => {
        const p = res?.userProfile || activeProfile || {};
        if (!p.screening) p.screening = [];
        p.screening.push({ keywords: questionText, answer: answerText });
        chrome.storage.local.set({ userProfile: p }, () => {
          activeProfile = p;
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
    const target = e.target;
    if (!target) return;
    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') {
      target.dataset.speedfillUserEdited = 'true';
    }
  }

  function handleUserManualInput(e) {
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
    const prof = activeProfile;
    const container = window.SpeedFillMatcher?.getAppContainer() || document.querySelector('[data-testid="ia-container"], #ia-container, div[role="dialog"]');
    if (!container || !prof) return 0;

    if (isApplicationSubmitted(container)) {
      return 0;
    }

    extractJobDetailsEarly(container);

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
    }

    // Attach interactive auto-advance listeners and Save buttons
    attachInteractiveAutoAdvanceListeners(container);

    // 5. Evaluate unmatched fields and auto-advance / submit
    const stepDelay = activeProfile?.autoApplierSettings?.stepDelayMs !== undefined ? activeProfile.autoApplierSettings.stepDelayMs : 600;
    const runUnmatchedCheck = () => {
      const unmatchedCount = checkUnmatchedUnfilledFields(container);

      // Check for submit button
      if (activeProfile?.autoApplierSettings?.autoSubmit !== false) {
        setTimeout(() => clickSubmitButton(container), stepDelay);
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
    const prof = profile || activeProfile;
    const container = window.SpeedFillMatcher?.getAppContainer() || document.querySelector('[data-testid="ia-container"], #ia-container, div[role="dialog"], form');
    if (!container) return { handled: false, reason: 'no_container' };

    if (checkCaptcha()) {
      return { handled: true, action: 'captcha_detected' };
    }

    if (isApplicationSubmitted(container)) {
      closeModal();
      return { handled: true, action: 'submitted' };
    }

    const filled = fillCurrentForm();
    const delay = Math.max(800, (settings?.stepDelayMs || 1200));
    await new Promise(r => setTimeout(r, delay));

    if (isApplicationSubmitted(container)) {
      closeModal();
      return { handled: true, action: 'submitted', filled };
    }

    const submitClicked = clickSubmitButton(container);
    if (submitClicked) {
      await new Promise(r => setTimeout(r, 1500));
      return { handled: true, action: 'submitted', filled };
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

  // Cross-frame runtime message listener
  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === 'IA_FILL_AND_ADVANCE') {
      handleStepFillAndAdvance(request.profile, request.settings)
        .then(res => sendResponse(res))
        .catch(err => sendResponse({ handled: false, error: err.message }));
      return true;
    }

    if (request.action === 'IA_CHECK_STATUS') {
      const container = window.SpeedFillMatcher?.getAppContainer() || document.querySelector('[data-testid="ia-container"], #ia-container, div[role="dialog"], form');
      sendResponse({
        hasContainer: !!container,
        isSubmitted: isApplicationSubmitted(container),
        hasCaptcha: checkCaptcha()
      });
      return true;
    }

    if (request.action === 'IA_CLOSE_MODAL') {
      closeModal();
      sendResponse({ ok: true });
      return true;
    }
  });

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
  loadProfile(() => {
    setupDOMObserver();
    setTimeout(fillCurrentForm, 200);
    setTimeout(fillCurrentForm, 600);
    setTimeout(fillCurrentForm, 1200);
    monitorCaptchaAndSubmit();
  });

  window.IndeedAutoFormFiller = {
    fillCurrentStep: fillCurrentForm,
    fillCurrentForm,
    advanceOrSubmit: async (container) => {
      const submitted = clickSubmitButton(container);
      if (submitted) return { action: 'submitted' };
      const advanced = clickContinueButton(container);
      if (advanced) return { action: 'advanced' };
      return { action: 'none' };
    },
    clickContinueButton,
    clickSubmitButton,
    handleStepFillAndAdvance,
    checkCaptcha,
    isApplicationSubmitted,
    closeModal,
    loadProfile
  };

  console.log('[Indeed Auto-Applier] Autonomous Form Filler engine loaded.');
})();
