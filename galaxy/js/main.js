// Galaxy — Main controller.
// Dual-scale pixel-art spiral galaxy + living neuron star systems +
// clickable story words, "Follow the thought", full keyboard & switch-device parity,
// toggleable accessible Black Hole, calm photosensitivity mode, high-contrast +/- shapes,
// and polite Screen Reader narration.

import { GalaxyEngine } from './wasm-engine.js';
import { GalaxyLayout, SHELL_SUN, SYS_TYPE_WORD, spiralTheta } from './galaxy-layout.js';
import { GalaxyCamera } from './camera.js';
import { WebGPUGalaxyRenderer, WebGPUUnsupportedError } from './webgpu-renderer.js';
import { AdaptiveQuality } from './quality.js';
import { GalaxyInteractions } from './interactions.js';

const MODEL_PATHS = {
  wasmUrl: './assets/galaxy_engine.wasm',
  ckptUrl: './assets/stories260K.bin',
  tokUrl: './assets/tok512.bin',
};

const MAX_GEN_TOKENS = 510; // Full stories260K context (seq_len=512); natural stories are ~300-440 tokens
const SOFT_WRAP_MARGIN = 44; // Near the 512-token limit, finish cleanly at the next sentence end
const AUTO_START_DELAY_MS = 2200;
const IDLE_FADE_MS = 4600;
const SPEED_LEVELS = [0.5, 1, 2, 4];
const BH_GROW_RATE = 0.14;
const BH_MIN_RADIUS = 0.065;
const BH_MAX_RADIUS = 0.56;

const dom = {
  app: document.getElementById('app'),
  canvas: document.getElementById('galaxy-canvas'),
  condensingWord: document.getElementById('condensing-word'),
  srAnnouncer: document.getElementById('sr-announcer'),
  btnHome: document.getElementById('btn-home'),
  crumbSep: document.getElementById('crumb-sep'),
  crumbSystem: document.getElementById('crumb-system'),
  followBadge: document.getElementById('follow-badge'),
  bhCounter: document.getElementById('bh-counter'),
  btnPause: document.getElementById('btn-pause'),
  btnRestart: document.getElementById('btn-restart'),
  btnRecenter: document.getElementById('btn-recenter'),
  btnShare: document.getElementById('btn-share'),
  btnTour: document.getElementById('btn-tour'),
  btnMenu: document.getElementById('btn-menu'),
  toolsMenu: document.getElementById('tools-menu'),
  toolsClose: document.getElementById('tools-close'),
  optTour: document.getElementById('opt-tour'),
  optFollow: document.getElementById('opt-follow'),
  optBlackhole: document.getElementById('opt-blackhole'),
  bhSizeRow: document.getElementById('bh-size-row'),
  btnBhSmaller: document.getElementById('btn-bh-smaller'),
  btnBhLarger: document.getElementById('btn-bh-larger'),
  optCalm: document.getElementById('opt-calm'),
  optContrast: document.getElementById('opt-contrast'),
  optNarrate: document.getElementById('opt-narrate'),
  speedBtns: Array.from(document.querySelectorAll('.speed-btn')),
  tourCard: document.getElementById('tour-card'),
  tourStep: document.getElementById('tour-step'),
  tourTitle: document.getElementById('tour-title'),
  tourBody: document.getElementById('tour-body'),
  tourLive: document.getElementById('tour-live'),
  tourPrev: document.getElementById('tour-prev'),
  tourNext: document.getElementById('tour-next'),
  tourClose: document.getElementById('tour-close'),
  hintLine: document.getElementById('hint-line'),
  hoverTip: document.getElementById('hover-tip'),
  hoverVal: document.getElementById('hover-val'),
  hoverTag: document.getElementById('hover-tag'),
  inspector: document.getElementById('inspector'),
  inspTitle: document.getElementById('insp-title'),
  inspValue: document.getElementById('insp-value'),
  inspMeterWrap: document.getElementById('insp-meter-wrap'),
  inspMeterFill: document.getElementById('insp-meter-fill'),
  inspLive: document.getElementById('insp-live'),
  inspDetails: document.getElementById('insp-details'),
  inspRole: document.getElementById('insp-role'),
  inspContext: document.getElementById('insp-context'),
  inspClose: document.getElementById('insp-close'),
  btnPrevSys: document.getElementById('btn-prev-sys'),
  btnNextSys: document.getElementById('btn-next-sys'),
  btnWordNeuron: document.getElementById('btn-word-neuron'),
  btnExplore: document.getElementById('btn-explore'),
  btnDetails: document.getElementById('btn-details'),
  btnExitSystem: document.getElementById('btn-exit-system'),
  toast: document.getElementById('toast'),
  storyWrap: document.getElementById('story-wrap'),
  storyText: document.getElementById('story-text'),
  promptForm: document.getElementById('prompt-form'),
  promptInput: document.getElementById('prompt-input'),
  tagline: document.getElementById('tagline'),
  fallbackScreen: document.getElementById('fallback-screen'),
  fallbackReason: document.getElementById('fallback-reason'),
};

const isInitiallyTouch =
  (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) ||
  'ontouchstart' in window;
const prefersReducedMotion =
  Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
const prefersMoreContrast =
  Boolean(window.matchMedia && window.matchMedia('(prefers-contrast: more)').matches);

const state = {
  ready: false,
  paused: false,
  hidden: document.hidden,
  inputMode: isInitiallyTouch ? 'touch' : 'mouse',

  // Accessibility & comfort toggles
  calmMode: prefersReducedMotion,
  highContrast: prefersMoreContrast,
  narrateEnabled: true,
  speedMult: 1,
  menuOpen: false,
  detailsOpen: false,
  tourActive: false,
  tourIndex: 0,
  tourOpenedBh: false,

  // Meaningful exploration: "Follow the thought" & clickable story words
  followThought: false,
  topNeurons: [],          // ranked loudest neurons for current token
  topNeuronCursor: 0,
  selectedStoryIdx: -1,    // clicked story word index

  downloadFrac: 0.0,
  visualLoadProgress: 0.0,

  started: false,
  generating: false,
  storyEnded: false,
  storyTokens: [],
  currentWordEl: null,
  pos: 0,
  currentToken: 1,
  pendingNextToken: -1,
  pendingNextText: '',
  pendingRimPos: [0, 0, 1],
  pendingTopNeuronSysId: -1,
  pendingAttendedWords: [],
  generatedCount: 0,
  srPhraseBuffer: '',
  srWordCount: 0,

  waveActive: false,
  wavePhase: 0.0,
  waveDuration: 2.6,
  wordCondensed: false,
  attSnapshot: null,
  attPos: 0,
  cachedTokenArcs: [],
  activeArcScratch: [],
  tokenAttBoostBuf: new Float32Array(256),
  autoStartTimer: null,

  // Star inspection & Living Expandable Star Systems
  hoveredStarId: -1,
  selectedStarId: -1,
  expandedSysId: -1,
  expandTarget: 0.0,
  expandProgress: 0.0,
  lastZoomTransitionTime: 0,

  // Live neuron-driven orbital physics
  orbitPhases: [0.0, 0.0, 0.0],
  orbitBreath: [1.0, 1.0, 1.0],
  precession: 0.0,
  sunEnergy: 0.35,
  sunSign: 1.0,
  inPulse: 0.0,
  outPulse: 0.0,
  shockRadius: 0.0,
  livePhysics: {
    v0: 0.25, v1: -0.18, v2: 0.14,
    b0: 1.0, b1: 1.0, b2: 1.0,
    sunEnergy: 0.35, sunSign: 1,
    inStrength: 0, outStrength: 0,
    metricLabel: '',
  },

  // Black hole (works via press-and-hold OR accessible toggle switch!)
  bhHolding: false,
  bhToggled: false,
  bhPos: [0, 0, 0],
  bhRadius: 0.0,
  bhStrength: 0.0,
  bhSwirl: 0.0,
  bhIndicesBuf: null,
  bhZeroedCount: 0,
  bhZeroedSet: new Set(),
  bhLastQueryTime: 0,

  // Contextual hints (one at a time, hidden when inspector or menu is open)
  hintsUsed: {
    orbit: false,
    zoom: false,
    word: false,
    blackhole: false,
  },
  activeHintKey: null,
  hintTimer: null,
  idleTimer: null,
  toastTimer: null,
};

let engine = null;
let layout = null;
let renderer = null;
let interactions = null;
let camera = new GalaxyCamera();
let quality = new AdaptiveQuality();
let lastFrameTime = performance.now();
let elapsedTime = 0;

// ---------------------------------------------------------------------------
// Accessibility Helpers & Screen Reader Narration
// ---------------------------------------------------------------------------

function announce(text, force = false) {
  if (!text) return;
  if (!state.narrateEnabled && !force) return;
  // Clear then assign on next micro-tick so identical consecutive updates still announce
  dom.srAnnouncer.textContent = '';
  requestAnimationFrame(() => {
    dom.srAnnouncer.textContent = text;
  });
}

function applyComfortFlags() {
  dom.app.dataset.calm = state.calmMode ? 'true' : 'false';
  dom.app.dataset.highContrast = state.highContrast ? 'true' : 'false';
  camera.reducedMotion = state.calmMode;
  dom.optCalm.setAttribute('aria-checked', String(state.calmMode));
  dom.optContrast.setAttribute('aria-checked', String(state.highContrast));
  dom.optNarrate.setAttribute('aria-checked', String(state.narrateEnabled));
  dom.optFollow.setAttribute('aria-checked', String(state.followThought));
  dom.optBlackhole.setAttribute('aria-checked', String(state.bhToggled));
  dom.bhSizeRow.hidden = !state.bhToggled;
  dom.followBadge.hidden = !state.followThought;
  for (const btn of dom.speedBtns) {
    const val = Number(btn.dataset.speed);
    btn.setAttribute('aria-pressed', String(val === state.speedMult));
  }
}

function setSpeed(mult) {
  if (!SPEED_LEVELS.includes(mult) || mult === state.speedMult) return;
  const ratio = state.speedMult / mult;
  state.speedMult = mult;
  if (state.waveActive) {
    state.waveDuration = Math.max(0.085, state.waveDuration * ratio);
  }
  applyComfortFlags();
  showToast(`speed ${mult}×`);
  announce(`Speed ${mult}x.`);
}

