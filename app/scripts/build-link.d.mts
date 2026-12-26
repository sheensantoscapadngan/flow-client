export type LinkSet = 'mac' | 'linux'
export interface Program { path: string; set: LinkSet; format: 'macho' | 'elf'; arch: 'arm64' | 'x64' }
export interface Described { format: 'macho' | 'elf'; arch: string; program: boolean; static: boolean }
export interface Relay { version: string; x86_64: { url: string; sha256: string }; aarch64: { url: string; sha256: string } }
export interface Manifest { version: string; base: string; files: Record<string, { sha256: string }>; relay: Relay }
export interface Stamp { sources: string; built_on: string; files: Record<string, { sha256: string; size: number }> }

export const ASSETS: { x64: string; arm64: string }
export const PROGRAMS: Program[]
export function sha256(bytes: Uint8Array | string): string
export function describeBinary(bytes: Uint8Array): Described | null
export function linkVersion(cargoToml: string): string
export function publishRepo(builderYml: string): { owner: string; name: string } | null
export function releaseBase(repoSlug: string, appVersion: string): string
export function manifest(from: { version: string; base: string; checksums: { x64?: unknown; arm64?: unknown }; relay: unknown }): Manifest
export function manifestText(m: Manifest): string
export function sourceFiles(link: string): string[]
export function sourcesHash(link: string, base: string): string
export function expected(sets: LinkSet[]): string[]
export function stamp(of: { out: string; sources: string; builtOn: string }): Stamp
export function check(what: { out: string; link: string; base: string; sets: LinkSet[] }): string[]
export function release(appDir?: string): { appVersion: string; repo: string; base: string; version: string }
export function versionIn(printed: string | null | undefined): string | null
