// Unified pointer, touch, wheel, trackpad pinch, hover, tap/double-tap,
// and press-and-hold Black Hole gesture controller for Galaxy.
// Prevents browser page zoom, scroll, callout, and selection interference on canvas.

const DRAG_THRESHOLD_PX = 8;
const HOLD_DELAY_MS = 340;
const DOUBLE_TAP_MS = 320;
const DOUBLE_TAP_DIST_PX = 28;

export class GalaxyInteractions {
  constructor(canvas, callbacks) {
    this.canvas = canvas;
    this.cb = callbacks;

    this.activePointers = new Map(); // pointerId -> { x, y, startX, startY, type }
    this.isDragging = false;
    this.isPinching = false;
    this.lastPinchDist = 0;

    this.holdTimer = null;
    this.holdPointerId = null;
    this.blackHoleHeld = false;

    this.lastTapTime = 0;
    this.lastTapX = 0;
    this.lastTapY = 0;

    this.hoverRafScheduled = false;
    this.pendingHoverX = 0;
    this.pendingHoverY = 0;

    this._bindEvents();
  }

  _bindEvents() {
    const el = this.canvas;

    el.addEventListener('pointerdown', (e) => this._onPointerDown(e));
    window.addEventListener('pointermove', (e) => this._onPointerMove(e));
    window.addEventListener('pointerup', (e) => this._onPointerUp(e));
    window.addEventListener('pointercancel', (e) => this._onPointerCancel(e));
    el.addEventListener('pointerleave', () => {
      if (this.cb.onHoverLeave) this.cb.onHoverLeave();
    });

    // Mouse wheel & macOS/Windows trackpad pinch-to-zoom (ctrlKey=true)
    el.addEventListener('wheel', (e) => this._onWheel(e), { passive: false });

    // Prevent Safari iOS/macOS native pinch-to-zoom page gestures on the canvas
    const preventGesture = (e) => {
      e.preventDefault();
      if (this.cb.onActivity) this.cb.onActivity('touch');
    };
    el.addEventListener('gesturestart', preventGesture, { passive: false });
    el.addEventListener('gesturechange', preventGesture, { passive: false });
    el.addEventListener('gestureend', preventGesture, { passive: false });

    // Prevent long-press context menu / callout on iPhone Safari & desktop right-click over galaxy
    el.addEventListener('contextmenu', (e) => e.preventDefault());

    // Prevent iOS Safari multi-touch native zoom / page scroll when touching the galaxy
    el.addEventListener(
      'touchstart',
      (e) => {
        if (e.touches.length >= 2) e.preventDefault();
      },
      { passive: false }
    );
    el.addEventListener(
      'touchmove',
      (e) => {
        e.preventDefault();
      },
      { passive: false }
    );
  }

  _clearHoldTimer() {
    if (this.holdTimer !== null) {
      clearTimeout(this.holdTimer);
      this.holdTimer = null;
    }
  }

  _releaseBlackHole() {
    this._clearHoldTimer();
    if (this.blackHoleHeld) {
      this.blackHoleHeld = false;
      this.holdPointerId = null;
      if (this.cb.onBlackHoleEnd) this.cb.onBlackHoleEnd();
    }
  }

  _onPointerDown(e) {
    // Only primary mouse button or touch/pen
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();

    const mode = e.pointerType === 'touch' ? 'touch' : 'mouse';
    if (this.cb.onActivity) this.cb.onActivity(mode);

    // Blur text input cleanly when interacting with the galaxy
    if (document.activeElement && document.activeElement.tagName === 'INPUT') {
      document.activeElement.blur();
    }

    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic/unsupported capture
    }

    this.activePointers.set(e.pointerId, {
      x: e.clientX,
      y: e.clientY,
      startX: e.clientX,
      startY: e.clientY,
      type: e.pointerType,
    });