function stepSpeed(dir) {
  const idx = SPEED_LEVELS.indexOf(state.speedMult);
  const next = Math.max(0, Math.min(SPEED_LEVELS.length - 1, idx + dir));
  setSpeed(SPEED_LEVELS[next]);
}

if (window.matchMedia) {
  const rmq = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (rmq.addEventListener) {
    rmq.addEventListener('change', () => {
      state.calmMode = rmq.matches;
      applyComfortFlags();
    });
  }
  const hcq = window.matchMedia('(prefers-contrast: more)');
  if (hcq.addEventListener) {
    hcq.addEventListener('change', () => {
      state.highContrast = hcq.matches;
      applyComfortFlags();
    });
  }
}

function getViewportSize() {
  const vv = window.visualViewport;
  return {
    w: vv ? vv.width : window.innerWidth,
    h: vv ? vv.height : window.innerHeight,
    kbOffset: vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0,
  };
}

function updateViewportMetrics() {
  const { w, h, kbOffset } = getViewportSize();
  document.documentElement.style.setProperty('--vh', `${Math.round(h)}px`);
  document.documentElement.style.setProperty('--kb-offset', `${Math.round(kbOffset)}px`);
  const isPortrait = h > w * 1.08;
  camera.setViewport(w, h, isPortrait);
  if (renderer) renderer.resize(w, h, quality.current);
}

function formatSigned(v, digits = 4) {
  if (!Number.isFinite(v) || Math.abs(v) < 1e-7) return '0.0000';
  return (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(digits);
}

function noteActivity(mode) {
  if (mode === 'touch' || mode === 'mouse') {
    if (state.inputMode !== mode) {
      state.inputMode = mode;
      if (state.activeHintKey) dom.hintLine.textContent = getHintText(state.activeHintKey);
    }
  }
  dom.app.dataset.idle = 'false';
  clearTimeout(state.idleTimer);
  state.idleTimer = setTimeout(() => {
    const typing = document.activeElement === dom.promptInput;
    if (!typing && !state.bhHolding && !state.bhToggled && !state.menuOpen && !state.tourActive && state.selectedStarId < 0 && !state.highContrast) {
      dom.app.dataset.idle = 'true';
    }
  }, IDLE_FADE_MS);
}

function showToast(msg) {
  dom.toast.textContent = msg;
  dom.toast.hidden = false;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    dom.toast.hidden = true;
  }, 2200);
}

// ---------------------------------------------------------------------------
// Single Uncluttered Hints (never shown when inspector or menu is open!)
// ---------------------------------------------------------------------------

const HINT_ORDER = ['orbit', 'zoom', 'word', 'blackhole'];

function getHintText(key) {
  const touch = state.inputMode === 'touch';
  switch (key) {
    case 'orbit':
      return 'drag to look around';
    case 'zoom':
      return touch ? 'pinch in to zoom into a neuron' : 'scroll or pinch in to zoom into a neuron';
    case 'word':
      return touch ? 'tap any word in the story' : 'click any word in the story';
    case 'blackhole':
      return touch ? 'press and hold to open a black hole' : 'click and hold to open a black hole';
    default:
      return '';
  }
}

function syncHintVisibility() {
  const blocked = state.menuOpen || state.tourActive || state.selectedStarId >= 0 || state.expandedSysId >= 0;
  if (blocked || !state.activeHintKey) {
    dom.hintLine.classList.remove('is-visible');
    dom.hintLine.hidden = true;
  } else {
    dom.hintLine.textContent = getHintText(state.activeHintKey);
    dom.hintLine.hidden = false;
    requestAnimationFrame(() => dom.hintLine.classList.add('is-visible'));
  }
}

function scheduleNextHint(delayMs = 2800) {
  clearTimeout(state.hintTimer);
  if (!state.ready) return;
  const nextKey = HINT_ORDER.find((k) => !state.hintsUsed[k]);
  if (!nextKey) {
    state.activeHintKey = null;
    syncHintVisibility();
    return;
  }
  state.hintTimer = setTimeout(() => {
    if (state.hintsUsed[nextKey]) {
      scheduleNextHint(1200);
      return;
    }
    state.activeHintKey = nextKey;
    syncHintVisibility();
  }, delayMs);
}

function markHintUsed(key) {
  if (state.hintsUsed[key]) return;
  state.hintsUsed[key] = true;
  if (state.activeHintKey === key) {
    state.activeHintKey = null;
    syncHintVisibility();
    scheduleNextHint(3600);
  }
}

// ---------------------------------------------------------------------------
// Tools & Accessibility Popover
// ---------------------------------------------------------------------------

function setMenuOpen(open) {
  state.menuOpen = open;
  dom.app.dataset.menuOpen = open ? 'true' : 'false';
  dom.toolsMenu.hidden = !open;
  dom.btnMenu.setAttribute('aria-expanded', String(open));
  syncHintVisibility();
  if (open) {
    dom.optFollow.focus();
  }
}

function setFollowThought(enabled) {
  state.followThought = enabled;
  applyComfortFlags();
  if (enabled && state.ready && layout && engine) {
    if (state.topNeurons.length === 0) {
      state.topNeurons = layout.getTopFiringNeurons(engine, 16);
    }
    if (state.topNeurons.length > 0) {
      state.topNeuronCursor = 0;
      const top = state.topNeurons[0];
      expandSystem(top.sysId, -1, true);
      announce(`Following along. Now at ${layout.getSystemTitle(top.sysId, engine)}.`);
    } else {
      announce('Following along. Will jump to the most active neuron once started.');
    }
  } else if (!enabled) {
    announce('Stopped following.');
  }
}

function setAccessibleBlackHole(enabled, customPos = null, customRadius = 0.24) {
  if (!state.ready || !layout) return;
  state.bhToggled = enabled;
  applyComfortFlags();
  if (enabled) {
    if (customPos) {
      state.bhPos = [customPos[0], customPos[1], customPos[2]];
    } else if (state.expandedSysId >= 0 && state.expandTarget > 0.5) {
      const c = layout.systems[state.expandedSysId].center;
      state.bhPos = [c[0], c[1], c[2]];
    } else {
      const { w, h } = getViewportSize();
      state.bhPos = camera.screenToDiskPoint(w * 0.54, h * 0.44, w, h, 0.9);
    }
    state.bhRadius = Math.max(state.bhRadius, customRadius);
    state.bhStrength = 1.0;
    if (!state.bhIndicesBuf) state.bhIndicesBuf = new Uint32Array(layout.totalStars);
    syncBlackHoleWeights(true);
    markHintUsed('blackhole');
    announce(`Black hole on. ${state.bhZeroedCount.toLocaleString()} numbers turned off.`);
  } else {
    endBlackHole(true);
    announce('Black hole off. All numbers restored.');
  }
}

function adjustBlackHoleSize(delta) {
  if (!state.bhToggled) return;
  state.bhRadius = Math.max(0.08, Math.min(BH_MAX_RADIUS, state.bhRadius + delta));
  syncBlackHoleWeights(true);
  announce(`${state.bhZeroedCount.toLocaleString()} numbers turned off.`);
}

// ---------------------------------------------------------------------------
// Interactive 5-Step Guided Tour
// ---------------------------------------------------------------------------

function setTourLive(text) {
  if (!dom.tourLive) return;
  dom.tourLive.textContent = text || '';
  dom.tourLive.hidden = !text;
}

function updateTourLiveReadout() {
  if (!state.tourActive || !state.ready || !layout || !engine) return;
  if (state.tourIndex === 1 && state.selectedStoryIdx >= 0) {
    const tok = state.storyTokens[state.selectedStoryIdx];
    if (tok) {
      const word = tok.text.trim() || 'word';
      const att = tok.attendedWords && tok.attendedWords.length > 0
        ? ` · looked back at ${tok.attendedWords.map((w) => `“${w}”`).join(', ')}`
        : '';
      setTourLive(`Viewing “${word}”${att}`);
      return;
    }
  }
  if (state.tourIndex === 2 && state.expandedSysId >= 0) {
    const title = layout.getSystemTitle(state.expandedSysId, engine);
    const metric = state.livePhysics && state.livePhysics.metricLabel ? ` · ${state.livePhysics.metricLabel}` : '';
    setTourLive(`${title}${metric}`);
    return;
  }
  if (state.tourIndex === 3 && state.bhZeroedCount > 0) {
    setTourLive(`Black hole active · ${state.bhZeroedCount.toLocaleString()} numbers turned off`);
    return;
  }
  if (state.selectedStarId >= 0 && state.tourIndex === 0) {
    const desc = layout.describeStar(state.selectedStarId, engine, null, false);
    if (desc) {
      setTourLive(`${formatSigned(desc.weight)} · ${desc.title}`);
      return;
    }
  }
  setTourLive('');
}

