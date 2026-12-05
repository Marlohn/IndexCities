/** Core units and shared constants. One tick = one simulated minute. */

export const MIN_PER_DAY = 1440;
export const DAYS_PER_YEAR = 365;
export const MIN_PER_YEAR = MIN_PER_DAY * DAYS_PER_YEAR; // 525_600
export const START_YEAR = 2026;

export const NEED = {
  FOOD: 0,
  ENERGY: 1,
  HYGIENE: 2,
  SOCIAL: 3,
  FUN: 4,
} as const;
export const NEED_COUNT = 5;

export const SEX = { MALE: 0, FEMALE: 1 } as const;

export const HOME = {
  HOUSE: 0,
  APARTMENT: 1,
  SHACK: 2, // informal housing: cheap, low quality
} as const;

export const SECTOR = {
  RETAIL: 0,
  SERVICES: 1,
  INDUSTRY: 2,
  PUBLIC: 3,
} as const;
export const SECTOR_COUNT = 4;
export const SECTOR_NAMES = ['comercio', 'servicos', 'industria', 'publico'] as const;

export const EV_SIM = 1;
export const EV_HOUSEHOLD = 2;

/** Event codes for the internal scheduler (distinct from the chronicle codes). */
export const SEV = {
  DAY: 1,
  MARRY_SEARCH: 2,
  MOVE_SEARCH: 3,
  HOUSEHOLD_MONTH: 4,
  FIRM_MONTH: 5,
  AGE_CHECK: 6,
  JOB_SEARCH: 7,
  // The day of one Sim is a chain of independent events, not one call:
  // planning an activity is not executing it.
  DEPART: 8,
  ARRIVE: 9,
  SHIFT_END: 10,
  SHOP: 11,
  HOME: 12,
} as const;

export const CAT = {
  CHILD: 0,
  STUDENT: 1,
  WORKER: 2,
  UNEMPLOYED: 3,
  RETIRED: 4,
} as const;

export const CAT_NAMES = ['crianca', 'estudante', 'trabalhador', 'desempregado', 'aposentado'] as const;
