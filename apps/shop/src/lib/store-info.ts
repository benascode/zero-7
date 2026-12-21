/**
 * Store information. Static for now (as on the Squarespace website, Nov. 2026); staff will
 * maintain it with the CMS module.
 */
export type DayKey = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

export const OPENING_HOURS: ReadonlyArray<{ day: DayKey; slots: ReadonlyArray<[string, string]> }> =
  [
    {
      day: 'mon',
      slots: [
        ['10:00', '11:45'],
        ['13:00', '18:30'],
      ],
    },
    { day: 'tue', slots: [['10:00', '14:00']] },
    {
      day: 'wed',
      slots: [
        ['10:00', '11:45'],
        ['13:00', '18:30'],
      ],
    },
    {
      day: 'thu',
      slots: [
        ['10:00', '11:45'],
        ['13:00', '18:30'],
      ],
    },
    {
      day: 'fri',
      slots: [
        ['10:00', '11:45'],
        ['13:00', '18:30'],
      ],
    },
    { day: 'sat', slots: [['10:00', '17:00']] },
    { day: 'sun', slots: [] },
  ];