const TOUR_STEPS = [
  {
    title: 'What you are looking at',
    body: 'Every star is one real number inside a small AI running in your browser. Warm stars are positive, cool stars are negative, and brighter stars matter more. Each word sends a wave of light from the center out to the edge.',
    enter() {
      if (state.tourOpenedBh) {
        state.tourOpenedBh = false;
        setAccessibleBlackHole(false);
      }
      dom.promptForm.classList.remove('is-tour-highlight');
      if (state.paused) setPaused(false);
      if (state.ready && (!state.started || state.storyEnded)) startStory(dom.promptInput.value);
      exitSystem(true);
      setTourLive('');
    },
  },
  {
    title: 'Click any word',
    body: 'Words live at the center of the galaxy. Click or tap any word in the story below to zoom into its stars, see which earlier words it looked back at, and jump to the neuron that shaped it most.',
    enter() {
      if (state.tourOpenedBh) {
        state.tourOpenedBh = false;
        setAccessibleBlackHole(false);
      }
      dom.promptForm.classList.remove('is-tour-highlight');
      if (state.ready && (!state.started || state.storyEnded)) startStory(dom.promptInput.value);
      const pickIdx = state.storyTokens.findIndex((t) => !t.isPrompt && t.text.trim().length >= 3);
      const fallbackIdx = state.storyTokens.length > 0 ? state.storyTokens.length - 1 : -1;
      const idx = pickIdx >= 0 ? pickIdx : fallbackIdx;
      if (idx >= 0) {
        exploreStoryWord(idx);
      }
      updateTourLiveReadout();
    },
  },
  {
    title: 'Inside a neuron',
    body: 'Each bright cluster along the arms is a neuron — 192 stars spinning in three rings. The faster the rings spin and pulse, the harder that neuron is working right now. Zoom in anywhere, or press F to follow the most active one.',
    enter() {
      if (state.tourOpenedBh) {
        state.tourOpenedBh = false;
        setAccessibleBlackHole(false);
      }
      dom.promptForm.classList.remove('is-tour-highlight');
      clearSelectedStoryWord();
      if (state.paused) setPaused(false);
      if (state.ready && (!state.started || state.storyEnded)) startStory(dom.promptInput.value);
      if (layout && engine) {
        if (state.topNeurons.length === 0) {
          state.topNeurons = layout.getTopFiringNeurons(engine, 16);
        }
        const top = state.topNeurons[0];
        if (top) expandSystem(top.sysId);
      }
      updateTourLiveReadout();
    },
  },
  {
    title: 'Break it with a black hole',
    body: 'Press and hold anywhere (or press B) to open a black hole. Nearby stars get pulled in and their numbers are set to zero in the live AI, so the story drifts off track until you let go.',
    enter() {
      dom.promptForm.classList.remove('is-tour-highlight');
      exitSystem(true);
      if (state.paused) setPaused(false);
      if (state.ready && (!state.started || state.storyEnded)) startStory(dom.promptInput.value);
      if (state.ready && !state.bhToggled) {
        // Place right on a bright main spiral arm so the distortion and story drift are immediately clear
        setAccessibleBlackHole(true, [-0.28, 0.0, 0.22], 0.26);
        state.tourOpenedBh = true;
      }
      updateTourLiveReadout();
    },
  },
  {
    title: 'Write your own',
    body: 'Type any opening line at the bottom and press Enter to watch the AI continue it. Use Options in the top-right to change speed, turn on high-contrast +/− star shapes, or switch on less motion.',
    enter() {
      if (state.tourOpenedBh) {
        state.tourOpenedBh = false;
        setAccessibleBlackHole(false);
      }
      exitSystem(true);
      dom.promptForm.classList.add('is-tour-highlight');
      setTourLive('');
    },
  },
];

function startTour(stepIdx = 0) {
  if (state.menuOpen) setMenuOpen(false);
  state.tourActive = true;
  dom.btnTour.setAttribute('aria-pressed', 'true');
  dom.tourCard.hidden = false;
  dom.inspector.hidden = true;
  syncHintVisibility();
  goToTourStep(stepIdx);
  dom.tourNext.focus();
}

function goToTourStep(idx) {
  if (!state.tourActive) return;
  const clamped = Math.max(0, Math.min(TOUR_STEPS.length - 1, idx));
  state.tourIndex = clamped;
  const step = TOUR_STEPS[clamped];

  dom.tourStep.textContent = `${clamped + 1} / ${TOUR_STEPS.length}`;
  dom.tourTitle.textContent = step.title;
  dom.tourBody.textContent = step.body;
  dom.tourPrev.hidden = clamped === 0;
  dom.tourNext.textContent = clamped === TOUR_STEPS.length - 1 ? 'Done' : 'Next →';

  if (state.ready) {
    step.enter();
  } else {
    setTourLive('Loading galaxy…');
  }
  // Keep inspector hidden while tour card occupies the top-left slot
  dom.inspector.hidden = true;
  syncHintVisibility();
  announce(`Step ${clamped + 1} of ${TOUR_STEPS.length}: ${step.title}. ${step.body}`);
}

function endTour() {
  if (!state.tourActive) return;
  state.tourActive = false;
  dom.btnTour.setAttribute('aria-pressed', 'false');
  dom.tourCard.hidden = true;
  setTourLive('');
  dom.promptForm.classList.remove('is-tour-highlight');
  if (state.tourOpenedBh) {
    state.tourOpenedBh = false;
    setAccessibleBlackHole(false);
  }
  updateInspectorUI();
  syncHintVisibility();
  announce('Tour closed.');
}

// ---------------------------------------------------------------------------
// Star Inspection, Story-Word Exploration & Living Star Systems
// ---------------------------------------------------------------------------

function refreshSystemPhysics() {
  if (state.expandedSysId >= 0 && layout && engine) {
    state.livePhysics = layout.computeSystemLivePhysics(state.expandedSysId, engine);
  }
}

function clearSelectedStoryWord() {
  if (state.selectedStoryIdx >= 0 && state.storyTokens[state.selectedStoryIdx]) {
    state.storyTokens[state.selectedStoryIdx].el.classList.remove('is-selected-word');
  }
  state.selectedStoryIdx = -1;
}

function updateInspectorUI() {
  if (state.tourActive) {
    dom.inspector.hidden = true;
    updateTourLiveReadout();
    syncHintVisibility();
    return;
  }
  const hasStar = state.selectedStarId >= 0 && layout && engine;
  const inSystem = state.expandedSysId >= 0 && layout && engine;

  if (!hasStar && !inSystem) {
    dom.inspector.hidden = true;
    syncHintVisibility();
    return;
  }

  dom.inspector.hidden = false;
  dom.inspector.classList.remove('is-neg', 'is-zero');

  let roleText = '';
  let contextText = '';
  let canExploreStar = false;

  if (hasStar) {
    const isZeroed = state.bhZeroedCount > 0 && state.bhZeroedSet.has(state.selectedStarId);
    const desc = layout.describeStar(state.selectedStarId, engine, engine.getActInputsView(), isZeroed);
    if (!desc) return;

    if (desc.isZeroed) dom.inspector.classList.add('is-zero');
    else if (desc.weight < 0) dom.inspector.classList.add('is-neg');

    dom.inspTitle.textContent = desc.title;
    if (desc.isZeroed) {
      dom.inspValue.textContent = `0.0000 (off · was ${formatSigned(desc.origWeight)})`;
    } else {
      const signWord = state.highContrast ? (desc.weight >= 0 ? ' [+]' : ' [−]') : '';
      const livePart = state.waveActive ? ` · live ${formatSigned(desc.contribution, 2)}` : '';
      dom.inspValue.textContent = `${formatSigned(desc.weight)}${signWord} · ${desc.subline}${livePart}`;
    }
    roleText = desc.role;
    canExploreStar = desc.sysId >= 0 && desc.sysId !== state.expandedSysId;
  } else if (inSystem) {
    dom.inspTitle.textContent = layout.getSystemTitle(state.expandedSysId, engine);
    dom.inspValue.textContent = 'star system';
    roleText = layout.getSystemSubtitle(state.expandedSysId);
  }

  // Live firing meter when inside a star system
  if (inSystem && state.livePhysics && state.livePhysics.metricLabel) {
    dom.inspMeterWrap.hidden = false;
    dom.inspLive.textContent = state.livePhysics.metricLabel;
    const pct = Math.min(100, Math.round(state.livePhysics.sunEnergy * 48));
    dom.inspMeterFill.style.width = `${pct}%`;
  } else {
    dom.inspMeterWrap.hidden = true;
  }

  // Show story-word context & "Strongest neuron →" link if visitor clicked a word in the story!
  const clickedStoryTok = state.selectedStoryIdx >= 0 ? state.storyTokens[state.selectedStoryIdx] : null;
  if (clickedStoryTok && inSystem && layout.systems[state.expandedSysId].type === SYS_TYPE_WORD) {
    if (clickedStoryTok.attendedWords && clickedStoryTok.attendedWords.length > 0) {
      contextText = `Looked back at: ${clickedStoryTok.attendedWords.map((w) => `“${w}”`).join(', ')}`;
    }
    dom.btnWordNeuron.hidden = !(clickedStoryTok.topNeuronSysId >= 0);
  } else {
    dom.btnWordNeuron.hidden = true;
  }

  dom.inspRole.textContent = roleText;
  dom.inspContext.textContent = contextText;
  dom.inspContext.hidden = !contextText;

  // Keep inside-neuron view ultra-minimal (plain-English note collapses cleanly behind "Details"!)
  dom.inspDetails.hidden = !state.detailsOpen;
  dom.btnDetails.setAttribute('aria-expanded', String(state.detailsOpen));
  dom.btnDetails.textContent = state.detailsOpen ? 'Hide details' : 'Details';

  const hasActiveList = state.topNeurons.length > 1;
  dom.btnPrevSys.hidden = !(inSystem && hasActiveList);
  dom.btnNextSys.hidden = !(inSystem && hasActiveList);
  dom.btnExplore.hidden = !canExploreStar;
  dom.btnExitSystem.hidden = !inSystem;

  syncHintVisibility();
}

function selectStar(starId) {
  state.selectedStarId = starId;
  if (starId >= 0) {
    clearSelectedStoryWord();
    hideHoverTip();
    // Auto-show 1-line note when tapping a single macro star; keep collapsed inside expanded neuron!
    state.detailsOpen = state.expandedSysId < 0;
    const isZeroed = state.bhZeroedCount > 0 && state.bhZeroedSet.has(starId);
    const desc = layout.describeStar(starId, engine, engine.getActInputsView(), isZeroed);
    if (desc) {
      announce(`${desc.title}. Value ${formatSigned(desc.weight, 3)}. ${desc.role}`);
    }
  }
  updateInspectorUI();
}

function expandSystem(sysId, focusStarId = -1, keepFollow = false) {
  if (!layout || sysId < 0 || sysId >= layout.totalSystems) return;
  if (!keepFollow && state.followThought) {
    state.followThought = false;
    applyComfortFlags();
  }
  const sys = layout.systems[sysId];
  state.expandedSysId = sysId;
  state.expandTarget = 1.0;
  state.detailsOpen = false; // Keep inside-neuron readout ultra-minimal by default!
  state.lastZoomTransitionTime = performance.now();
  state.selectedStarId = focusStarId >= 0 ? focusStarId : sys.sunStarId;
  camera.focusSystem(sys.center);
  refreshSystemPhysics();

  dom.crumbSep.hidden = false;
  dom.crumbSystem.hidden = false;
  dom.crumbSystem.textContent = layout.getSystemTitle(sysId, engine);

  hideHoverTip();
  updateInspectorUI();
  if (!keepFollow) {
    announce(`Entered ${layout.getSystemTitle(sysId, engine)}. ${state.livePhysics.metricLabel || layout.getSystemSubtitle(sysId)}`);
  }
}

