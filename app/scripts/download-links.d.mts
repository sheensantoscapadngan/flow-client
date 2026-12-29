// The types of download-links.mjs for the tests (the script itself is plain JavaScript, run by node).
/** One installer under a name that never changes: the name, the installer it copies, and the system it is for. */
export interface Download {
  name: string
  installer: (version: string) => string
  os: 'mac' | 'linux'
}
export const DOWNLOADS: Download[]
export function downloadUrl(repoSlug: string, name: string): string
/** One file of a release as GitHub lists it; the digest is "sha256:…" when GitHub gives one. */
export interface ReleaseAsset {
  name: string
  size: number
  digest?: string | null
}
export interface DownloadProblem extends Download {
  kind: 'absent' | 'missing' | 'differs'
  why: string
}
export function downloadProblems(version: string, assets: ReleaseAsset[]): DownloadProblem[]
