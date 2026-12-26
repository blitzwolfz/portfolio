// Adaptive detail-level selector targeting classic chunky pixel-art scale (~280-320px wide on desktop,
// ~180-210px wide on portrait iPhones). Always renders 100% of the 260,032 real weights.

export const QUALITY_TIERS = [
  {
    name: 'low',
    maxDpr: 1.5,
    desktopArtWidth: 256,
    mobileArtWidth: 168,
    bloomLevels: 1,
    arcSegments: 20,
  },
  {
    name: 'medium',
    maxDpr: 2.0,
    desktopArtWidth: 288,
    mobileArtWidth: 192,
    bloomLevels: 2,
    arcSegments: 26,
  },
  {
    name: 'high',
    maxDpr: 2.0,
    desktopArtWidth: 320,
    mobileArtWidth: 208,
    bloomLevels: 2,
    arcSegments: 32,
  },
];

export class AdaptiveQuality {
  constructor() {
    const isCoarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    this.tierIndex = isCoarse ? 1 : 2;
    this.emaFrameMs = 16.6;
    this.sampleCount = 0;
    this.lastSwitchTime = performance.now();
    this.cooldownMs = 2200;
  }

  get current() {
    return QUALITY_TIERS[this.tierIndex];
  }

  recordFrame(dtMs, now) {
    if (dtMs <= 0 || dtMs > 120) return false;
    this.sampleCount++;
    const alpha = this.sampleCount < 20 ? 0.18 : 0.08;
    this.emaFrameMs = this.emaFrameMs * (1 - alpha) + dtMs * alpha;

    if (this.sampleCount < 24) return false;
    if (now - this.lastSwitchTime < this.cooldownMs) return false;

    if (this.emaFrameMs > 24.0 && this.tierIndex > 0) {
      this.tierIndex--;
      this.lastSwitchTime = now;
      this.emaFrameMs = 16.6;
      return true;
    }

    if (this.emaFrameMs < 13.5 && this.tierIndex < QUALITY_TIERS.length - 1 && this.sampleCount < 140) {
      this.tierIndex++;
      this.lastSwitchTime = now;
      this.emaFrameMs = 16.6;
      return true;
    }

    return false;
  }
}
