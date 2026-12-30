// The guard for remote access: no code in the main process may start ssh (or scp, sftp, rsync) with arguments that
// do not come from the shared builders, because only those add the pipe of a machine reached through remote access
// (src/main/ssh.ts hostArgs, src/main/link.ts linkArgs). A call that left it out would dial such a machine directly.
// This reads the source of src/main, finds every place ssh is started, and fails on one built by hand; it also checks
// that the program ends with the app on every way out, and that it is never started with demo data.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const MAIN = join(import.meta.dirname, '..', '..', 'src', 'main')
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : /\.tsx?$/.test(f) ? [join(dir, f)] : []))

/** The source with its comments blanked (same length, same lines), so what a comment says about ssh is not code. */
export function withoutComments(text: string): string {
  let out = ''
  let i = 0
  /** Template literals nest: `${ … }` holds code again. */
  const stack: ('code' | 'template')[] = ['code']
  const depth: number[] = [0]
  while (i < text.length) {
    const c = text[i]
    const two = text.slice(i, i + 2)
    const mode = stack[stack.length - 1]
    if (mode === 'template') {
      if (c === '\\') {
        out += text.slice(i, i + 2)
        i += 2
      } else if (c === '`') {
        stack.pop()
        depth.pop()
        out += c
        i++
      } else if (two === '${') {
        stack.push('code')
        depth.push(0)
        out += two
        i += 2
      } else {
        out += c
        i++
      }
      continue
    }
    if (two === '//') {
      const end = text.indexOf('\n', i)
      const stop = end < 0 ? text.length : end
      out += ' '.repeat(stop - i)
      i = stop
    } else if (two === '/*') {
      const end = text.indexOf('*/', i + 2)
      const stop = end < 0 ? text.length : end + 2
      out += text.slice(i, stop).replace(/[^\n]/g, ' ')
      i = stop
    } else if (c === "'" || c === '"') {
      let j = i + 1
      while (j < text.length && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1
      out += text.slice(i, j + 1)
      i = j + 1
    } else if (c === '`') {
      stack.push('template')
      depth.push(0)
      out += c
      i++
    } else if (c === '{') {
      depth[depth.length - 1]++
      out += c
      i++
    } else if (c === '}') {
      if (stack.length > 1 && depth[depth.length - 1] === 0) {
        stack.pop()
        depth.pop()
      } else {
        depth[depth.length - 1]--
      }
      out += c
      i++
    } else {
      out += c
      i++
    }
  }
  return out
}

/** The text from the bracket at `open` to the one that closes it. */
function group(code: string, open: number): string {
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' }
  const closing: string[] = []
  for (let i = open; i < code.length; i++) {
    const c = code[i]
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1
      while (j < code.length && code[j] !== c) j += code[j] === '\\' ? 2 : 1
      i = j
    } else if (pairs[c]) {
      closing.push(pairs[c])
    } else if (c === closing[closing.length - 1]) {
      closing.pop()
      if (!closing.length) return code.slice(open, i + 1)
    }
  }
  return code.slice(open)
}

