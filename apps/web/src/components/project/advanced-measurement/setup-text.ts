/** "1 Property", "12 Properties": the count a line of setup copy leads with. */
export function counted(count: number, singular: string, plural = `${singular}s`): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? singular : plural}`
}

export function countedProperties(count: number): string {
  return counted(count, 'Property', 'Properties')
}

/** The button that counts Properties' own names, for as many as there are. */
export function countNamesLabel(count: number): string {
  return count === 1 ? 'Count it as a mention' : `Count all ${count} as mentions`
}

/** "A", "A and B", "A, B and C", and past the limit "A, B, C and 4 more". */
export function listed(names: readonly string[], limit = 3): string {
  const shown = names.length > limit ? [...names.slice(0, limit), `${names.length - limit} more`] : names
  return shown.length < 2 ? shown.join('') : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`
}

function decoded(path: string): string {
  try {
    return decodeURI(path)
  } catch {
    return path
  }
}

/** A page address for a list: its path, or its domain too where the pages do not share one. */
export function pageAddress(url: string, withHost = false): string {
  try {
    const { host, pathname, search } = new URL(url)
    const path = `${decoded(pathname)}${search}`
    if (path === '/') return host
    return withHost ? `${host}${path}` : path
  } catch {
    return url
  }
}

/** "example.com/hotels/" from the address of a page in it. */
export function folderAddress(url: string): string {
  try {
    const { host, pathname } = new URL(url)
    return `${host}${decoded(pathname.replace(/[^/]+\/?$/, ''))}`
  } catch {
    return url
  }
}

/** "/hotels/" from the route template of a folder of pages. */
export function folderPath(pathTemplate: string): string {
  return decoded(pathTemplate.replace('{slug}', ''))
}
