const rtFormat = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto', style: 'short' });

function getTimeAdjustments(time_ms, now_ms) {
  let timeAdjustments = [];
  if (now_ms - time_ms < 1000 * 120) {
    timeAdjustments = ['second', 1000];
  } else if (now_ms - time_ms < 1000 * 60 * 60) {
    timeAdjustments = ['minute', 1000 * 60];
  } else if (now_ms - time_ms < 1000 * 60 * 60 * 24) {
    timeAdjustments = ['hour', 1000 * 60 * 60];
  } else if (now_ms - time_ms < 1000 * 60 * 60 * 24 * 7) {
    timeAdjustments = ['day', 1000 * 60 * 60 * 24];
  } else if (now_ms - time_ms < 1000 * 60 * 60 * 24 * 30 * 2) {
    timeAdjustments = ['week', 1000 * 60 * 60 * 24 * 7];
  } else {
    timeAdjustments = ['month', 1000 * 60 * 60 * 24 * 30];
  }
  return { timeGranularity: timeAdjustments[0], timeMsFactor: timeAdjustments[1] };
}

/** Format a timestamp as a short relative string (same buckets as RankTable `latest`). */
export function formatRelative(ms, now = Date.now()) {
  const { timeGranularity, timeMsFactor } = getTimeAdjustments(ms, now);
  return rtFormat.format(Math.round((ms - now) / timeMsFactor), timeGranularity);
}
