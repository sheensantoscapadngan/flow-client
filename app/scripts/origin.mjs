// The repository's origin as the packaged app may carry it (scripts/bundle-engine.mjs): with no password or token
// in it. An http(s) URL loses its whole user part, since a token can be the user name (https://<token>@github.com);
// another URL (ssh://git@host/...) keeps its user name, which cloning there needs, and loses only a password.

/** `url` without credentials; the user part runs to the last `@` before the path. */
export function withoutCredentials(url) {
  const m = /^([a-z][a-z0-9+.-]*:\/\/)([^/]*)@(.*)$/i.exec(url)
  if (!m) return url
  const [, scheme, user, rest] = m
  if (/^(?:[a-z0-9.-]*\+)?(?:https?|ftps?):/i.test(scheme)) return scheme + rest
  const name = user.split(':')[0]
  return scheme + (name ? `${name}@` : '') + rest
}
