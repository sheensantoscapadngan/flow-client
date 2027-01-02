// electron-builder's afterPack (electron-builder.yml): stops a package that would go out without flow-link, or with
// one for another processor, or with files other than the ones scripts/build-link.mjs built and stamped. A missing
// extraResources source only gets a warning from electron-builder, so this is where every package is checked, however
// it was started: before it is signed (Mac) or wrapped into an AppImage, .deb or .rpm (Linux).
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { check, describeBinary, release, sha256 } from './build-link.mjs'

const ARCH = ['ia32', 'x64', 'armv7l', 'arm64', 'universal'] // builder-util's Arch, by number

/** What is wrong with the link files in a packed app's resources folder, against the build they came from. */
export function packedProblems({ resources, built, os, arch }) {
  const record = JSON.parse(readFileSync(join(built, 'stamp.json'), 'utf8'))
  const problems = []
  for (const name of os === 'mac' ? ['flow-link', 'Flow', 'flow-select'] : ['flow-link']) {
    const file = join(resources, 'link', name)
    if (!existsSync(file)) {
      problems.push(`link/${name} is not in the package.`)
      continue
    }
    const bytes = readFileSync(file)
    const is = describeBinary(bytes)
    if (!is || is.format !== (os === 'mac' ? 'macho' : 'elf') || is.arch !== arch) problems.push(`link/${name} in the package is ${is ? `for ${is.arch} (${is.format})` : 'not a program'}, not for ${os} ${arch}.`)
    if (!(statSync(file).mode & 0o100)) problems.push(`link/${name} in the package is not marked as a program.`)
    if (sha256(bytes) !== record.files[`${os}-${arch}/${name}`]?.sha256) problems.push(`link/${name} in the package is not build/link/${os}-${arch}/${name}.`)
  }
  const manifest = join(resources, 'link', 'assets.json')
  if (!existsSync(manifest)) problems.push('link/assets.json is not in the package.')
  else if (!readFileSync(manifest).equals(readFileSync(join(built, 'assets.json')))) problems.push('link/assets.json in the package is not build/link/assets.json.')
  return problems
}

export default async function afterPack(context) {
  const os = context.electronPlatformName === 'darwin' ? 'mac' : context.electronPlatformName === 'linux' ? 'linux' : null
  if (!os) return
  const arch = ARCH[context.arch]
  const built = join(context.packager.projectDir, 'build', 'link')
  const resources = os === 'mac' ? join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources') : join(context.appOutDir, 'resources')
  // The build first (is it whole, and from this checkout's link/), then what of it reached the package.
  const stale = check({ out: built, link: join(import.meta.dirname, '..', '..', 'link'), base: release().base, sets: [os] })
  const problems = stale.length ? stale : packedProblems({ resources, built, os, arch })
  if (problems.length) throw new Error(`Flow for ${os} ${arch} was not packaged: ${problems.join(' ')} scripts/build-link.mjs builds them (app/README.md, "Package it").`)
}
