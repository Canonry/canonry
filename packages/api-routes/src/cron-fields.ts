// Match an entire comma-delimited item before node-cron expands ranges.
// Numeric endpoints allow zero padding and wrap-around. Steps need a range
// or a wildcard. The day modifiers are restricted to their own fields.
function item(values: string, modifier?: string): RegExp {
  const value = `0*(?:${values})`
  const stepped = `(?:[*]|${value}-${value})(?:/0*[1-9][0-9]*)?`
  return new RegExp(`^(?:${[value, stepped, modifier].filter(Boolean).join('|')})$`)
}

export const cronFields = [
  { field: 'minute', pattern: item('[0-9]|[1-5][0-9]') },
  { field: 'hour', pattern: item('[0-9]|1[0-9]|2[0-3]') },
  { field: 'dayOfMonth', pattern: item('[1-9]|[12][0-9]|3[01]', '(?:0?[1-9]|[12][0-9]|3[01])[Ww]') },
  { field: 'month', pattern: item('[1-9]|1[0-2]') },
  { field: 'dayOfWeek', pattern: item('[0-7]', '[0-7](?:[Ll]|#[1-5])') },
] as const
