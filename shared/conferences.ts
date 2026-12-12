export const conferenceVenues = [
  'NeurIPS', 'ICML', 'ICLR', 'ACL', 'EMNLP', 'NAACL', 'KDD', 'SIGIR', 'WWW', 'AAAI',
] as const

export type ConferenceVenue = typeof conferenceVenues[number]

const venues: ReadonlySet<unknown> = new Set(conferenceVenues)

export function isConferenceVenue(value: unknown): value is ConferenceVenue {
  return venues.has(value)
}

export const conferenceProceedings: Readonly<Record<ConferenceVenue, string>> = {
  NeurIPS: 'https://proceedings.neurips.cc/',
  ICML: 'https://proceedings.mlr.press/',
  ICLR: 'https://proceedings.iclr.cc/',
  ACL: 'https://aclanthology.org/venues/acl/',
  EMNLP: 'https://aclanthology.org/venues/emnlp/',
  NAACL: 'https://aclanthology.org/venues/naacl/',
  KDD: 'https://www.kdd.org/conferences',
  SIGIR: 'https://sigir.hosting.acm.org/conferences/sponsored-conferences/',
  WWW: 'https://www.sigweb.org/the-web-conf/',
  AAAI: 'https://aaai.org/aaai-publications/aaai-conference-proceedings/',
}

const acmVenues: ReadonlySet<ConferenceVenue> = new Set(['KDD', 'SIGIR', 'WWW'])
const publisherHosts: Record<ConferenceVenue, readonly string[]> = {
  NeurIPS: ['proceedings.neurips.cc', 'papers.nips.cc'],
  ICML: ['proceedings.mlr.press'],
  ICLR: ['proceedings.iclr.cc', 'iclr.cc', 'openreview.net'],
  ACL: ['aclanthology.org'],
  EMNLP: ['aclanthology.org'],
  NAACL: ['aclanthology.org'],
  KDD: ['dl.acm.org'],
  SIGIR: ['dl.acm.org'],
  WWW: ['dl.acm.org'],
  AAAI: ['aaai.org', 'ojs.aaai.org', 'proceedings.aaai.org'],
}

export function isConferenceSourceUrl(value: unknown, venue: ConferenceVenue): boolean {
  if (typeof value !== 'string') return false
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.pathname === '/') {
    return false
  }
  if (url.hostname === 'doi.org') return acmVenues.has(venue) && /^\/10\.1145\/.+/u.test(url.pathname)
  return publisherHosts[venue].includes(url.hostname)
}

export function isArxivPaperUrl(value: unknown): value is string {
  // Accept the same paper paths and identifiers as briefing_extract_arxiv_id.
  return typeof value === 'string'
    && /^https?:\/\/(?:www\.|export\.)?arxiv\.org\/(?:abs|pdf|html)\/(?:\d{4}\.\d{4,5}|[a-z][a-z0-9.-]*\/\d{7})(?:v\d+)?(?:\.pdf)?(?:[?#].*)?$/iu.test(value)
}
