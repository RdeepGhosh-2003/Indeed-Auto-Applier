/**
 * Indeed SpeedFill - Matcher Module
 * Sub-10ms Fuzzy Label & Field Identifier Engine
 */

(function() {
  const CONTAINER_SELECTORS = [
    '[data-testid="ia-container"]',
    '[data-testid="ia-modal"]',
    '[data-testid="ia-JobApplication"]',
    'main#ia-container',
    '#ia-container',
    'div[role="dialog"][aria-modal="true"]',
    'div[role="dialog"]',
    '[data-testid*="application"]',
    '[data-testid*="smartapply"]',
    'div.ia-BasePage',
    'div.ia-Container',
    'form#ia-Form',
    'form[id*="ia"]',
    'form[class*="ia-"]',
    'div[class*="ia-Form"]',
    'div[class*="ia-Application"]',
    '[class*="ia-Form"]',
    '[class*="ia-Application"]',
    'form[action*="apply"]',
    'div.ia-Questions'
  ];

  const EXCLUDED_CONTAINER_SELECTORS = [
    '[data-gnav-element]',
    '[data-gnav-region]',
    '[data-gnav-container]',
    'header',
    'nav',
    '[role="navigation"]',
    '#gnav-header',
    '#gnav-header-container',
    '#gnav-footer',
    'footer',
    '[role="contentinfo"]',
    'div[class*="gnav"]',
    'div[class*="GNav"]',
    'header[class*="gnav"]',
    'footer[class*="gnav"]',
    '#jobsearch',
    'form[role="search"]',
    'form[action*="/jobs"]',
    '.jobsearch-SearchBox',
    'div[class*="SearchBox"]',
    'div[class*="searchBox"]',
    '#jobalert-form',
    'form[class*="jobalert"]',
    'div[class*="JobAlert"]',
    'form[action*="/cmp"]',
    'form[action*="/salaries"]',
    'div[id*="signin"]',
    'div[class*="auth-modal"]',
    'form[action*="/account"]',
    '#feedback-form',
    'div[class*="feedback-modal"]'
  ];

  const EXCLUDED_ELEMENT_IDS = new Set([
    'text-input-what',
    'text-input-where',
    'jobsearch-q',
    'jobsearch-l',
    'q',
    'l',
    'jobalert-email',
    'feedback-input',
    'user-email-signin',
    'indeed-search-fill-btn'
  ]);

  const EXCLUDED_ELEMENT_NAMES = new Set([
    'q',
    'l',
    'radius',
    'from',
    'filter',
    'sort',
    'search',
    'feedback'
  ]);

  // Field dictionary mapping label keywords to profile paths
  // Specific compound keys come BEFORE generic single-word keys
  const FIELD_MAPPINGS = [
    // Target Role (Specific compound keys)
    { keys: ['target job title', 'desired job title', 'target role', 'desired position', 'desired role', 'role applying for', 'job title showing relevant experience'], path: 'work.targetRole.jobTitle' },
    { keys: ['target location', 'preferred location', 'desired city'], path: 'work.targetRole.targetLocation' },
    { keys: [
        'expected fixed ctc', 'expected fixed', 'expected ctc', 'expected salary',
        'desired salary', 'expected compensation', 'salary expectation',
        'please share your expected salary', 'share your expected salary',
        'what is your expected salary', 'expected annual salary', 'expected monthly salary'
      ], path: 'work.targetRole.expectedSalary' },
    // Specific compound keys (bare 'notice', 'qualification', 'degree' live in Pass 3 fallback)
    { keys: ['notice period', 'how soon can you start'], path: 'work.targetRole.noticePeriod' },

    // Current Role (Specific compound keys)
    { keys: ['current job title', 'present position', 'recent job title', 'current role'], path: 'work.currentRole.jobTitle' },
    { keys: ['current company', 'present company', 'company name'], path: 'work.currentRole.company' },
    { keys: ['years of experience', 'years experience', 'total experience', 'experience in years'], path: 'work.currentRole.yearsExperience' },
    { keys: [
        'current fixed ctc', 'current fixed', 'fixed ctc', 'current ctc', 'current salary',
        'present salary', 'current compensation', 'please share your current salary',
        'share your current salary', 'what is your current salary', 'current annual salary', 'current monthly salary'
      ], path: 'work.currentRole.currentSalary' },

    // Personal Details (Specific compound keys)
    { keys: ['first name', 'given name'], path: 'personal.firstName' },
    { keys: ['last name', 'surname', 'family name'], path: 'personal.lastName' },
    { keys: ['full name'], path: 'personal.fullName' },
    { keys: ['email address'], path: 'personal.email' },
    { keys: ['contact number', 'phone number', 'mobile number'], path: 'personal.phone' },
    { keys: ['current city'], path: 'personal.city' },
    { keys: ['linkedin profile', 'linkedin url', 'personal website', 'portfolio website'], path: 'personal.linkedin' },

    // Education (Specific compound keys)
    { keys: ['highest qualification', 'highest degree', 'education level'], path: 'education.degree' },
    { keys: ['field of study', 'stream', 'specialization'], path: 'education.major' },
    { keys: ['graduation year', 'year of completion', 'passing year'], path: 'education.graduationYear' },

    // Generic Single-Word Keys (Fallback)
    { keys: ['job title', 'title', 'role', 'designation', 'position'], path: 'work.currentRole.jobTitle' },
    { keys: ['company', 'employer', 'organization'], path: 'work.currentRole.company' },
    { keys: ['notice', 'availability'], path: 'work.targetRole.noticePeriod' },
    { keys: ['name'], path: 'personal.fullName' },
    { keys: ['email'], path: 'personal.email' },
    { keys: ['phone', 'mobile'], path: 'personal.phone' },
    { keys: ['city', 'location'], path: 'personal.city' },
    { keys: ['state', 'province'], path: 'personal.state' },
    { keys: ['country'], path: 'personal.country' },
    { keys: ['linkedin', 'website'], path: 'personal.linkedin' },
    { keys: ['github', 'portfolio'], path: 'personal.github' },
    { keys: ['degree', 'qualification'], path: 'education.degree' },
    { keys: ['major'], path: 'education.major' },
    { keys: ['university', 'college', 'school', 'institution'], path: 'education.university' }
  ];

  /**
   * Check if element is inside an excluded parent container
   */
  function isInsideExcludedContainer(el) {
    if (!el) return false;
    for (const selector of EXCLUDED_CONTAINER_SELECTORS) {
      if (el.closest && el.closest(selector)) return true;
    }
    return false;
  }

  /**
   * Get active job application container
   */
  function getAppContainer() {
    const EXCLUDED_CHILD_FORMS = '#feedback-form, #jobalert-form, form[class*="jobalert"], div[class*="auth-modal"], form[action*="/account"], form[action*="/cmp"], form[action*="/salaries"]';
    for (const selector of CONTAINER_SELECTORS) {
      const candidates = document.querySelectorAll(selector);
      for (const container of candidates) {
        if (!container) continue;
        
        // 🚨 THE HOLY GRAIL FIX: Completely ignore hidden Ghost Containers from previous React steps
        if (container.offsetWidth === 0 && container.offsetHeight === 0) continue; 
        
        if (isInsideExcludedContainer(container)) continue;
        if (container.querySelector(EXCLUDED_CHILD_FORMS) !== null) continue;
        return container;
      }
    }

    // Support both iframe and direct full-tab application URLs
    const href = (typeof window !== 'undefined' && window.location && window.location.href) ? window.location.href : '';
    if (isApplyWizardUrl(href)) {
      const mainEl = document.querySelector('main, #ia-container, [role="main"], form');
      if (mainEl && (mainEl.offsetWidth > 0 || mainEl.offsetHeight > 0)) return mainEl;
      return document.body;
    }

    // Fallback if application question elements exist on the page
    if (document.querySelector('.ia-Questions-item, [data-testid^="ia-"], .ia-BasePage, div[class^="ia-"], div[class*=" ia-"]')) {
      const mainEl = document.querySelector('main, #ia-container, [role="main"]');
      if (mainEl && (mainEl.offsetWidth > 0 || mainEl.offsetHeight > 0)) return mainEl;
      return document.body;
    }

    return null;
  }

  /**
   * Check if element is a non-application input or search bar
   */
  function isNonApplicationInput(el) {
    if (!el) return true;

    if (isInsideExcludedContainer(el)) return true;

    const id = (el.id || '').toLowerCase();
    const name = (el.name || '').toLowerCase();
    const role = (el.getAttribute ? (el.getAttribute('role') || '') : '').toLowerCase();

    if (EXCLUDED_ELEMENT_IDS.has(id)) return true;
    if (EXCLUDED_ELEMENT_NAMES.has(name)) return true;
    if (role === 'searchbox') return true;

    if (el.hasAttribute && (el.hasAttribute('data-gnav-element') || el.hasAttribute('data-gnav-region'))) {
      return true;
    }

    const placeholder = (el.placeholder || (el.getAttribute ? (el.getAttribute('placeholder') || '') : '')).toLowerCase();
    const ariaLabel = (el.getAttribute ? (el.getAttribute('aria-label') || '') : '').toLowerCase();

    if (
      ariaLabel.includes('search job') ||
      ariaLabel.includes('search location') ||
      ariaLabel.includes('search title') ||
      ariaLabel.includes('search position') ||
      ariaLabel.startsWith('search') ||
      placeholder.includes('job title') ||
      placeholder.includes('city, state') ||
      placeholder.includes('keywords') ||
      placeholder.includes('search jobs') ||
      placeholder.includes('search location')
    ) {
      return true;
    }

    return false;
  }

  /**
   * Check if element is a search input
   */
  function isSearchInput(el) {
    if (!el) return false;
    if (isNonApplicationInput(el)) return true;
    const searchForm = el.closest ? el.closest('form[role="search"], .jobsearch-SearchBox, nav, header') : null;
    if (searchForm) return true;
    return false;
  }

  /**
   * Helper to safely extract nested value from object path
   */
  function getNestedValue(obj, path) {
    if (!obj || !path) return null;
    const keys = path.split('.');
    let current = obj;
    for (const key of keys) {
      if (current[key] === undefined || current[key] === null) return null;
      current = current[key];
    }
    return current;
  }

  /**
   * Detect whether an element is an error message, alert badge, or validation notice
   */
  function isErrorOrAlertElement(node) {
    if (!node) return false;
    const cls = (node.className || '').toString().toLowerCase();
    const role = (node.getAttribute ? (node.getAttribute('role') || '') : '').toLowerCase();
    const id = (node.id || '').toLowerCase();
    if (
      cls.includes('error') || cls.includes('alert') || cls.includes('invalid') || cls.includes('feedback') ||
      role === 'alert' || id.includes('error') || id.includes('alert')
    ) {
      return true;
    }
    const txt = (node.textContent || '').toLowerCase();
    if (
      txt.includes('to continue') ||
      txt.includes('choose an option') ||
      txt.includes('answer this question') ||
      txt.includes('please answer')
    ) {
      return true;
    }
    return false;
  }

  /**
   * Find label text associated with a given input element
   */
  function getElementLabelText(el) {
    let labelTexts = [];

    // 1. Explicit <label for="id">
    if (el.id) {
      const labelEl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (labelEl && !isErrorOrAlertElement(labelEl)) labelTexts.push(labelEl.textContent);
    }

    // 2. Parent <label>
    const parentLabel = el.closest ? el.closest('label') : null;
    if (parentLabel && !isErrorOrAlertElement(parentLabel)) {
      labelTexts.push(parentLabel.textContent);
    }

    // 3. Preceding / Nearby sibling header or legend or aria-labelledby
    const ariaLabelledBy = el.getAttribute ? el.getAttribute('aria-labelledby') : null;
    if (ariaLabelledBy) {
      const ids = ariaLabelledBy.trim().split(/\s+/);
      for (const id of ids) {
        if (id) {
          const target = document.getElementById(id);
          if (target && !isErrorOrAlertElement(target) && target.textContent) {
            labelTexts.push(target.textContent);
          }
        }
      }
    }

    // 4. aria-label, placeholder, name, id, and data-testid
    if (el.getAttribute && el.getAttribute('aria-label')) labelTexts.push(el.getAttribute('aria-label'));
    if (el.getAttribute && el.getAttribute('data-testid')) labelTexts.push(el.getAttribute('data-testid'));
    if (el.placeholder) labelTexts.push(el.placeholder);
    if (el.name) labelTexts.push(el.name);
    if (el.id) labelTexts.push(el.id);

    // 5. Closest container section header / legend / question title
    if (el.closest) {
      const container = el.closest('.ia-FormGroup, .ia-Questions-item, [data-testid*="question"], fieldset, div[class*="Question"], div[class*="FormGroup"], div[class*="field"]');
      if (container) {
        // Check aria-labelledby on container
        const cAriaLabelledBy = container.getAttribute('aria-labelledby');
        if (cAriaLabelledBy) {
          const ids = cAriaLabelledBy.trim().split(/\s+/);
          for (const id of ids) {
            const target = document.getElementById(id);
            if (target && !isErrorOrAlertElement(target) && target.textContent) {
              labelTexts.push(target.textContent);
            }
          }
        }

        const heading = container.querySelector(
          'legend, label:not([class*="error" i]), [class*="label" i]:not([class*="error" i]), [class*="title" i], [class*="header" i], [class*="question" i]:not([class*="error" i]), h1, h2, h3, h4, [id*="label" i]'
        );
        if (heading && !isErrorOrAlertElement(heading) && heading.textContent) {
          labelTexts.push(heading.textContent);
        } else {
          const fallbackCandidates = Array.from(container.querySelectorAll('label, [class*="label" i], [class*="header" i], [class*="title" i], [class*="question" i], p, span'))
            .filter(el2 => el2 !== el && !isErrorOrAlertElement(el2) && !el2.querySelector('input, select, textarea') && !el2.closest('label:has(input)'));
          if (fallbackCandidates.length > 0 && fallbackCandidates[0].textContent) {
            labelTexts.push(fallbackCandidates[0].textContent);
          }
        }
      }
    }

    // 6. Check previous sibling elements
    if (el.previousElementSibling && !isErrorOrAlertElement(el.previousElementSibling) && el.previousElementSibling.textContent) {
      labelTexts.push(el.previousElementSibling.textContent);
    }
    if (el.parentElement && el.parentElement.previousElementSibling && !isErrorOrAlertElement(el.parentElement.previousElementSibling) && el.parentElement.previousElementSibling.textContent) {
      labelTexts.push(el.parentElement.previousElementSibling.textContent);
    }

    let combined = labelTexts.join(' ').toLowerCase();
    // Strip validation error phrases from label text if they leaked in
    combined = combined.replace(/choose an option to continue\.?/gi, ' ');
    combined = combined.replace(/answer this question to continue\.?/gi, ' ');
    combined = combined.replace(/please answer this question\.?/gi, ' ');
    return combined.replace(/\s+/g, ' ').trim();
  }

  /**
   * Match an input element to user profile value
   */
  function matchField(el, profile) {
    if (!profile) return null;

    const id = (el.id || '').toLowerCase();
    const name = (el.name || '').toLowerCase();

    if (isSearchInput(el)) return null;

    const labelText = getElementLabelText(el);
    if (!labelText) return null;

    // Check direct dictionary mappings — split into specific compound keys (run before screening Q&A)
    // and generic single-word keys (run after screening Q&A as fallback)
    const SPECIFIC_CUTOFF = 18; // first 18 groups are compound/specific keys (through graduation year)
    const escapeRx = (s) => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const matchKeyWithBoundary = (text, key) => {
      const k = String(key || '').toLowerCase().trim();
      if (!k) return false;
      const left = k.startsWith('.') ? '(?:(?<![a-z0-9_])|(?<=\\basp)|(?<=\\bvb)|(?<=\\bado))' : '(?<![a-z0-9_])';
      const right = /[+#]$/.test(k) ? '(?![a-z_+#])' : '(?![a-z0-9_])';
      return new RegExp(`${left}${escapeRx(k)}${right}`, 'i').test(text);
    };

    const isUnsafeGenericMatch = (text, key) => {
      if (key === 'name' && /\b(?:reference'?s?|referee'?s?|father'?s?|mother'?s?|parent'?s?|spouse'?s?|husband'?s?|wife'?s?|guardian'?s?|manager'?s?|supervisor'?s?|boss'?s?|friend'?s?|colleague'?s?|emergency\s+contact|company|employer|organization|school|college|university|institution|institute|degree|course|project|product|file|domain|user|account|bank|branch|pet|middle|nick)\s+name\b/i.test(text)) {
        return true;
      }
      if (key === 'notice' && /\b(?:privacy|legal|copyright|cookie|compliance|termination|policy)\s+notice\b/i.test(text)) {
        return true;
      }
      if (key === 'state' && /\b(?:please\s+state|state\s+(?:your|the|why|how|any|whether|if)|united\s+states)\b/i.test(text)) {
        return true;
      }
      if ((key === 'role' || key === 'position') && /\b(?:this|our|the|that|why\s+.*?\bthis|interested\s+in\s+this|about\s+this|for\s+this)\s+(?:role|position)\b/i.test(text)) {
        return true;
      }
      if (key === 'title' && /\b(?:job\s+posting|project|article|book|document|thesis|paper)\s+title\b/i.test(text)) {
        return true;
      }
      if (key === 'degree' && /\b360[\s-]*degree\b/i.test(text)) {
        return true;
      }
      if (key === 'website' && /\b(?:company|employer|organization|organisation|client|business|firm|reference|corporate|current)\s+website\b/i.test(text)) {
        return true;
      }
      return false;
    };

    const tryMappings = (mappings) => {
      for (const mapping of mappings) {
        for (const key of mapping.keys) {
          if (matchKeyWithBoundary(labelText, key) && !isUnsafeGenericMatch(labelText, key)) {
            const val = getNestedValue(profile, mapping.path);
            if (val) return { value: val, confidence: 0.95, keyMatched: key };
          }
        }
      }
      return null;
    };

    // Pass 1: Specific compound keys
    const specificMatch = tryMappings(FIELD_MAPPINGS.slice(0, SPECIFIC_CUTOFF));
    if (specificMatch) return specificMatch;

    // Special fallback for expected salary if only current salary is set in profile
    if (
      /\b(?:expected|desired)\s+(?:salary|ctc)\b/i.test(labelText) &&
      profile.work?.currentRole?.currentSalary
    ) {
      return { value: profile.work.currentRole.currentSalary, confidence: 0.80, keyMatched: 'current salary fallback' };
    }

    // Pass 2: Screening Q&A bank (takes precedence over generic single-word keys)
    if (profile.screening && Array.isArray(profile.screening)) {
      const cleanLabelText = labelText.replace(/[^a-z0-9+#. ]/g, ' ').replace(/\s+/g, ' ').trim();
      const STOP_WORDS = new Set([
        'what', 'your', 'with', 'have', 'from', 'this', 'that', 'rate', 'how', 'are', 'you', 'the', 'for', 'and',
        'many', 'does', 'will', 'would', 'could', 'can', 'please', 'select', 'choose', 'enter', 'provide'
      ]);

      for (const item of profile.screening) {
        if (!item.keywords || !item.answer) continue;
        const keywords = item.keywords.toLowerCase().split(/[,/|]/).map(k => k.trim());
        for (const rawKw of keywords) {
          const kw = rawKw.replace(/[^a-z0-9+#. ]/g, ' ').replace(/\s+/g, ' ').trim();
          if (!kw || kw.length < 2) continue;

          // 1. Boundary-safe phrase match (prevents "c" matching "excel", "date" matching "start date", etc.)
          if (matchKeyWithBoundary(cleanLabelText, kw) || matchKeyWithBoundary(labelText, rawKw)) {
            return { value: item.answer, confidence: 0.95, keyMatched: kw };
          }

          // 2. Token overlap matching for multi-word questions with boundary checks
          const kwTokens = kw.split(' ').filter(t => t.length > 2 && !STOP_WORDS.has(t));
          if (kwTokens.length >= 2 && kwTokens.every(tok => matchKeyWithBoundary(cleanLabelText, tok))) {
            return { value: item.answer, confidence: 0.90, keyMatched: kw };
          }
        }
      }
    }

    // Pass 3: Generic single-word fallback keys
    const genericMatch = tryMappings(FIELD_MAPPINGS.slice(SPECIFIC_CUTOFF));
    if (genericMatch) return genericMatch;

    return null;
  }

  /**
   * Locate Indeed's global search bar container
   */
  function findSearchContainer(doc) {
    const scope = doc || (typeof document !== 'undefined' ? document : null);
    if (!scope) return null;
    return scope.querySelector('#jobsearch, form[role="search"], .jobsearch-SearchBox, form[action*="/jobs"]');
  }

  /**
   * Locate Indeed's What (q) and Where (l) search inputs
   */
  function getSearchInputs(containerOrDoc) {
    const scope = containerOrDoc || (typeof document !== 'undefined' ? document : null);
    if (!scope) return { whatInput: null, whereInput: null };

    const whatInput = scope.querySelector('#text-input-what, input[name="q"], #jobsearch-q, input[aria-label*="what" i]');
    const whereInput = scope.querySelector('#text-input-where, input[name="l"], #jobsearch-l, input[aria-label*="where" i]');

    return { whatInput, whereInput };
  }

  /**
   * Safely extract job title and target location from profile with fallback unwrap
   */
  function extractSearchFillData(profile) {
    if (!profile) return { jobTitle: '', targetLocation: '' };

    const jobTitle = String(
      profile.work?.targetRole?.jobTitle ||
      profile.work?.currentRole?.jobTitle ||
      profile.work?.recentJobTitle ||
      profile.recentJobTitle ||
      ''
    ).trim();

    const targetLocation = String(
      profile.work?.targetRole?.targetLocation ||
      profile.personal?.city ||
      profile.city ||
      ''
    ).trim();

    return { jobTitle, targetLocation };
  }

  /**
   * Check if location hostname is an indeed.com domain
   */
  function isIndeedPage(hostname) {
    if (!hostname) return false;
    const host = String(hostname).toLowerCase().trim().replace(/\.$/, '');
    return host === 'indeed.com' || host.endsWith('.indeed.com');
  }

  /**
   * Check if URL belongs to Indeed's standalone application wizard, confirmation, or auth flow
   */
  function isApplyWizardUrl(url) {
    if (!url) return false;
    try {
      const parsed = new URL(String(url));
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
      const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
      const path = parsed.pathname.toLowerCase();
      if (
        host === 'smartapply.indeed.com' ||
        host === 'ia.indeed.com' ||
        host === 'secure.indeed.com' ||
        host === 'indeedapply.com' ||
        host.endsWith('.indeedapply.com')
      ) {
        return true;
      }
      if (host === 'indeed.com' || host.endsWith('.indeed.com')) {
        return /^\/(?:beta\/indeedapply|post-apply|apply)(?:\/|$)/i.test(path);
      }
      return false;
    } catch (_) {
      return false;
    }
  }

  /**
   * Safely set value on HTMLInputElement using native property setter and dispatch React events
   */
  function setNativeInputValue(input, value) {
    if (!input || value === undefined || value === null) return false;
    const valueStr = String(value);
    if (input.value === valueStr) return false;

    let prototype = null;
    if (typeof window !== 'undefined') {
      if (input.tagName === 'TEXTAREA' && window.HTMLTextAreaElement) {
        prototype = window.HTMLTextAreaElement.prototype;
      } else if (input.tagName === 'SELECT' && window.HTMLSelectElement) {
        prototype = window.HTMLSelectElement.prototype;
      } else if (window.HTMLInputElement) {
        prototype = window.HTMLInputElement.prototype;
      }
    }
    
    const descriptor = prototype ? Object.getOwnPropertyDescriptor(prototype, 'value') : null;
    const setter = descriptor ? descriptor.set : null;

    if (setter) {
      setter.call(input, valueStr);
    } else {
      input.value = valueStr;
    }

    if (input._valueTracker && typeof input._valueTracker.setValue === 'function') {
      input._valueTracker.setValue('');
    }

    const EventClass = (typeof window !== 'undefined' && window.Event) ? window.Event : (typeof Event !== 'undefined' ? Event : null);
    if (EventClass && typeof input.dispatchEvent === 'function') {
      input.dispatchEvent(new EventClass('input', { bubbles: true }));
      input.dispatchEvent(new EventClass('change', { bubbles: true }));
      input.dispatchEvent(new EventClass('blur', { bubbles: true }));
    }

    return true;
  }

  /**
   * Normalize education degree / qualification into standard categories using word boundaries
   */
  function normalizeDegreeCategory(str) {
    if (!str) return null;
    const clean = String(str).toLowerCase().replace(/[^a-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!clean) return null;

    // Master's / Post Graduate (checked before Bachelor's to handle M.Tech / MBA cleanly)
    if (
      /\b(master|masters|m\s*tech|mtech|m\s*e|me|m\s*sc|msc|mca|m\s*com|mcom|m\s*a|ma|mba|ms|postgraduate|post\s*graduate|post\s*graduation)\b/i.test(clean)
    ) {
      return 'master';
    }

    // Doctorate
    if (/\b(ph\s*d|phd|doctorate|doctoral|doctor)\b/i.test(clean)) {
      return 'doctorate';
    }

    // Bachelor's / Graduation
    if (
      /\b(bachelor|bachelors|b\s*tech|btech|b\s*e|be|b\s*sc|bsc|bca|b\s*com|bcom|b\s*a|ba|bba|bs|undergraduate|graduation|graduate)\b/i.test(clean)
    ) {
      return 'bachelor';
    }

    // High School / Secondary
    if (
      /\b(12th|10th|high\s*school|secondary|higher\s*secondary|diploma|sslc|hsc)\b/i.test(clean)
    ) {
      return 'highschool';
    }

    return null;
  }

  /**
   * Normalize notice period into standard category keys using word boundaries
   */
  function normalizeNoticePeriod(str) {
    if (!str) return null;
    const clean = String(str).toLowerCase().replace(/[^a-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!clean) return null;

    if (
      /\b(immediate|immediately|available\s*now|serving\s*notice|no\s*notice|0\s*days?|0\s*15|less\s*than\s*15)\b/i.test(clean)
    ) {
      return 'immediate';
    }

    if (/\b(15\s*days?|2\s*weeks?|15\s*30)\b/i.test(clean)) {
      return '15days';
    }

    if (/\b(30\s*days?|1\s*months?|4\s*weeks?)\b/i.test(clean)) {
      return '30days';
    }

    if (/\b(60\s*days?|2\s*months?|8\s*weeks?)\b/i.test(clean)) {
      return '60days';
    }

    if (/\b(90\s*days?|3\s*months?|12\s*weeks?)\b/i.test(clean)) {
      return '90days';
    }

    return null;
  }

  /**
   * Normalize skill proficiency ratings into 4 standard levels
   */
  function normalizeProficiencyLevel(str) {
    if (!str) return null;
    const clean = String(str).toLowerCase().replace(/[^a-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!clean) return null;

    if (/\b(beginner|basic|novice|elementary|1|0\s*1\s*year)\b/i.test(clean)) {
      return 'beginner';
    }

    if (/\b(intermediate|medium|competent|moderate|2|3|2\s*3\s*years?)\b/i.test(clean)) {
      return 'intermediate';
    }

    if (/\b(advanced|proficient|experienced|senior|4|4\s*5\s*years?)\b/i.test(clean)) {
      return 'advanced';
    }

    if (/\b(expert|master|lead|5|5\s*\+\s*years?|6\s*\+\s*years?)\b/i.test(clean)) {
      return 'expert';
    }

    return null;
  }

  function isProficiencyQuestion(text) {
    if (!text) return false;
    const t = String(text).toLowerCase();
    return t.includes('proficiency') || t.includes('rate your') || t.includes('rating') || t.includes('skill level') || t.includes('how would you rate') || t.includes('level of expertise');
  }

  function isOfficeOrCommuteQuestion(text) {
    if (!text) return false;
    const t = String(text).toLowerCase();
    return t.includes('office') || t.includes('work from') || t.includes('commute') || t.includes('relocate') || t.includes('on-site') || t.includes('hybrid') || t.includes('in-person') || t.includes('days/week');
  }

  /**
   * Safely set checked state on HTMLInputElement (checkbox or radio) and trigger synthetic React events
   */
  function setNativeCheckboxRadio(el, checked = true) {
    if (!el) return false;
    if (el.checked === checked) return true;

    try {
      const descriptor = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'checked');
      if (descriptor && descriptor.set) {
        descriptor.set.call(el, checked);
      } else {
        el.checked = checked;
      }
    } catch (_) {
      el.checked = checked;
    }

    try {
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } catch (_) {
      el.click();
    }
    return true;
  }

  const SpeedFillMatcher = {
    matchField,
    getElementLabelText,
    isSearchInput,
    getAppContainer,
    isInsideExcludedContainer,
    isNonApplicationInput,
    isErrorOrAlertElement,
    findSearchContainer,
    getSearchInputs,
    extractSearchFillData,
    isIndeedPage,
    isApplyWizardUrl,
    setNativeInputValue,
    setNativeCheckboxRadio,
    normalizeDegreeCategory,
    normalizeNoticePeriod,
    normalizeProficiencyLevel,
    isProficiencyQuestion,
    isOfficeOrCommuteQuestion
  };

  if (typeof window !== 'undefined') {
    window.SpeedFillMatcher = SpeedFillMatcher;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = SpeedFillMatcher;
  }
})();
