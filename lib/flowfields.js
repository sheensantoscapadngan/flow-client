// Which fields of a page take a password or a one-time code, said in the browser's own snapshots (bin/flow
// test_browser_args passes this file to the Playwright MCP as --init-page, which runs it on every tab the MCP drives).
// A snapshot gives a field's role and name only, and a name can be missing, or in any language; the page itself says it
// with the input's type or autocomplete. The capture of a test (lib/flowreplay.py) reads the marks this adds to the
// snapshot's text, so what is typed into such a field is never kept:
//   - textbox "Hasło" [ref=e6] [type=password]        [autocomplete=one-time-code] likewise
//   - textbox [ref=e7] [type=text]                    a field with no name that is no secret one
// Nothing is changed in the page. Nothing here may fail a snapshot, or hold it up: a field it can't ask stays unmarked.

const FIELD = /^(\s*- ['"]?(?:textbox|searchbox|combobox|spinbutton)( "(?:[^"\\]|\\.)*")?(?: \[[^\]]*\])*? \[ref=(\w+)\])/
const ASK_MS = 1000

/** The mark of a field from what its element says ({type, autocomplete}), '' for a named field that is no secret one. */
function mark(said, named) {
  if (!said) return ''
  if (said.type === 'password') return ' [type=password]'
  const secret = said.autocomplete.split(/\s+/).find((w) => /^(?:current-password|new-password|one-time-code)$/.test(w))
  if (secret) return ` [autocomplete=${secret}]`
  return named ? '' : ' [type=text]'
}

async function marked(page, text) {
  const lines = text.split('\n')
  const late = new Promise((r) => setTimeout(r, ASK_MS).unref())
  await Promise.all(lines.map(async (line, i) => {
    const m = FIELD.exec(line)
    if (!m) return
    const asked = page.locator(`aria-ref=${m[3]}`).evaluate((el) => ({
      type: String(el.type || '').toLowerCase(), autocomplete: String(el.getAttribute('autocomplete') || '').toLowerCase(),
    }), undefined, { timeout: ASK_MS }).catch(() => null)
    lines[i] = m[1] + mark(await Promise.race([asked, late]), !!m[2]) + line.slice(m[1].length)
  }))
  return lines.join('\n')
}

module.exports = async function ({ page }) {
  const snapshot = page.ariaSnapshot
  if (typeof snapshot !== 'function') return // another Playwright: fields are told by their names
  page.ariaSnapshot = async function (...args) {
    const text = await snapshot.apply(this, args)
    try {
      return typeof text === 'string' ? await marked(page, text) : text
    } catch {
      return text
    }
  }
}
module.exports.default = module.exports
module.exports.mark = mark
