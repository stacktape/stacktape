/** An example week of a staging stage that sleeps when unused: the hours it is awake on each day. */
export const IDLE_WEEK: Array<{ day: string; awake: Array<[from: number, to: number]> }> = [
  { day: 'Mon', awake: [[8.5, 18]] },
  { day: 'Tue', awake: [[9, 17.5]] },
  {
    day: 'Wed',
    awake: [
      [9, 12.5],
      [13.5, 18.5]
    ]
  },
  { day: 'Thu', awake: [[8.5, 17]] },
  { day: 'Fri', awake: [[9, 15]] },
  { day: 'Sat', awake: [[11, 12]] },
  { day: 'Sun', awake: [] }
];

/** Hours awake a week, of 168. */
export const IDLE_HOURS = IDLE_WEEK.flatMap(({ awake }) => awake).reduce((sum, [from, to]) => sum + to - from, 0);

/** `awakeHours` from 08:00 to 19:00 on weekdays: up 12 minutes early, asleep 10 minutes after. */
export const AWAKE_HOURS = 5 * (11 + 22 / 60);
