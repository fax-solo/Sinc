import type { OnboardingStep } from '../../features/onboarding/onboardingModel';

export const HEADER_HEIGHT = 56;

export interface RecordPlace {
  /** Centre of the record, in window coordinates. */
  x: number;
  y: number;
  diameter: number;
}

export interface Stage {
  /** The record is laid out once at this size and only ever scaled down. */
  baseDiameter: number;
  places: Record<OnboardingStep, RecordPlace>;
  sleeveSize: number;
}

/** Where the record rests on every step, for one window size. */
export function createStage(width: number, height: number, topInset: number): Stage {
  const top = topInset + HEADER_HEIGHT;
  const identity = Math.min(236, height * 0.27);
  const genres = Math.min(248, height * 0.28);
  const artists = Math.min(210, width * 0.52);
  const sleeveSize = Math.min(width * 0.58, height * 0.29, 260);
  const largest = Math.max(identity, genres, artists, sleeveSize * 0.94);
  return {
    baseDiameter: largest,
    sleeveSize,
    places: {
      // Waiting below the screen; it rolls in once the cover wall has gone.
      welcome: { x: width / 2, y: height + largest, diameter: largest },
      account: { x: width - artists * 0.2, y: top + artists * 0.36, diameter: artists },
      identity: { x: width / 2, y: top + identity / 2, diameter: identity },
      genres: { x: width / 2, y: top + genres / 2, diameter: genres },
      artists: { x: width - artists * 0.2, y: top + artists * 0.36, diameter: artists },
      finish: {
        x: width / 2 + sleeveSize * 0.27,
        y: top + 12 + sleeveSize / 2,
        diameter: sleeveSize * 0.94,
      },
    },
  };
}