/** What proves an argument list goes through the shared builders. */
const BUILT = /\bhostArgs\(|\blinkArgs\(|\bthis\.base\(\)|\bthis\.sshArgs\(|\.ttyArgs\(/
const PROGRAMS = 'ssh|scp|sftp|rsync'

/** Whether `expr`, at `at` in `code`, is built from the shared builders: itself, or through the variables it spreads
 * or passes on (`...base`, `args`), each as it was last given a value above. */
function built(code: string, expr: string, at: number, seen = new Set<string>()): boolean {
  if (BUILT.test(expr)) return true
  const names = new Set<string>()
  for (const m of expr.matchAll(/\.\.\.([A-Za-z_$][\w$]*)\b(?!\s*[.(])/g)) names.add(m[1])
  for (const m of expr.matchAll(/[,(]\s*([A-Za-z_$][\w$]*)\s*(?=[,)])/g)) names.add(m[1])
  for (const name of names) {
    if (seen.has(name)) continue
    seen.add(name)
    // The value the variable was last given above this place.
    const gives = [...code.slice(0, at).matchAll(new RegExp(`\\b${name.replace(/\$/g, '\\$')}\\b(?:\\s*:[^=\\n]+)?\\s*=(?![=>])\\s*`, 'g'))]
    const last = gives[gives.length - 1]
    if (!last) continue
    const from = last.index + last[0].length
    const value = /^[[({]/.test(code.slice(from, from + 1)) ? group(code, from) : code.slice(from, code.indexOf('\n', from) < 0 ? code.length : code.indexOf('\n', from))
    if (built(code, value, last.index, seen)) return true
  }
  return false
}

export interface Unbuilt { file: string; line: number; text: string }

/** Every place `source` starts ssh with arguments that do not come from the shared builders. */
export function unbuiltSsh(source: string, file = 'sample.ts'): Unbuilt[] {
  const code = withoutComments(source)
  const found: Unbuilt[] = []
  const flag = (at: number) => {
    const line = code.slice(0, at).split('\n').length
    if (!found.some((f) => f.line === line)) found.push({ file, line, text: source.split('\n')[line - 1].trim() })
  }
  // The program as the head of an argument list or the first argument of a call: ['ssh', …], spawn('ssh', …),
  // runProcess(this.ssh, …), [this.ssh, …].
  const head = new RegExp(`([\\[(])\\s*(?:['"\`](?:[\\w./-]*/)?(?:${PROGRAMS})['"\`]|this\\.(?:mgr\\.)?ssh|(?:opts|o|mgr)\\.ssh)\\s*,`, 'g')
  for (const m of code.matchAll(head)) {
    const whole = group(code, m.index)
    if (!built(code, whole, m.index)) flag(m.index)
  }
  // The program inside a command line for a shell: `ssh -o … host`, "rsync -a …".
  const shell = new RegExp(`['"\`](?:exec\\s+)?(?:${PROGRAMS})\\s+(?:-|\\$\\{)`, 'g')
  for (const m of code.matchAll(shell)) flag(m.index)
  return found
}

describe('no ssh call is built by hand', () => {
  it('in any file of the main process', () => {
    const all = files(MAIN)
    expect(all.length).toBeGreaterThan(50)
    const found = all.flatMap((f) => unbuiltSsh(readFileSync(f, 'utf8'), relative(MAIN, f)))
    expect(found).toEqual([])
  })

  it('and the guard finds the places ssh is started', () => {
    // It would pass on anything if it saw nothing: these are the call sites it must be looking at.
    const seen = (file: string) => {
      const code = withoutComments(readFileSync(join(MAIN, file), 'utf8'))
      return [...code.matchAll(/([[(])\s*(?:['"`]ssh['"`]|this\.(?:mgr\.)?ssh)\s*,/g)].length
    }
    expect(seen('ssh.ts')).toBe(7)
    expect(seen('setup-remote.ts')).toBe(3)
  })

  it.each([
    ['an argument list written out', "spawn('ssh', ['-N', '-o', 'BatchMode=yes', host])"],
    ['one with only Flow\'s key', "const r = await runProcess('ssh', [...identityArgs(), host, 'true'], env)"],
    ['the manager\'s ssh with its own list', "await runProcess(this.ssh, ['-O', 'exit', '-o', `ControlPath=${this.controlPath}`, host], env, '', 5000)"],
    ['the machine\'s ssh with a list made above', "const args = ['-o', 'ControlMaster=no', this.host, command]\nreturn runProcess(this.mgr.ssh, args, env)"],
    ['a list that spreads one made by hand', "const base = ['-o', `ControlPath=${this.path}`]\nconst p = spawn(this.mgr.ssh, ['-N', ...base, this.host], { env })"],
    ['a command line for a terminal', "return [this.ssh, '-tt', host, command]"],
    ['the setup\'s exec', "await super.exec(['ssh', '-o', 'ControlPath=none', this.host, 'true'])"],
    ['a command line for a shell', "execFile('/bin/sh', ['-c', `ssh -o BatchMode=yes ${host} true`])"],
    ['rsync', "await this.local(['rsync', '-a', '-e', 'ssh', src, `${host}:${dst}`])"],
    ['rsync in a shell', "exec(`rsync -a ${src} ${host}:${dst}`)"],
    ['scp', "execFileSync('scp', [file, `${host}:`])"],
    ['ssh by its full path', "spawn('/usr/bin/ssh', [host])"]
  ])('it bites on %s', (_what, sample) => {
    expect(unbuiltSsh(sample)).toHaveLength(1)
  })

  it.each([
    ['the shared builder', "await runProcess(this.ssh, ['-O', 'exit', '-o', `ControlPath=${this.controlPath}`, ...hostArgs(host), host], env, '', 5000)"],
    ['the pipe alone, where no key may be offered', "r = await super.exec(['ssh', '-o', 'PubkeyAuthentication=no', ...linkArgs(this.host), this.host, cmd])"],
    ['the connection\'s own base', "return runProcess(this.mgr.ssh, ['-O', what, '-L', forwardSpec(f), ...this.base(), this.host], env)"],
    ['a list made above from the base', "const args = [...this.base(), '-o', 'ControlMaster=no', this.host, command]\nreturn runProcess(this.mgr.ssh, args, env)"],
    ['a base taken above', "let base: string[]\ntry {\n  base = this.base()\n} catch {\n  return false\n}\nconst r = await runProcess(this.mgr.ssh, ['-O', 'check', ...base, this.host], env)"],
    ['the setup\'s own arguments', "return super.exec(['ssh', ...this.sshArgs(Boolean(o.tty)), command], onText)"],
    ['a terminal\'s command line', 'return [this.ssh, ...(await this.get(host).ttyArgs(command, now))]'],
    ['a comment about ssh', "// runs `ssh -tt <host> 'cd <folder>'` over the machine's connection\nconst kind = 'ssh' as const"],
    ['words about ssh', "throw new Error(`ssh exited with ${code}`)"]
  ])('it lets through %s', (_what, sample) => {
    expect(unbuiltSsh(sample)).toEqual([])
  })

  it('the builders themselves add the pipe', () => {
    const ssh = withoutComments(readFileSync(join(MAIN, 'ssh.ts'), 'utf8'))
    expect(ssh).toMatch(/export function hostArgs\(host: string, home = [^\n]+\): string\[\] \{\s*return \[\.\.\.identityArgs\(home\), \.\.\.linkArgs\(host\)\]\s*\}/)
    expect(ssh).toMatch(/private base\(\): string\[\] \{\s*return \[[^\]]*\.\.\.hostArgs\(this\.host\)\]\s*\}/)
    expect(ssh).toMatch(/async ttyArgs\(command: string, now = false\): Promise<string\[\]> \{\s*if \(now && this\.retry && !this\.closed\) this\.remake\(\)\s*await this\.connected\(\)\s*return \[\.\.\.this\.base\(\),/)
    const setup = withoutComments(readFileSync(join(MAIN, 'setup-remote.ts'), 'utf8'))
    expect(group(setup, setup.indexOf('{', setup.indexOf('private sshArgs(tty: boolean)')))).toContain('...hostArgs(this.host)')
    // Flow's key is offered only together with the pipe: nothing else asks for the key's arguments alone.
    const alone = files(MAIN).flatMap((f) => {
      const code = withoutComments(readFileSync(f, 'utf8'))
      return [...code.matchAll(/\bidentityArgs\(/g)].map((m) => `${relative(MAIN, f)}:${code.slice(0, m.index).split('\n').length}`)
    })
    expect(alone.every((at) => at.startsWith('ssh.ts:'))).toBe(true)
    expect(alone).toHaveLength(2)
  })
})

describe('the program runs only while the app does', () => {
  const index = withoutComments(readFileSync(join(MAIN, 'index.ts'), 'utf8'))
  const handler = (start: string) => group(index, index.indexOf('(', index.indexOf(start)))

  it('is stopped when the app quits', () => {
    expect(index).toMatch(/app\.on\('before-quit', \(\) => link\.stop\(\)\)/)
    expect(index).toMatch(/stopLink = link\.stop\b/)
  })

  it('is stopped before the app restarts itself, which leaves without `before-quit`', () => {
    const restart = handler("ipcMain.handle('app-restart'")
    expect(restart).toContain('app.exit(0)')
    expect(restart.indexOf('stopLink()')).toBeGreaterThan(0)
    expect(restart.indexOf('stopLink()')).toBeLessThan(restart.indexOf('app.exit(0)'))
    const update = handler("ipcMain.handle('update-restart'")
    expect(update.indexOf('stopLink()')).toBeGreaterThan(0)
    expect(update.indexOf('stopLink()')).toBeLessThan(update.indexOf('u.restart()'))
    // The ways the main process leaves at once are these two (the second is the tests' stand-in for an update, which
    // `update-restart` runs): a new one must stop the program too.
    expect([...index.matchAll(/\bapp\.exit\(/g)]).toHaveLength(2)
    expect(index).toMatch(/new FakeUpdater\(fake, \(\) => \(app\.relaunch\(\), app\.exit\(0\)\)/)
    const flows = withoutComments(readFileSync(join(MAIN, 'link-flows.ts'), 'utf8'))
    expect(flows).toMatch(/stop: \(\) => \{\s*flows\.unwatch\(\)\s*void supervisor\.dispose\(\)\s*\}/)
  })

  it('is looked at as soon as the computer wakes, before the connections that go through it', () => {
    const resume = handler("powerMonitor.on('resume'")
    expect(resume.indexOf('link.wake()')).toBeGreaterThan(0)
    expect(resume.indexOf('link.wake()')).toBeLessThan(resume.indexOf('catchUp.resume()'))
  })

  it('is never started with demo data or in a test run, unless the test brought a stand-in', () => {
    expect(index).toMatch(/const linkAllowed = \(\) => !\(demo\(\) \|\| isTestRun\(\)\) \|\| Boolean\(process\.env\.FLOW_APP_LINK\)/)
    expect(index).toMatch(/allowed: linkAllowed\(\)/)
    // Such a run has a folder of its own, never the one under the person's home folder.
    expect(index).toMatch(/if \(\(demo\(\) \|\| isTestRun\(\)\) && !process\.env\.FLOW_APP_LINK_DIR\) process\.env\.FLOW_APP_LINK_DIR = join\(app\.getPath\('userData'\), 'link'\)/)
    const flows = withoutComments(readFileSync(join(MAIN, 'link-flows.ts'), 'utf8'))
    expect(flows).toMatch(/allowed: \(\) => o\.allowed && existsSync\(paths\(\)\.link\)/)
  })

  it('logs nothing a program or a machine said', () => {
    // The app's log gets fixed sentences: no ticket, pasted line, host or program output is put into one.
    for (const file of ['link.ts', 'link-flows.ts']) {
      const code = withoutComments(readFileSync(join(MAIN, file), 'utf8'))
      const logs = [...code.matchAll(/\.log\?\.\(/g)].map((m) => group(code, m.index + m[0].length - 1))
      expect(logs.length).toBeGreaterThan(0)
      for (const l of logs) expect(l).not.toMatch(/ticket|line\b|stderr|stdout|said|\bhost\b|\.detail|secret|token/)
    }
  })
})

describe('what a machine that joins is given', () => {
  const flows = withoutComments(readFileSync(join(MAIN, 'link-flows.ts'), 'utf8'))
  const mains = readdirSync(MAIN, { recursive: true }).map(String).filter((f) => /\.(ts|mts)$/.test(f))

  it('never has the ticket in a command: only the pasted line names it, and a move writes it to its ssh\'s stdin', () => {
    // The pasted line is made in one place, for the person. Nothing else in the main process makes one.
    for (const f of mains) {
      const code = withoutComments(readFileSync(join(MAIN, f), 'utf8'))
      expect([...code.matchAll(/\bjoinCommand\(/g)], f).toHaveLength(f === 'link-flows.ts' ? 1 : 0)
    }
    // The move runs the script alone and hands the ticket over as the input of that ssh.
    expect(flows).toMatch(/const script = joinScript\(assets, this\.o\.baseOverride, 'sudo -n'\)/)
    expect(flows).toMatch(/this\.o\.ssh\.run\(host, script, `\$\{ticket\}\\n`,/)
    // The ticket is put into no other text: no command, no sentence, no log line.
    expect([...flows.matchAll(/\$\{ticket\}/g)]).toHaveLength(1)
    expect(flows).not.toMatch(/shellQuote\(ticket\)|\+ ticket\b|ticket \+/)
  })

  it("is let in with Flow's own key and no other: every confirm names it", () => {
    const confirms = [...flows.matchAll(/op: 'join-confirm'[^}]*\}/g)].map((m) => m[0])
    expect(confirms).toHaveLength(2)
    expect(confirms[0]).toMatch(/ssh_keys: \[await this\.key\(\)\]/)
    expect(confirms[1]).toMatch(/ssh_keys: \[key\]/)
    expect(flows).toMatch(/const key = await this\.key\(\)/)
    // That key comes from the one place that reads Flow's own key file, and is checked to be one ssh-ed25519 line.
    expect(flows).toMatch(/key = \(await this\.o\.flowKey\(\)\)\.trim\(\)/)
    for (const f of mains) {
      if (f === 'link-flows.ts') continue
      expect(withoutComments(readFileSync(join(MAIN, f), 'utf8')), f).not.toMatch(/op: 'join-confirm'/)
    }
    const ssh = withoutComments(readFileSync(join(MAIN, 'ssh.ts'), 'utf8'))
    const reader = ssh.slice(ssh.indexOf('export async function flowPublicKey'), ssh.indexOf('export interface HomeInfo'))
    expect(reader).toContain('const key = flowKeyPath(home)')
    expect(reader).not.toMatch(/id_|DEFAULT_KEYS|authorized_keys/)
  })

  it("makes that key under the app's own data folder with demo data and in a test run, never under the home folder", () => {
    const index = withoutComments(readFileSync(join(MAIN, 'index.ts'), 'utf8'))
    expect(index).toMatch(/flowKey: async \(\) => \(demo\(\) \|\| testRun \? flowPublicKey\(await loginEnv\(\), app\.getPath\('userData'\)\) : flowPublicKey\(await loginEnv\(\)\)\)/)
  })
})