function stepActiveNeuron(dir) {
  if (!state.ready || !layout || !engine) return;
  if (state.topNeurons.length === 0) {
    state.topNeurons = layout.getTopFiringNeurons(engine, 16);
  }
  if (state.topNeurons.length === 0) return;

  const n = state.topNeurons.length;
  const curIdx = state.topNeurons.findIndex((item) => item.sysId === state.expandedSysId);
  const nextIdx = curIdx >= 0 ? (curIdx + dir + n) % n : 0;
  state.topNeuronCursor = nextIdx;
  const target = state.topNeurons[nextIdx];
  clearSelectedStoryWord();
  expandSystem(target.sysId);
}

function exploreStoryWord(storyIdx) {
  if (!state.ready || !layout || !engine) return;
  const tokObj = state.storyTokens[storyIdx];
  if (!tokObj) return;

  clearSelectedStoryWord();
  state.selectedStoryIdx = storyIdx;
  tokObj.el.classList.add('is-selected-word');
  markHintUsed('word');

  // Dive directly into that word's Core Word Star System!
  const wordSysId = tokObj.id;
  if (wordSysId >= 0 && wordSysId < layout.config.vocabSize) {
    expandSystem(wordSysId);
    const attNote = tokObj.attendedWords && tokObj.attendedWords.length > 0
      ? ` Looked back at ${tokObj.attendedWords.join(' and ')}.`
      : '';
    announce(`Word ${tokObj.text.trim() || 'piece'}.${attNote}`);
  }
}

function exitSystem(alsoRecenter = true) {
  if (state.followThought) {
    state.followThought = false;
    applyComfortFlags();
  }
  clearSelectedStoryWord();
  if (alsoRecenter) {
    state.selectedStarId = -1;
  }
  if (state.expandedSysId < 0) {
    if (alsoRecenter) {
      camera.recenter();
      updateInspectorUI();
    }
    return;
  }
  state.expandTarget = 0.0;
  state.lastZoomTransitionTime = performance.now();
  dom.crumbSep.hidden = true;
  dom.crumbSystem.hidden = true;
  dom.crumbSystem.textContent = '';
  if (alsoRecenter) {
    camera.recenter();
  } else {
    camera.isFocusedSystem = false;
    camera.targetLookLocal = [0, 0, 0];
    camera.targetRoll = camera.defaultRoll;
    camera.targetDist = Math.max(1.45, camera.targetDist * 1.45);
    camera.targetNdcOffsetY = camera.isPortrait ? 0.15 : 0.135;
  }
  updateInspectorUI();
  announce('Back to full galaxy.');
}

function hideHoverTip() {
  state.hoveredStarId = -1;
  dom.hoverTip.hidden = true;
  dom.canvas.classList.remove('is-hovering-star');
}

function showHoverTip(starId, clientX, clientY) {
  if (starId < 0 || !layout || !engine || state.menuOpen) {
    hideHoverTip();
    return;
  }
  state.hoveredStarId = starId;
  dom.canvas.classList.add('is-hovering-star');

  const isZeroed = state.bhZeroedCount > 0 && state.bhZeroedSet.has(starId);
  const desc = layout.describeStar(starId, engine, null, isZeroed);
  if (!desc) return;

  dom.hoverVal.textContent = isZeroed ? '0.0000' : formatSigned(desc.weight);
  dom.hoverVal.classList.toggle('is-pos', !isZeroed && desc.weight >= 0);
  dom.hoverVal.classList.toggle('is-neg', !isZeroed && desc.weight < 0);
  dom.hoverTag.textContent = desc.shortTag;

  const { w } = getViewportSize();
  const clampedX = Math.min(w - 200, Math.max(12, clientX));
  const clampedY = Math.max(54, clientY);
  dom.hoverTip.style.left = `${clampedX}px`;
  dom.hoverTip.style.top = `${clampedY}px`;
  dom.hoverTip.hidden = false;
}

// ---------------------------------------------------------------------------
// Live Neuron-Driven Orbital Physics & Signal Pulses
// ---------------------------------------------------------------------------

function updateLivingSystemPhysics(dt) {
  if (state.expandedSysId < 0 || state.expandProgress < 0.05 || !layout || !engine) {
    renderer.updateEnergyPulses([]);
    return;
  }

  const sys = layout.systems[state.expandedSysId];
  const phys = state.livePhysics;
  const calmScale = state.calmMode ? 0.22 : 1.0;

  let inWave = 0.0;
  let sunWave = 0.0;
  let outWave = 0.0;
  let shockR = 0.0;

  if (state.waveActive) {
    const base = sys.stageBase;
    const dIn = state.wavePhase - (base - 0.022);
    const dSun = state.wavePhase - base;
    const dOut = state.wavePhase - (base + 0.028);
    inWave = Math.exp(-(dIn * dIn) / (0.048 * 0.048));
    sunWave = Math.exp(-(dSun * dSun) / (0.044 * 0.044));
    outWave = Math.exp(-(dOut * dOut) / (0.055 * 0.055));

    if (!state.calmMode && dSun > -0.01 && dSun < 0.14) {
      shockR = Math.max(0.0, (dSun + 0.01) / 0.15) * 0.165;
    }
  }

  const idlePulse = state.calmMode ? 0.35 : 0.5 + 0.5 * Math.sin(elapsedTime * 1.9);
  const inDrive = Math.min(1.0, phys.inStrength * (0.18 + 0.95 * inWave));
  const outDrive = Math.min(1.0, phys.outStrength * (0.18 + 1.05 * outWave));

  state.inPulse += (inDrive - state.inPulse) * Math.min(1.0, dt * 10.0);
  state.outPulse += (outDrive - state.outPulse) * Math.min(1.0, dt * 10.0);
  state.shockRadius = shockR;

  const targetSun = phys.sunEnergy * (0.45 + (state.calmMode ? 0.35 : 0.85) * sunWave + 0.12 * idlePulse);
  state.sunEnergy += (targetSun - state.sunEnergy) * Math.min(1.0, dt * 9.0);
  state.sunSign = phys.sunSign;

  if (!state.paused) {
    const boost0 = 1.0 + inWave * (state.calmMode ? 0.5 : 2.2);
    const boost1 = 1.0 + inWave * (state.calmMode ? 0.5 : 1.9);
    const boost2 = 1.0 + outWave * (state.calmMode ? 0.6 : 2.5);
    state.orbitPhases[0] += phys.v0 * boost0 * dt * calmScale;
    state.orbitPhases[1] += phys.v1 * boost1 * dt * calmScale;
    state.orbitPhases[2] += phys.v2 * boost2 * dt * calmScale;
    state.precession += (0.14 + state.sunEnergy * 0.22) * dt * calmScale;
  }

  const tb0 = 1.0 + (phys.b0 - 1.0) * (state.calmMode ? 0.3 : 0.45 + 0.9 * inWave);
  const tb1 = 1.0 + (phys.b1 - 1.0) * (state.calmMode ? 0.3 : 0.45 + 0.9 * inWave);
  const tb2 = 1.0 + (phys.b2 - 1.0) * (state.calmMode ? 0.3 : 0.45 + 1.1 * outWave);
  const bDamp = Math.min(1.0, dt * 7.5);
  state.orbitBreath[0] += (tb0 - state.orbitBreath[0]) * bDamp;
  state.orbitBreath[1] += (tb1 - state.orbitBreath[1]) * bDamp;
  state.orbitBreath[2] += (tb2 - state.orbitBreath[2]) * bDamp;

  // In calm / photosensitivity-safe mode, skip flashing shockwaves & fast spark streams
  if (state.calmMode) {
    renderer.updateEnergyPulses([]);
    return;
  }

  const pulses = [];
  const expFade = Math.min(1.0, Math.max(0.0, (state.expandProgress - 0.35) / 0.65));
  if (expFade <= 0.02) {
    renderer.updateEnergyPulses(pulses);
    return;
  }

  const [cx, cy, cz] = sys.center;
  const members = layout.systemMembers[state.expandedSysId];
  const act = engine.getActInputsView();
  const wArr = engine.getLiveWeightsView();

  if (shockR > 0.008 && phys.sunEnergy > 0.22) {
    const ringAlpha = Math.sin((shockR / 0.165) * Math.PI) * Math.min(1.0, phys.sunEnergy * 0.75) * expFade;
    const isWarmSun = phys.sunSign >= 0;
    const rc = isWarmSun ? 1.0 : 0.48;
    const gc = isWarmSun ? 0.84 : 0.86;
    const bc = isWarmSun ? 0.48 : 1.0;
    for (let k = 0; k < 42; k++) {
      const a = (k / 42) * Math.PI * 2.0 + state.precession * 0.4;
      pulses.push([cx + shockR * Math.cos(a), cy, cz + shockR * Math.sin(a), rc, gc, bc, ringAlpha]);
    }
  }

  if (inWave > 0.10 || outWave > 0.10) {
    const step = Math.max(1, Math.floor(members.length / 48));
    for (let k = 0; k < members.length && pulses.length < 440; k += step) {
      const id = members[k];
      const shell = layout.orbitMeta[id] & 3;
      if (shell === SHELL_SUN) continue;
      const contrib = wArr[id] * (act[layout.actIdx[id]] || 0);
      const cMag = Math.abs(contrib);
      if (cMag < 0.035) continue;

      const isOuter = shell === 2;
      const waveHere = isOuter ? outWave : inWave;
      if (waveHere < 0.12) continue;

      const starPos = layout.getLiveStarPos(
        id, state.expandedSysId, state.expandProgress,
        state.orbitPhases, state.orbitBreath, state.precession
      );
      const rawT = (elapsedTime * (isOuter ? 2.1 : 1.85) + k * 0.137) % 1.0;
      const u = isOuter ? rawT : 1.0 - rawT;
      const isPos = contrib >= 0;
      const alpha = Math.min(1.1, cMag * 3.8) * waveHere * Math.sin(rawT * Math.PI) * expFade;
      pulses.push([
        cx + (starPos[0] - cx) * u,
        cy + (starPos[1] - cy) * u,
        cz + (starPos[2] - cz) * u,
        isPos ? 1.0 : 0.42,
        isPos ? 0.86 : 0.84,
        isPos ? 0.50 : 1.0,
        alpha,
      ]);
    }
  }

  renderer.updateEnergyPulses(pulses);
}

