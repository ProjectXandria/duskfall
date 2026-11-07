export type TierName = 'mobile' | 'desktop';

export interface TierConfig {
  name: TierName;
  pixelRatioCap: number;
  antialias: boolean;
  shadows: boolean;
  maxDrawCalls: number;
  propDensity: number; // 0..1 multiplier on scatter counts (counts only, same code paths)
  pedCount: number;
  gangCap: number;
  copCap: number;
  skylineWindows: boolean; // emissive window texture density detail
  // Wave 4 rendering gates
  bloom: boolean;          // UnrealBloomPass in the post chain
  postAA: boolean;         // FXAA pass (composer bypasses context MSAA)
  rtSamples: number;       // MSAA samples on the composer's render target
  waterReflection: boolean; // planar Reflector under the water (desktop)
}

export const TIERS: Record<TierName, TierConfig> = {
  mobile: {
    name: 'mobile',
    pixelRatioCap: 1.5,
    antialias: false,
    shadows: false,
    maxDrawCalls: 150,
    propDensity: 0.6,
    pedCount: 8,
    gangCap: 6,
    copCap: 4,
    skylineWindows: true,
    bloom: false,
    postAA: true,
    rtSamples: 0,
    waterReflection: false,
  },
  desktop: {
    name: 'desktop',
    pixelRatioCap: 2,
    antialias: true,
    shadows: true,
    maxDrawCalls: 400,
    propDensity: 1,
    pedCount: 16,
    gangCap: 10,
    copCap: 6,
    skylineWindows: true,
    bloom: true,
    postAA: true,
    rtSamples: 4,
    waterReflection: true,
  },
};

export function detectTier(): TierName {
  if (typeof navigator === 'undefined') return 'desktop';
  const params = new URLSearchParams(location.search);
  const force = params.get('tier');
  if (force === 'mobile' || force === 'desktop') return force;
  if (/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)) return 'mobile';
  return 'desktop';
}

export const SAVE_KEY = 'duskfall-save-v1';
export const WORLD_SEED = 1337;