    if (this.activePointers.size === 1) {
      this.isDragging = false;
      this.isPinching = false;
      this.holdPointerId = e.pointerId;
      const sx = e.clientX;
      const sy = e.clientY;
      this._clearHoldTimer();
      this.holdTimer = setTimeout(() => {
        this.holdTimer = null;
        if (
          this.activePointers.size === 1 &&
          this.holdPointerId === e.pointerId &&
          !this.isDragging &&
          !this.isPinching
        ) {
          this.blackHoleHeld = true;
          if (this.cb.onBlackHoleStart) this.cb.onBlackHoleStart(sx, sy);
        }
      }, HOLD_DELAY_MS);
    } else if (this.activePointers.size === 2) {
      // Second finger landed -> cancel black hole hold and begin two-finger pinch zoom
      this._releaseBlackHole();
      this.isPinching = true;
      this.isDragging = true;
      const pts = Array.from(this.activePointers.values());
      this.lastPinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    }
  }

  _onPointerMove(e) {
    const mode = e.pointerType === 'touch' ? 'touch' : 'mouse';

    // Desktop hover over canvas when no button is pressed
    if (!this.activePointers.has(e.pointerId)) {
      if (e.pointerType === 'mouse' && e.target === this.canvas) {
        if (this.cb.onActivity) this.cb.onActivity('mouse');
        this.pendingHoverX = e.clientX;
        this.pendingHoverY = e.clientY;
        if (!this.hoverRafScheduled) {
          this.hoverRafScheduled = true;
          requestAnimationFrame(() => {
            this.hoverRafScheduled = false;
            if (this.activePointers.size === 0 && this.cb.onHover) {
              this.cb.onHover(this.pendingHoverX, this.pendingHoverY);
            }
          });
        }
      }
      return;
    }

    if (this.cb.onActivity) this.cb.onActivity(mode);

    const p = this.activePointers.get(e.pointerId);
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;

    // Two-finger pinch zoom (+ gentle midpoint orbit)
    if (this.activePointers.size >= 2) {
      const pts = Array.from(this.activePointers.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      if (this.lastPinchDist > 4 && dist > 4) {
        const factor = this.lastPinchDist / dist;
        if (this.cb.onZoom) this.cb.onZoom(factor);
      }
      this.lastPinchDist = dist;
      return;
    }

    // If holding a black hole, gently track small drift without cancelling; large drag moves it!
    if (this.blackHoleHeld && e.pointerId === this.holdPointerId) {
      if (this.cb.onBlackHoleMove) this.cb.onBlackHoleMove(e.clientX, e.clientY);
      return;
    }

    const totalMove = Math.hypot(p.x - p.startX, p.y - p.startY);
    if (!this.isDragging && totalMove > DRAG_THRESHOLD_PX) {
      this.isDragging = true;
      this._clearHoldTimer();
      if (this.cb.onHoverLeave) this.cb.onHoverLeave();
    }

    if (this.isDragging) {
      const sens = e.pointerType === 'touch' ? 0.0062 : 0.0052;
      if (this.cb.onOrbit) this.cb.onOrbit(-dx * sens, dy * sens);
    }
  }

  _onPointerUp(e) {
    if (!this.activePointers.has(e.pointerId)) return;
    const p = this.activePointers.get(e.pointerId);
    this.activePointers.delete(e.pointerId);

    try {
      this.canvas.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }

    if (this.blackHoleHeld && e.pointerId === this.holdPointerId) {
      this._releaseBlackHole();
      return;
    }

    this._clearHoldTimer();

    if (this.activePointers.size === 0) {
      const wasTap = !this.isDragging && !this.isPinching;
      this.isDragging = false;
      this.isPinching = false;
      this.holdPointerId = null;

      if (wasTap) {
        const now = performance.now();
        const dtTap = now - this.lastTapTime;
        const dTap = Math.hypot(p.x - this.lastTapX, p.y - this.lastTapY);
        const isDouble = dtTap < DOUBLE_TAP_MS && dTap < DOUBLE_TAP_DIST_PX;
        this.lastTapTime = isDouble ? 0 : now;
        this.lastTapX = p.x;
        this.lastTapY = p.y;

        if (isDouble && this.cb.onDoubleTap) {
          this.cb.onDoubleTap(p.x, p.y, p.type);
        } else if (this.cb.onTap) {
          this.cb.onTap(p.x, p.y, p.type);
        }
      }
    } else if (this.activePointers.size === 1) {
      this.isPinching = false;
    }
  }

  _onPointerCancel(e) {
    if (!this.activePointers.has(e.pointerId)) return;
    this.activePointers.delete(e.pointerId);
    this._releaseBlackHole();
    if (this.activePointers.size === 0) {
      this.isDragging = false;
      this.isPinching = false;
    }
  }

  _onWheel(e) {
    e.preventDefault();
    if (this.cb.onActivity) this.cb.onActivity('mouse');
    if (this.cb.onHoverLeave) this.cb.onHoverLeave();

    // Normalize line/page/pixel deltas & trackpad pinch (ctrlKey=true on macOS/Windows trackpads)
    let dy = e.deltaY;
    if (e.deltaMode === 1) dy *= 24;
    else if (e.deltaMode === 2) dy *= 320;

    const sens = e.ctrlKey ? 0.0085 : 0.00145;
    const clamped = Math.max(-0.35, Math.min(0.35, dy * sens));
    const factor = Math.exp(clamped);
    if (this.cb.onZoom) this.cb.onZoom(factor);
  }
}
