export interface BacklinkRow {
  targetDomain: string
  linkingDomain: string
  numHosts: number
}

export interface DomainRanks {
  /** How many sites the release ranks. */
  sitesInRelease: number
  rows: { domain: string; rank: number; harmonicCentrality: number }[]
}