// ---------------------------------------------------------------------------
// Black Hole (Press-and-Hold OR Accessible Toggle!)
// ---------------------------------------------------------------------------

function startBlackHole(clientX, clientY) {
  if (!state.ready || !layout) return;
  // If the guided tour opened a demo black hole, hand control seamlessly to the user's hold
  if (state.tourOpenedBh) {
    state.tourOpenedBh = false;
    state.bhToggled = false;
    applyComfortFlags();
  }
  const { w, h } = getViewportSize();
  state.bhHolding = true;
  state.bhPos = camera.screenToDiskPoint(clientX, clientY, w, h, 1.12);
  state.bhRadius = BH_MIN_RADIUS;
  state.bhStrength = 0.08;
  state.bhLastQueryTime = 0;
  if (!state.bhIndicesBuf) state.bhIndicesBuf = new Uint32Array(layout.totalStars);

  hideHoverTip();
  markHintUsed('blackhole');
  syncBlackHoleWeights(true);
}

function moveBlackHole(clientX, clientY) {
  if (!state.bhHolding) return;
  const { w, h } = getViewportSize();
  state.bhPos = camera.screenToDiskPoint(clientX, clientY, w, h, 1.12);
}

function endBlackHole(fromToggle = false) {
  state.bhHolding = false;
  if (fromToggle) state.bhToggled = false;
  if (state.bhToggled) return; // Keep active if opened via accessible toggle!

  if (engine && state.bhZeroedCount > 0) engine.restoreAllWeights();
  state.bhZeroedCount = 0;
  state.bhZeroedSet.clear();
  dom.bhCounter.hidden = true;
  applyComfortFlags();
  refreshSystemPhysics();
  updateInspectorUI();
}

function syncBlackHoleWeights(force = false) {
  if ((!state.bhHolding && !state.bhToggled) || !layout || !engine) return;
  const now = performance.now();
  if (!force && now - state.bhLastQueryTime < 65) return;
  state.bhLastQueryTime = now;

  const count = layout.querySphere(
    state.bhPos[0], state.bhPos[1], state.bhPos[2],
    state.bhRadius, state.bhIndicesBuf,
    state.expandedSysId, state.expandProgress,
    state.orbitPhases, state.orbitBreath, state.precession
  );

  state.bhZeroedCount = count;
  engine.applyBlackHoleIndices(state.bhIndicesBuf, count);

  if (state.selectedStarId >= 0) {
    state.bhZeroedSet.clear();
    for (let i = 0; i < count; i++) state.bhZeroedSet.add(state.bhIndicesBuf[i]);
    updateInspectorUI();
  }

  dom.bhCounter.hidden = count <= 0;
  if (count > 0) {
    dom.bhCounter.textContent = `${count.toLocaleString()} off`;
  }
  if (state.tourActive) updateTourLiveReadout();
}

// ---------------------------------------------------------------------------
// Story Generation, Causal Wave, Attention Arcs, Rim Condensation
// ---------------------------------------------------------------------------

function computeRimPos(idx) {
  const theta = -Math.PI * 0.72 + idx * 0.52;
  const r = 1.12;
  return [r * Math.cos(theta), Math.sin(theta + 0.4) * 0.02 + 0.015, r * Math.sin(theta)];
}

function computeCondensePos(tokenId, seqIdx) {
  const arm = tokenId & 1;
  const baseTheta = spiralTheta(1.08) + arm * Math.PI + ((tokenId % 64) / 64 - 0.5) * 1.45 + seqIdx * 0.11;
  const r = 1.10;
  return [r * Math.cos(baseTheta), Math.sin(baseTheta + 0.4) * 0.018 + 0.015, r * Math.sin(baseTheta)];
}

function extractTopAttendedWords(att, pos) {
  if (!att || pos < 2 || state.storyTokens.length < 2) return [];
  const { nLayers, nHeads, seqLen } = engine.config;
  const scores = new Float32Array(state.storyTokens.length);
  for (let l = 0; l < nLayers; l++) {
    for (let h = 0; h < nHeads; h++) {
      const base = (l * nHeads + h) * seqLen;
      for (let t = 1; t < pos; t++) {
        const sIdx = t - 1;
        if (sIdx < scores.length) scores[sIdx] += att[base + t];
      }
    }
  }
  const ranked = [];
  for (let i = 0; i < scores.length; i++) {
    const clean = state.storyTokens[i].text.trim();
    if (clean.length > 1 && scores[i] > 0.5) ranked.push({ word: clean, score: scores[i] });
  }
  ranked.sort((a, b) => b.score - a.score);
  const uniq = [];
  for (const r of ranked) {
    if (!uniq.includes(r.word)) uniq.push(r.word);
    if (uniq.length >= 2) break;
  }
  return uniq;
}

