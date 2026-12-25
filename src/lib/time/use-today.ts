import { useReducer } from 'react';
import { localDayAt } from '@/lib/time/relative-day';
import { useWakeAt } from '@/lib/time/use-wake-at';

function newDate(): Date {
  return new Date();
}

/** The current time, read again at local midnight and when the app returns to the foreground. */
export function useToday(): Date {
  const [now, refresh] = useReducer(newDate, undefined, newDate);
  useWakeAt(localDayAt(1, now).getTime(), now, refresh);
  return now;
}
