/**
 * Central tuning table. Every number that shapes behaviour lives here so that
 * calibration is a one-file change and so that the benchmark results can be
 * reproduced with a documented parameter set.
 *
 * Units: money is "reais per year" for salaries, "reais" for daily prices.
 */

export const B = {
  // ---- need decay, points per hour -------------------------------------
  FOOD_DECAY: 2.6,
  ENERGY_DECAY: 2.9,
  HYGIENE_DECAY: 1.0,
  SOCIAL_DECAY: 0.9,
  FUN_DECAY: 1.15,
  SLEEP_ENERGY_PER_H: 8.2,
  SLEEP_DECAY_ENERGY: 0.9,
  SLEEP_FOOD: 2.2,
  SLEEP_HYGIENE: 0.9,
  SLEEP_SOCIAL: 1.0,
  SLEEP_FUN: 0.6,

  // ---- activity effects, points ---------------------------------------
  // A meal restores 35 points (cap 100): two meals a day keep a person fed,
  // three give slack. The decay is unchanged, so skipping one meal no longer
  // means hunger by itself (small local AI decision, pending human review).
  MEAL_BREAKFAST: 35,
  MEAL_LUNCH: 35,
  MEAL_DINNER: 35,
  SHOWER: 38,
  WORK_ENERGY: 10,
  WORK_FUN: 4,
  WORK_SOCIAL: 6,
  COMMUTE_ENERGY_PER_MIN: 0.05,
  COMMUTE_FUN_PER_MIN: 0.03,
  LEISURE_FUN_PER_H: 7,
  LEISURE_SOCIAL_PER_H: 0.6,
  FAMILY_SOCIAL: 14,
  OUTING_FUN: 18,
  OUTING_SOCIAL: 25,
  EXERCISE_ENERGY: 6,
  EXERCISE_FUN: 4,

  // ---- prices ----------------------------------------------------------
  PRICE_FOOD: 6,
  PRICE_LEISURE_HOUR: 5,
  FARE: 3,
  UTILITIES_DAY: 3,
  TAX: 0.12,
  /** Share of net income spent on everyday goods and services beyond food. */
  CONSUMPTION_PROPENSITY: 0.4,
  /** Share of household consumption that is imported and leaves the local loop. */
  IMPORT_SHARE: 0.18,
  /** External demand: a city sells to the rest of the country. Balanced
   * against imports so the trade surplus does not inflate the money supply. */
  EXPORT_PER_WORKER: 11_000,
  /** Capital cost of one additional job (imported equipment). */
  INVEST_PER_JOB: 48_000,
  LUXURY_THRESHOLD: 15_000,
  LUXURY_RATE: 0.0006,
  CHILD_BENEFIT: 260,
  MIN_PENSION: 16_000,
  /** Annual support for students in higher education living away from parents.
   * Without it, student couples had zero income and cycled through eviction. */
  STUDENT_GRANT: 9_600,

  // ---- infrastructure: water, energy, sewage (per day, per person/worker) --
  /** Cubic metres per resident and per worker per day. */
  WATER_PER_PERSON: 0.15,
  WATER_PER_WORKER: 0.1,
  /** MWh per resident and per worker per day. */
  ENERGY_PER_PERSON: 0.006,
  ENERGY_PER_WORKER: 0.01,
  /** Tariffs paid by consumers to the city treasury. */
  WATER_PRICE: 4,
  ENERGY_PRICE: 300,
  /** Capacity of one plant and its construction cost (treasury money). */
  WATER_PLANT_CAP: 3_000,
  COST_WATER_PLANT: 2_000_000,
  WIND_TURBINE_CAP: 20,
  COST_WIND_TURBINE: 1_500_000,
  SEWAGE_PLANT_CAP: 2_500,
  COST_SEWAGE_PLANT: 1_200_000,
  /** Monthly upkeep per unit of installed capacity. */
  UPKEEP_WATER: 0.4,
  UPKEEP_ENERGY: 6,
  UPKEEP_SEWAGE: 0.3,
  /** Meals produced per industry worker per day. Calibrated so a mature 10k
   * city produces slightly more than it eats and keeps a buffer. */
  FOOD_PER_WORKER_DAY: 40,
  /** Days of consumption the city can store. */
  FOOD_STOCK_DAYS: 5,
  /** Meals a shop aims to keep in its own warehouse (days of demand). */
  FOOD_SHOP_DAYS: 4,
  /** Meals carried by one delivery truck. */
  FOOD_DELIVERY_CAP: 2_000,
  /** Smallest order worth a truck: tiny top-ups would flood the roads. */
  FOOD_DELIVERY_MIN: 500,
  /** Maximum delivery trips per day (fleet size). */
  FOOD_MAX_DELIVERIES: 80,
  /** Wholesale price a shop pays a local producer, per meal. */
  FOOD_WHOLESALE: 3,
  /** Import price per meal when the local chain cannot deliver. */
  FOOD_IMPORT_PRICE: 4,
  /** Freight per meal and commercial margin in the shop's sale price. */
  FOOD_FREIGHT: 0.2,
  RETAIL_MARGIN: 2.0,
  /** Meals sold per shop worker per month: staffing follows this. Derived
   * from the official census (540 meals/day for 108 employees = 5/day), a
   * local AI decision pending human review, not a number from our own output.
   * Revised by the supervisor to 600 on 06/12 (a server handles ~25 meals a
   * day), so a salary is worth ~50-70 meals, as in a real restaurant where
   * food is 30-35% of the sale price. */
  SHOP_SALES_PER_WORKER: 600,
  /** Warehouse cap of one producer, in meals. */
  FOOD_FIRM_CAP: 20_000,
  /** Fuel per car trip, price paid by the driver and import price. */
  FUEL_PER_TRIP: 1,
  FUEL_PRICE: 1.5,
  FUEL_IMPORT_PRICE: 4,
  /** Days of car trips the city keeps in fuel stock. */
  FUEL_STOCK_DAYS: 12,
  /** Days a ordered home takes to be built. */
  BUILD_DAYS: 30,
  DIVIDEND_THRESHOLD: 4_000_000,
  DIVIDEND_RATE: 0.3,

  // ---- wages (annual, gross) ------------------------------------------
  WAGE_RETAIL: 24_000,
  WAGE_SERVICES: 32_000,
  WAGE_INDUSTRY: 30_000,
  WAGE_PUBLIC: 36_000,
  PENSION_RATE: 0.45,

  // ---- health / happiness ---------------------------------------------
  HEALTH_RECOVERY: 0.08,
  HAPPINESS_RECOVERY: 0.15,
  HUNGER_HEALTH_PENALTY: 0.35,

  // ---- demography ------------------------------------------------------
  MARRIAGE_BASE: 0.00025,
  DIVORCE_BASE: 0.00006,
  UNIVERSITY_EDU: 16,
  HIGH_SCHOOL_EDU: 12,
  // Realised fertility sits well below the biological schedule because only
  // partnered women give birth. Calibrated with 80-year runs, measured on the
  // daily population minimum: at 1.35 seed 1 fell to 9,956 (below the 10k
  // floor); 1.55 held ~11.8k; 1.75 reached 14.8k and worsened overcrowding.
  FERTILITY_SCALE: 1.55,
  // Mortality improvement: a city that gets richer, healthier and better
  // served lives longer. Applied to the Gompertz hazard.
  MORTALITY_SCALE: 0.88,
  /** Minimum gap between voluntary moves, in days: a privacy move should not
   * be undone by an aspiration move the following month. */
  MOVE_COOLDOWN_DAYS: 180,
} as const;