function startStory(promptStr) {
  if (!state.ready) return;
  clearTimeout(state.autoStartTimer);
  state.autoStartTimer = null;

  const trimmed = (promptStr ?? '').replace(/\s+$/, '');
  const prompt = trimmed.length > 0 ? trimmed : 'Once upon a time';

  engine.resetKvCache();
  const seed = (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
  engine.setSeed(seed);

  const tokens = engine.encode(prompt, true, false);
  if (tokens.length < 1) return;

  clearSelectedStoryWord();
  state.storyTokens = [];
  state.currentWordEl = null;
  state.storyEnded = false;
  dom.storyText.textContent = '';
  dom.storyWrap.hidden = false;
  dom.tagline.classList.add('is-gone'); // Fade tagline cleanly out once story begins!

  state.started = true;
  state.generating = true;
  state.pos = 0;
  state.generatedCount = 0;
  state.wordCondensed = false;
  state.srPhraseBuffer = '';
  state.srWordCount = 0;

  if (state.paused) setPaused(false);

  let tok = tokens[0];
  for (let i = 0; i < tokens.length - 1; i++) {
    engine.forward(tok, i);
    const nextTok = tokens[i + 1];
    const piece = engine.decode(tok, nextTok);
    const topList = layout ? layout.getTopFiringNeurons(engine, 1) : [];
    const promptTopSys = topList.length > 0 ? topList[0].sysId : -1;
    appendStoryToken(nextTok, piece, true, false, promptTopSys, []);
    tok = nextTok;
    state.pos = i + 1;
  }

  state.currentToken = tok;
  announce(`Story started: ${prompt}.`);
  launchNextTokenWave();
}

function appendStoryToken(tokenId, text, isPrompt, isDamaged, topNeuronSysId, attendedWords) {
  const idx = state.storyTokens.length;
  const rimPos = computeRimPos(idx);

  // Keep leading whitespace outside the button & wrap subword pieces of one word in a nowrap span
  // so words like "plance" + "s" never split mid-word across two lines!
  let labelText = text;
  const wsMatch = text.match(/^\s+/);
  if (wsMatch && wsMatch[0].length < text.length) {
    dom.storyText.appendChild(document.createTextNode(wsMatch[0]));
    labelText = text.slice(wsMatch[0].length);
    const wordSpan = document.createElement('span');
    wordSpan.className = 'story-word';
    dom.storyText.appendChild(wordSpan);
    state.currentWordEl = wordSpan;
  } else if (wsMatch && wsMatch[0].length === text.length) {
    state.currentWordEl = null;
  } else if (!state.currentWordEl) {
    const wordSpan = document.createElement('span');
    wordSpan.className = 'story-word';
    dom.storyText.appendChild(wordSpan);
    state.currentWordEl = wordSpan;
  }

  // Pure whitespace tokens shouldn't become invisible clickable buttons
  let el;
  if (labelText.trim().length === 0) {
    el = document.createElement('span');
    el.textContent = labelText;
    dom.storyText.appendChild(el);
  } else {
    el = document.createElement('button');
    el.type = 'button';
    el.className = 'story-tok' + (isPrompt ? ' is-prompt' : ' is-fresh') + (isDamaged ? ' is-damaged' : '');
    el.textContent = labelText;
    el.setAttribute('aria-label', `See star system for ${labelText.trim()}`);
    el.addEventListener('click', () => {
      noteActivity();
      exploreStoryWord(idx);
      if (state.tourActive) updateTourLiveReadout();
    });

    if (state.currentWordEl) {
      state.currentWordEl.appendChild(el);
    } else {
      dom.storyText.appendChild(el);
    }

    if (!isPrompt) {
      setTimeout(() => el.classList.remove('is-fresh'), 950);
    }
  }

  state.storyTokens.push({
    id: tokenId,
    text,
    isPrompt,
    rimPos,
    el,
    damaged: isDamaged,
    topNeuronSysId,
    attendedWords,
    wasAttended: false,
  });

  dom.storyWrap.scrollTop = dom.storyWrap.scrollHeight;

  // Polite phrase-level screen-reader narration so VoiceOver/NVDA reads smoothly!
  if (!isPrompt) {
    state.srPhraseBuffer += text;
    if (text.includes(' ')) state.srWordCount++;
    const hitsPunct = /[.!?;:\n]$/.test(text.trim());
    if (hitsPunct || state.srWordCount >= 8) {
      const phrase = state.srPhraseBuffer.trim();
      if (phrase) announce(phrase);
      state.srPhraseBuffer = '';
      state.srWordCount = 0;
    }
  }
}

function markStoryEnded() {
  if (state.storyEnded) return;
  state.storyEnded = true;
  state.generating = false;
  state.waveActive = false;
  renderer.updateAttentionArcs([], quality.current.arcSegments);
  for (let i = 0; i < state.storyTokens.length; i++) {
    const tok = state.storyTokens[i];
    if (tok.wasAttended) {
      tok.wasAttended = false;
      tok.el.classList.remove('is-attended');
    }
  }
  if (state.srPhraseBuffer.trim()) {
    announce(state.srPhraseBuffer.trim());
    state.srPhraseBuffer = '';
  }
  const againBtn = document.createElement('button');
  againBtn.type = 'button';
  againBtn.className = 'story-again';
  againBtn.textContent = 'again ↺';
  againBtn.setAttribute('aria-label', 'Write another story');
  againBtn.addEventListener('click', () => {
    noteActivity();
    startStory(dom.promptInput.value);
  });
  dom.storyText.appendChild(againBtn);
  dom.storyWrap.scrollTop = dom.storyWrap.scrollHeight;
  requestAnimationFrame(() => {
    dom.storyWrap.scrollTop = dom.storyWrap.scrollHeight;
  });
}

function sampleNextToken() {
  const bhActive = (state.bhHolding || state.bhToggled) && state.bhZeroedCount > 0;
  let tok = engine.sample(0.65, 0.9);
  if (bhActive && (tok === 1 || tok === 2)) {
    // Don't let zeroed weights prematurely kill the story mid-word while playing with a black hole
    for (let tries = 0; tries < 6 && (tok === 1 || tok === 2); tries++) {
      tok = engine.sample(0.85, 0.95);
    }
    if (tok === 1 || tok === 2) {
      const probs = engine.getProbsView();
      let bestId = 3;
      let bestP = -1;
      for (let i = 3; i < probs.length; i++) {
        if (probs[i] > bestP) {
          bestP = probs[i];
          bestId = i;
        }
      }
      tok = bestId;
    }
  }
  return tok;
}

function launchNextTokenWave() {
  if (!state.generating || !state.ready) return;
  if (state.pos >= engine.config.seqLen - 2 || state.generatedCount >= MAX_GEN_TOKENS) {
    markStoryEnded();
    return;
  }

  engine.forward(state.currentToken, state.pos);
  renderer.uploadActInputs(engine.getActInputsView());
  state.attSnapshot = new Float32Array(engine.getAttWeightsView());
  state.attPos = state.pos;

  // Rank loudest real firing neurons for Follow Thought, story-word linking, & Prev/Next stepping!
  state.topNeurons = layout.getTopFiringNeurons(engine, 16);
  state.pendingTopNeuronSysId = state.topNeurons.length > 0 ? state.topNeurons[0].sysId : -1;
  state.pendingAttendedWords = extractTopAttendedWords(state.attSnapshot, state.attPos);
  buildTokenArcCache();

  // If "Follow the thought" is ON, smoothly ride to the loudest firing neuron!
  if (state.followThought && state.pendingTopNeuronSysId >= 0 && state.pendingTopNeuronSysId !== state.expandedSysId) {
    expandSystem(state.pendingTopNeuronSysId, -1, true);
  } else {
    refreshSystemPhysics();
  }

  const nextTok = sampleNextToken();
  const nextText = nextTok === 1 ? '' : engine.decode(state.currentToken, nextTok);

  state.pendingNextToken = nextTok;
  state.pendingNextText = nextText;
  state.pendingRimPos = computeCondensePos(nextTok, state.storyTokens.length);
  state.wordCondensed = false;

  const n = state.generatedCount;
  // Starts slow enough to follow (~1.49s), then accelerates smoothly to ~0.34s/token (~3 words/sec at 1x)
  const baseDur = 0.34 + 1.15 * Math.exp(-n * 0.24);
  const calmFactor = state.calmMode ? 1.35 : 1.0;
  state.waveDuration = Math.max(0.085, (baseDur * calmFactor) / state.speedMult);
  state.wavePhase = 0.0;
  state.waveActive = true;

  if (state.selectedStarId >= 0 || state.expandedSysId >= 0) updateInspectorUI();
}

function triggerWordCondensation() {
  state.wordCondensed = true;
  const nextTok = state.pendingNextToken;
  const nextText = state.pendingNextText;

  if (nextTok === 1 || nextTok === 2) {
    markStoryEnded();
    return;
  }

  const { w, h } = getViewportSize();
  const proj = camera.projectLocal(
    state.pendingRimPos[0], state.pendingRimPos[1], state.pendingRimPos[2], w, h
  );

  const label = nextText.trim();
  if (proj.visible && label.length > 0 && !state.calmMode && state.expandProgress < 0.4) {
    const storyRect = dom.storyWrap.getBoundingClientRect();
    const targetX = storyRect.left + Math.min(storyRect.width * 0.76, Math.max(40, storyRect.width * 0.5));
    const targetY = storyRect.bottom - 14;
    const cw = dom.condensingWord;
    cw.textContent = label;
    cw.style.transition = 'none';
    cw.style.opacity = '0.96';
    cw.style.transform = `translate(${proj.x.toFixed(1)}px, ${proj.y.toFixed(1)}px) translate(-50%, -50%) scale(1.12)`;
    cw.getBoundingClientRect();

    const glideMs = Math.round(Math.min(460, Math.max(115, state.waveDuration * 260)));
    cw.style.transition = `transform ${glideMs}ms cubic-bezier(0.22, 1, 0.36, 1), opacity ${glideMs}ms ease-out`;
    cw.style.transform = `translate(${targetX.toFixed(1)}px, ${targetY.toFixed(1)}px) translate(-50%, -50%) scale(0.9)`;
    cw.style.opacity = '0';
  }

  const isDamaged = (state.bhHolding || state.bhToggled) && state.bhZeroedCount > 0;
  appendStoryToken(
    nextTok, nextText, false, isDamaged,
    state.pendingTopNeuronSysId, state.pendingAttendedWords
  );
  state.currentToken = nextTok;
  state.pos++;
  state.generatedCount++;

  // If we're very close to the 512-token context limit, wrap up cleanly right after a sentence ends
  if (
    state.pos >= engine.config.seqLen - SOFT_WRAP_MARGIN &&
    /[.!?]["'”’)]*$/.test(nextText.trim())
  ) {
    markStoryEnded();
  }
}

/**
 * Precompute the top attention arcs ONCE per token (instead of scanning 5x8xPos every 16ms!).
 */
function buildTokenArcCache() {
  const out = [];
  const att = state.attSnapshot;
  const pos = state.attPos;
  if (!att || state.storyTokens.length < 2) {
    state.cachedTokenArcs = out;
    return;
  }

  const { nLayers, nHeads, seqLen } = engine.config;
  const curStoryIdx = state.storyTokens.length - 1;
  const toPos = state.storyTokens[curStoryIdx].rimPos;

  for (let l = 0; l < nLayers; l++) {
    const attStage = 0.072 + l * 0.168 + 0.048;
    const layerBase = l * nHeads * seqLen;
    for (let h = 0; h < nHeads; h++) {
      const hBase = layerBase + h * seqLen;
      let best1T = -1, best1W = 0.07;
      let best2T = -1, best2W = 0.11;
      for (let t = 1; t < pos; t++) {
        const wVal = att[hBase + t];
        if (wVal > best1W) {
          best2T = best1T; best2W = best1W;
          best1T = t; best1W = wVal;
        } else if (wVal > best2W) {
          best2T = t; best2W = wVal;
        }
      }

      const pushCached = (t, weight) => {
        if (t < 1) return;
        const sIdx = t - 1;
        if (sIdx < 0 || sIdx >= curStoryIdx) return;
        const fromPos = state.storyTokens[sIdx].rimPos;
        const span = Math.hypot(toPos[0] - fromPos[0], toPos[2] - fromPos[2]);
        const headFrac = h / (nHeads - 1);
        out.push({
          attStage,
          sIdx,
          from: fromPos,
          to: toPos,
          peakY: 0.16 + span * 0.24 + (h % 3) * 0.035,
          color: [
            0.62 + 0.38 * headFrac,
            0.86 + 0.12 * Math.sin(headFrac * Math.PI),
            1.00 - 0.16 * headFrac,
          ],
          baseAlpha: Math.min(0.92, weight * 1.65),
          alpha: 0,
          width: 0.0036 + weight * 0.0045,
        });
      };

      pushCached(best1T, best1W);
      if (best2W > 0.13) pushCached(best2T, best2W);
    }
  }
  state.cachedTokenArcs = out;
}

function updateDynamicAttentionArcs() {
  const cached = state.cachedTokenArcs;
  const tokLen = state.storyTokens.length;
  if (!state.waveActive || cached.length === 0 || tokLen < 2) {
    if (renderer.arcVertexCount > 0) renderer.updateAttentionArcs([], quality.current.arcSegments);
    return;
  }

  if (state.tokenAttBoostBuf.length < tokLen) {
    state.tokenAttBoostBuf = new Float32Array(tokLen + 64);
  }
  const boost = state.tokenAttBoostBuf;
  boost.fill(0, 0, tokLen);

  const wp = state.wavePhase;
  const active = state.activeArcScratch;
  active.length = 0;

  for (let i = 0; i < cached.length; i++) {
    const c = cached[i];
    const dt = wp - c.attStage;
    const env = Math.exp(-(dt * dt) / (0.068 * 0.068));
    if (env < 0.06) continue;
    const alpha = c.baseAlpha * env;
    c.alpha = alpha;
    active.push(c);
    if (alpha > boost[c.sIdx]) boost[c.sIdx] = alpha;
  }

  renderer.updateAttentionArcs(active, quality.current.arcSegments);

  // Only mutate DOM classList when a word's attended boolean actually changes!
  for (let i = 0; i < tokLen; i++) {
    const tok = state.storyTokens[i];
    const want = boost[i] > 0.24;
    if (want !== tok.wasAttended) {
      tok.wasAttended = want;
      tok.el.classList.toggle('is-attended', want);
    }
  }
}

// ---------------------------------------------------------------------------
// Controls, Share, & Complete Keyboard / Switch-Device Parity
// ---------------------------------------------------------------------------

function setPaused(paused) {
  state.paused = paused;
  const pauseIco = dom.btnPause.querySelector('.ico-pause');
  const playIco = dom.btnPause.querySelector('.ico-play');
  pauseIco.hidden = paused;
  playIco.hidden = !paused;
  dom.btnPause.setAttribute('aria-pressed', String(paused));
  dom.btnPause.setAttribute('aria-label', paused ? 'Resume' : 'Pause');
  dom.btnPause.title = paused ? 'Resume (Space)' : 'Pause (Space)';
  announce(paused ? 'Paused.' : 'Resumed.');
}

async function shareGalaxy() {
  const shareUrl = new URL(window.location.href);
  const customPrompt = dom.promptInput.value.trim();
  if (customPrompt && customPrompt !== 'Once upon a time') {
    shareUrl.searchParams.set('p', customPrompt);
  } else {
    shareUrl.searchParams.delete('p');
  }
  const url = shareUrl.toString();
  const shareData = {
    title: 'Galaxy',
    text: 'Every star is a real number inside this AI.',
    url,
  };
  if (navigator.share) {
    try {
      await navigator.share(shareData);
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    showToast('link copied');
    announce('Link copied to clipboard.');
  } catch {
    const tmp = document.createElement('input');
    tmp.value = url;
    document.body.appendChild(tmp);
    tmp.select();
    try {
      document.execCommand('copy');
      showToast('link copied');
    } catch {
      showToast('copy link from address bar');
    }
    tmp.remove();
  }
}

function handleZoomStep(factor) {
  camera.zoomBy(factor);
  markHintUsed('zoom');
  const now = performance.now();
  if (now - state.lastZoomTransitionTime < 700 || !layout) return;

  if (state.expandedSysId < 0 && factor < 1.0 && camera.targetDist < 0.84) {
    const { w, h } = getViewportSize();
    const nearestSys = layout.findNearestSystemToScreen(w * 0.5, h * 0.44, w, h, camera.mvpMatrix);
    if (nearestSys >= 0) expandSystem(nearestSys);
  } else if (state.expandedSysId >= 0 && state.expandTarget > 0.5 && factor > 1.0 && camera.targetDist > 0.90) {
    exitSystem(false);
  }
}

function wireControls() {
  dom.promptForm.addEventListener('submit', (e) => {
    e.preventDefault();
    dom.promptInput.blur();
    noteActivity();
    if (state.tourActive) endTour();
    startStory(dom.promptInput.value);
  });
  dom.promptInput.addEventListener('focus', () => noteActivity());

  dom.btnPause.addEventListener('click', () => { noteActivity(); setPaused(!state.paused); });
  dom.btnRestart.addEventListener('click', () => { noteActivity(); startStory(dom.promptInput.value); });
  dom.btnRecenter.addEventListener('click', () => { noteActivity(); exitSystem(true); });
  dom.btnHome.addEventListener('click', () => { noteActivity(); exitSystem(true); selectStar(-1); });
  dom.btnShare.addEventListener('click', () => { noteActivity(); shareGalaxy(); });
  dom.btnTour.addEventListener('click', () => {
    noteActivity();
    if (state.tourActive) endTour();
    else startTour(0);
  });

  // Options menu & Tour controls
  dom.btnMenu.addEventListener('click', () => { noteActivity(); setMenuOpen(!state.menuOpen); });
  dom.toolsClose.addEventListener('click', () => { noteActivity(); setMenuOpen(false); dom.btnMenu.focus(); });
  dom.optTour.addEventListener('click', () => { noteActivity(); startTour(0); });
  dom.tourClose.addEventListener('click', () => { noteActivity(); endTour(); });
  dom.tourPrev.addEventListener('click', () => { noteActivity(); goToTourStep(state.tourIndex - 1); });
  dom.tourNext.addEventListener('click', () => {
    noteActivity();
    if (state.tourIndex >= TOUR_STEPS.length - 1) endTour();
    else goToTourStep(state.tourIndex + 1);
  });

  dom.optFollow.addEventListener('click', () => {
    noteActivity();
    setFollowThought(!state.followThought);
    setMenuOpen(false);
  });
  dom.optBlackhole.addEventListener('click', () => {
    noteActivity();
    setAccessibleBlackHole(!state.bhToggled);
  });
  dom.btnBhSmaller.addEventListener('click', () => { noteActivity(); adjustBlackHoleSize(-0.08); });
  dom.btnBhLarger.addEventListener('click', () => { noteActivity(); adjustBlackHoleSize(+0.08); });
  dom.optCalm.addEventListener('click', () => {
    noteActivity();
    state.calmMode = !state.calmMode;
    applyComfortFlags();
    announce(state.calmMode ? 'Less motion on.' : 'Less motion off.');
  });
  dom.optContrast.addEventListener('click', () => {
    noteActivity();
    state.highContrast = !state.highContrast;
    applyComfortFlags();
    updateInspectorUI();
    announce(state.highContrast ? 'High contrast on.' : 'High contrast off.');
  });
  dom.optNarrate.addEventListener('click', () => {
    noteActivity();
    state.narrateEnabled = !state.narrateEnabled;
    applyComfortFlags();
    announce(state.narrateEnabled ? 'Read aloud on.' : 'Read aloud off.', true);
  });
  for (const btn of dom.speedBtns) {
    btn.addEventListener('click', () => {
      noteActivity();
      setSpeed(Number(btn.dataset.speed));
    });
  }

  // Close popover when clicking outside
  document.addEventListener('pointerdown', (e) => {
    if (state.menuOpen && !dom.toolsMenu.contains(e.target) && !dom.btnMenu.contains(e.target)) {
      setMenuOpen(false);
    }
  });

  // Inspector controls
  dom.inspClose.addEventListener('click', () => {
    noteActivity();
    selectStar(-1);
    if (state.expandedSysId >= 0) exitSystem(true);
  });
  dom.btnExplore.addEventListener('click', () => {
    noteActivity();
    if (state.selectedStarId >= 0 && layout) {
      const sid = layout.sysId[state.selectedStarId];
      if (sid < layout.totalSystems) expandSystem(sid, state.selectedStarId);
    }
  });
  dom.btnWordNeuron.addEventListener('click', () => {
    noteActivity();
    const st = state.selectedStoryIdx >= 0 ? state.storyTokens[state.selectedStoryIdx] : null;
    if (st && st.topNeuronSysId >= 0) {
      expandSystem(st.topNeuronSysId);
    }
  });
  dom.btnDetails.addEventListener('click', () => {
    noteActivity();
    state.detailsOpen = !state.detailsOpen;
    updateInspectorUI();
  });
  dom.btnPrevSys.addEventListener('click', () => { noteActivity(); stepActiveNeuron(-1); });
  dom.btnNextSys.addEventListener('click', () => { noteActivity(); stepActiveNeuron(+1); });
  dom.btnExitSystem.addEventListener('click', () => { noteActivity(); exitSystem(true); });

  // Complete keyboard & switch-device shortcuts (other than Enter & Esc, all OFF while typing!)
  window.addEventListener('keydown', (e) => {
    noteActivity('mouse');
    const typing = document.activeElement === dom.promptInput;

    if (e.key === 'Escape') {
      if (typing) { dom.promptInput.blur(); return; }
      if (state.menuOpen) { setMenuOpen(false); dom.btnMenu.focus(); return; }
      if (state.tourActive) { endTour(); return; }
      if (state.bhToggled) { setAccessibleBlackHole(false); return; }
      if (state.selectedStarId >= 0) {
        selectStar(-1);
        if (state.expandedSysId >= 0) exitSystem(true);
      } else if (state.expandedSysId >= 0) {
        exitSystem(true);
      }
      return;
    }

    if (e.key === 'Enter' && !typing) {
      if (document.activeElement && (document.activeElement.tagName === 'BUTTON' || document.activeElement.tagName === 'A')) return;
      e.preventDefault();
      startStory(dom.promptInput.value);
      return;
    }

    if (typing || e.metaKey || e.ctrlKey || e.altKey) return;

    const k = e.key;
    if (e.code === 'Space') {
      if (document.activeElement && document.activeElement.tagName === 'BUTTON') return;
      e.preventDefault();
      setPaused(!state.paused);
    } else if (k === 'r' || k === 'R') {
      e.preventDefault();
      startStory(dom.promptInput.value);
    } else if (k === 'c' || k === 'C') {
      e.preventDefault();
      exitSystem(true);
    } else if (k === 'f' || k === 'F') {
      e.preventDefault();
      setFollowThought(!state.followThought);
    } else if (k === 'b' || k === 'B') {
      e.preventDefault();
      setAccessibleBlackHole(!state.bhToggled);
    } else if (k === 'm' || k === 'M') {
      e.preventDefault();
      state.calmMode = !state.calmMode;
      applyComfortFlags();
      announce(state.calmMode ? 'Less motion on.' : 'Less motion off.');
    } else if (k === 'h' || k === 'H') {
      e.preventDefault();
      state.highContrast = !state.highContrast;
      applyComfortFlags();
      updateInspectorUI();
      announce(state.highContrast ? 'High contrast on.' : 'High contrast off.');
    } else if (k === 'v' || k === 'V') {
      e.preventDefault();
      state.narrateEnabled = !state.narrateEnabled;
      applyComfortFlags();
      announce(state.narrateEnabled ? 'Read aloud on.' : 'Read aloud off.', true);
    } else if (k === '[') {
      e.preventDefault();
      stepActiveNeuron(-1);
    } else if (k === ']') {
      e.preventDefault();
      stepActiveNeuron(+1);
    } else if (k === ',' || k === '<') {
      e.preventDefault();
      stepSpeed(-1);
    } else if (k === '.' || k === '>') {
      e.preventDefault();
      stepSpeed(+1);
    } else if (k === '?') {
      e.preventDefault();
      if (state.tourActive) endTour();
      else startTour(0);
    } else if (k === 'ArrowLeft' || k === 'a' || k === 'A') {
      e.preventDefault();
      camera.orbitBy(0.16, 0);
      markHintUsed('orbit');
    } else if (k === 'ArrowRight' || k === 'd' || k === 'D') {
      e.preventDefault();
      camera.orbitBy(-0.16, 0);
      markHintUsed('orbit');
    } else if (k === 'ArrowUp' || k === 'w' || k === 'W') {
      e.preventDefault();
      camera.orbitBy(0, 0.12);
      markHintUsed('orbit');
    } else if (k === 'ArrowDown' || k === 's' || k === 'S') {
      e.preventDefault();
      camera.orbitBy(0, -0.12);
      markHintUsed('orbit');
    } else if (k === '+' || k === '=') {
      e.preventDefault();
      handleZoomStep(0.82);
    } else if (k === '-' || k === '_') {
      e.preventDefault();
      handleZoomStep(1.22);
    }
  });
}

// ---------------------------------------------------------------------------
// Main Render Loop
// ---------------------------------------------------------------------------

function frame(now) {
  requestAnimationFrame(frame);
  if (state.hidden) return;

  const dtMs = now - lastFrameTime;
  lastFrameTime = now;
  const dt = Math.min(0.05, Math.max(0.001, dtMs * 0.001));

  if (state.ready && quality.recordFrame(dtMs, now)) {
    updateViewportMetrics();
  }

  if (!state.paused) elapsedTime += dt;

  const targetLoad = state.ready ? 1.0 : Math.min(0.92, state.downloadFrac);
  if (state.visualLoadProgress < targetLoad) {
    const rate = state.ready ? 2.2 : 2.5;
    state.visualLoadProgress = Math.min(targetLoad, state.visualLoadProgress + dt * rate);
  }

  const expRate = state.calmMode ? 14.0 : 5.2;
  state.expandProgress += (state.expandTarget - state.expandProgress) * (1.0 - Math.exp(-expRate * dt));
  if (state.expandTarget === 0.0 && state.expandProgress < 0.004) {
    state.expandProgress = 0.0;
    if (state.expandedSysId >= 0) {
      state.expandedSysId = -1;
      updateInspectorUI();
    }
  }

  if (state.bhHolding) {
    state.bhStrength = Math.min(1.0, state.bhStrength + dt * 4.5);
    state.bhRadius = Math.min(BH_MAX_RADIUS, state.bhRadius + dt * BH_GROW_RATE);
    state.bhSwirl += dt * (state.calmMode ? 0.45 : 1.4);
    syncBlackHoleWeights(false);
  } else if (state.bhToggled) {
    state.bhStrength = Math.min(1.0, state.bhStrength + dt * 4.5);
    state.bhSwirl += dt * (state.calmMode ? 0.35 : 1.1);
  } else if (state.bhStrength > 0.001) {
    state.bhStrength = Math.max(0.0, state.bhStrength - dt * 4.8);
    state.bhRadius = Math.max(0.0, state.bhRadius * (1.0 - dt * 5.0));
  }

  camera.update(dt, state.paused);

  let flareIntensity = 0.0;
  if (state.ready && state.waveActive && !state.paused) {
    state.wavePhase += dt / state.waveDuration;

    if (state.wavePhase > 0.82 && !state.calmMode) {
      const f = (state.wavePhase - 0.82) / 0.18;
      flareIntensity = Math.sin(Math.min(1.0, f) * Math.PI);
    }

    if (state.wavePhase >= 0.93 && !state.wordCondensed) {
      triggerWordCondensation();
    }

    if (state.wavePhase >= 1.06) {
      if (state.generating) {
        launchNextTokenWave();
      } else {
        state.waveActive = false;
      }
    }
  }

  if (state.ready) {
    updateDynamicAttentionArcs();
    updateLivingSystemPhysics(dt);
  }

  let hlX = 0, hlY = 0, hlZ = 0, hlKind = 0;
  const activeHlId = state.selectedStarId >= 0 ? state.selectedStarId : state.hoveredStarId;
  if (activeHlId >= 0 && layout) {
    const p = layout.getLiveStarPos(
      activeHlId, state.expandedSysId, state.expandProgress,
      state.orbitPhases, state.orbitBreath, state.precession
    );
    hlX = p[0]; hlY = p[1]; hlZ = p[2];
    hlKind = state.selectedStarId >= 0 ? 2 : 1;
  }

  let expX = 0, expY = 0, expZ = 0, expType = 0;
  if (state.expandedSysId >= 0 && layout) {
    const sys = layout.systems[state.expandedSysId];
    expX = sys.center[0]; expY = sys.center[1]; expZ = sys.center[2];
    expType = sys.type;
  }

  if (layout) {
    renderer.syncCrispStarList(layout, state.expandedSysId, state.hoveredStarId, state.selectedStarId);
  }

  renderer.render({
    mvpMatrix: camera.mvpMatrix,
    wavePhase: state.wavePhase,
    waveActive: state.waveActive ? 1.0 : 0.0,
    time: elapsedTime,
    loadProgress: state.visualLoadProgress,
    currentToken: state.currentToken,
    winningToken: Math.max(0, state.pendingNextToken),
    hoveredId: state.hoveredStarId,
    selectedId: state.selectedStarId,
    bhX: state.bhPos[0],
    bhY: state.bhPos[1],
    bhZ: state.bhPos[2],
    bhRadius: state.bhRadius,
    bhStrength: state.bhStrength,
    bhSwirl: state.bhSwirl,
    reducedMotion: state.calmMode,
    cameraDist: camera.dist,
    flareX: state.pendingRimPos[0],
    flareY: state.pendingRimPos[1],
    flareZ: state.pendingRimPos[2],
    flareIntensity,
    highlightX: hlX,
    highlightY: hlY,
    highlightZ: hlZ,
    highlightKind: hlKind,
    expandX: expX,
    expandY: expY,
    expandZ: expZ,
    expandProgress: state.expandProgress,
    expandSysId: state.expandedSysId,
    expandSysType: expType,
    signShapes: state.highContrast,
    orbitPhases: state.orbitPhases,
    orbitBreath: state.orbitBreath,
    precession: state.precession,
    sunEnergy: state.sunEnergy,
    sunSign: state.sunSign,
    inPulse: state.inPulse,
    outPulse: state.outPulse,
    shockRadius: state.shockRadius,
  });
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

function showFallback(reason) {
  dom.fallbackReason.textContent = reason;
  dom.fallbackScreen.hidden = false;
}

function registerOfflineWorker() {
  if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {});
  }
}

async function boot() {
  // Pre-fill custom prompt from ?p=... when opening a shared link
  const sharedPrompt = new URLSearchParams(window.location.search).get('p');
  if (sharedPrompt && sharedPrompt.trim().length > 0) {
    dom.promptInput.value = sharedPrompt.trim().slice(0, 240);
  }

  registerOfflineWorker();
  applyComfortFlags();

  renderer = new WebGPUGalaxyRenderer(dom.canvas);
  renderer.onDeviceLost = (info) => {
    if (info && info.reason !== 'destroyed') {
      showFallback('The graphics context was reset. Reload the page to restart Galaxy.');
    }
  };

  try {
    await renderer.init();
  } catch (err) {
    const msg =
      err instanceof WebGPUUnsupportedError
        ? 'Galaxy draws all 260,032 numbers inside this AI directly on your graphics card, which needs WebGPU.'
        : `Could not start graphics: ${err.message}`;
    showFallback(msg);
    return;
  }

  updateViewportMetrics();
  camera.snapToDefault();
  wireControls();

  window.addEventListener('resize', updateViewportMetrics, { passive: true });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', updateViewportMetrics, { passive: true });
    window.visualViewport.addEventListener('scroll', updateViewportMetrics, { passive: true });
  }

  document.addEventListener('visibilitychange', () => {
    state.hidden = document.hidden;
    if (document.hidden && state.bhHolding) endBlackHole(false);
    if (!document.hidden) lastFrameTime = performance.now();
  });

  interactions = new GalaxyInteractions(dom.canvas, {
    onActivity: (mode) => noteActivity(mode),
    onOrbit: (dYaw, dPitch) => {
      if (state.followThought) {
        state.followThought = false;
        applyComfortFlags();
      }
      camera.orbitBy(dYaw, dPitch);
      markHintUsed('orbit');
    },
    onZoom: (factor) => handleZoomStep(factor),
    onHover: (sx, sy) => {
      if (!state.ready || !layout) return;
      const { w, h } = getViewportSize();
      const ray = camera.screenToLocalRay(sx, sy, w, h);
      const id = layout.pickStar(
        sx, sy, w, h, camera.mvpMatrix, ray.origin, ray.dir,
        14, state.expandedSysId, state.expandProgress,
        state.orbitPhases, state.orbitBreath, state.precession
      );
      showHoverTip(id, sx, sy);
    },
    onHoverLeave: () => hideHoverTip(),
    onTap: (sx, sy, pointerType) => {
      if (!state.ready || !layout) return;
      if (state.menuOpen) { setMenuOpen(false); return; }
      const { w, h } = getViewportSize();
      const ray = camera.screenToLocalRay(sx, sy, w, h);
      const radius = pointerType === 'touch' ? 24 : 15;
      const id = layout.pickStar(
        sx, sy, w, h, camera.mvpMatrix, ray.origin, ray.dir,
        radius, state.expandedSysId, state.expandProgress,
        state.orbitPhases, state.orbitBreath, state.precession
      );
      selectStar(id);
    },
    onDoubleTap: (sx, sy, pointerType) => {
      if (!state.ready || !layout) return;
      const { w, h } = getViewportSize();
      const ray = camera.screenToLocalRay(sx, sy, w, h);
      const radius = pointerType === 'touch' ? 28 : 17;
      const id = layout.pickStar(
        sx, sy, w, h, camera.mvpMatrix, ray.origin, ray.dir,
        radius, state.expandedSysId, state.expandProgress,
        state.orbitPhases, state.orbitBreath, state.precession
      );
      if (id >= 0) {
        const sid = layout.sysId[id];
        if (sid < layout.totalSystems) {
          expandSystem(sid, id);
          return;
        }
      }
      if (state.expandedSysId < 0) {
        const nearSys = layout.findNearestSystemToScreen(sx, sy, w, h, camera.mvpMatrix);
        if (nearSys >= 0) { expandSystem(nearSys); return; }
      } else {
        exitSystem(true);
      }
    },
    onBlackHoleStart: (sx, sy) => startBlackHole(sx, sy),
    onBlackHoleMove: (sx, sy) => moveBlackHole(sx, sy),
    onBlackHoleEnd: () => endBlackHole(false),
  });

  lastFrameTime = performance.now();
  requestAnimationFrame(frame);
  noteActivity();

  engine = new GalaxyEngine();
  try {
    await engine.load({
      ...MODEL_PATHS,
      onHeader(cfg) {
        layout = new GalaxyLayout(cfg);
        renderer.initStarBuffer(layout);
      },
      onWeightsChunk(startIdx, floatChunk) {
        if (!layout) return;
        layout.setWeightsChunk(startIdx, floatChunk);
        renderer.uploadStarRange(layout, startIdx, floatChunk.length);
        state.downloadFrac = Math.min(1.0, (startIdx + floatChunk.length) / layout.totalStars);
      },
    });

    layout.setWeightsChunk(0, engine.getOrigWeightsView());
    layout.finalizeWithWeights();
    renderer.uploadAllStars(layout);
    state.downloadFrac = 1.0;
    state.ready = true;

    if (state.tourActive) {
      goToTourStep(state.tourIndex);
    }

    scheduleNextHint(2600);

    state.autoStartTimer = setTimeout(() => {
      if (!state.started && !state.paused && !state.hidden) {
        startStory(dom.promptInput.value);
      }
    }, AUTO_START_DELAY_MS);
  } catch (err) {
    showFallback(`Failed to load the language model: ${err.message}`);
  }
}

boot();
