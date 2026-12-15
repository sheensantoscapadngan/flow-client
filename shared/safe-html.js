// Text agents and other people wrote (a PR, its comments, a test pass) made safe to put in a page: the Markdown keeps
// its structure (headings, lists, tables, code, details, images, links, diagram blocks) and nothing in it can run.
// flow puts this into each page it writes (walkthrough, follow-up, test report), so it needs nothing from a CDN.
const SAFE_TAGS = new Set(("a abbr b blockquote br caption code col colgroup dd del details div dl dt em figcaption " +
  "figure h1 h2 h3 h4 h5 h6 hr i img input ins kbd li mark ol p pre q s samp small source span strong sub summary " +
  "sup table tbody td tfoot th thead tr u ul video").split(" "));
// Dropped with everything inside them; any other tag not above is dropped but keeps its text.
const DROP_TAGS = new Set(("script style iframe frame frameset object embed applet form button textarea select " +
  "option template noscript noembed noframes xmp plaintext title meta link base svg math portal").split(" "));
const SAFE_ATTRS = {
  "*": ["class", "title", "lang", "dir", "align"],
  a: ["href"], img: ["src", "alt", "width", "height", "loading"], video: ["src", "poster", "controls", "preload",
    "width", "height", "muted", "loop"], source: ["src", "type"], details: ["open"], ol: ["start", "type"],
  li: ["value"], td: ["colspan", "rowspan"], th: ["colspan", "rowspan", "scope"], col: ["span"],
  colgroup: ["span"], input: ["type", "checked", "disabled"],
};
const URL_ATTRS = new Set(["href", "src", "poster"]);

// A link or media address: relative, #anchor, or http(s); an image may also be inline png, jpeg, gif or webp data.
// Anything else (javascript:, data: pages, file:, vbscript:...) gives "".
function safeUrl(url, image) {
  const raw = String(url == null ? "" : url);
  // Browsers ignore these when reading a scheme, so "java\tscript:" is javascript: too.
  const bare = raw.replace(/[\u0000- \u007f-\u009f]/g, "");
  const scheme = bare.match(/^([^\/?#]*?):/);
  if (!scheme) return raw;
  const name = scheme[1].toLowerCase();
  if (name === "http" || name === "https") return raw;
  if (image && name === "data" && /^data:image\/(png|jpeg|gif|webp)[;,]/i.test(bare)) return raw;
  return "";
}

function cleanNode(parent) {
  for (const node of [...parent.childNodes]) {
    if (node.nodeType === 3) continue;
    if (node.nodeType !== 1) { node.remove(); continue; }
    const tag = node.localName;
    if (node.namespaceURI !== "http://www.w3.org/1999/xhtml" || DROP_TAGS.has(tag)) { node.remove(); continue; }
    if (!SAFE_TAGS.has(tag)) {
      cleanNode(node);
      node.replaceWith(...node.childNodes);
      continue;
    }
    const allowed = SAFE_ATTRS["*"].concat(SAFE_ATTRS[tag] || []);
    for (const attr of [...node.attributes]) {
      const name = attr.name.toLowerCase();
      if (!allowed.includes(name) || (URL_ATTRS.has(name) && !safeUrl(attr.value, tag === "img" || name === "poster"))) {
        node.removeAttribute(attr.name);
      }
    }
    // A Markdown task list's box is the only input kept; an image with no safe source is dropped.
    if ((tag === "input" && (node.getAttribute("type") || "").toLowerCase() !== "checkbox") ||
        (tag === "img" && !node.getAttribute("src"))) { node.remove(); continue; }
    if (tag === "input") node.setAttribute("disabled", "");
    cleanNode(node);
  }
}

// `html` (marked's output, or any HTML from text flow did not write) with only SAFE_TAGS and SAFE_ATTRS left. It is
// parsed in a <template>, whose content is inert: no image loads and no handler runs while it is cleaned.
function safeHtml(html) {
  const t = document.createElement("template");
  t.innerHTML = String(html == null ? "" : html);
  cleanNode(t.content);
  return t.innerHTML;
}
