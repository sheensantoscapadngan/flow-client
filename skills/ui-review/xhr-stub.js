// In-page stub for endpoints the slot cannot reach (hardware, a gateway that is not running).
// Copy this into the task folder, fill in ROUTES, and paste it into the javascript tool. A full
// page load removes it, so reinstall it after every navigation that reloads the page.
// The app's API client uses XMLHttpRequest (axios), so only XHR is patched.
(() => {
  if (window.__uiStubInstalled) return "already installed";
  window.__uiStubInstalled = true;

  // Each route: [pathname RegExp, (URL) => [status, body]]. Shape bodies exactly like the backend's,
  // and use its real error messages, so the UI renders what users would see.
  const ROUTES = [
    // [/\/api\/v1\/invoices\/[^/]+\/lines$/, (u) =>
    //   u.searchParams.get("sku") === "missing" ? [200, { lines: [] }]
    //     : [200, { lines: [{ lineId: "line-0001", sku: "WIDGET-01", quantity: 3 }] }]],
  ];

  const route = (url) => {
    const u = new URL(url, location.origin);
    const hit = ROUTES.find(([pattern]) => pattern.test(u.pathname));
    return hit ? hit[1](u) : null;
  };

  const open = XMLHttpRequest.prototype.open;
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__url = url;
    return open.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (body) {
    const hit = this.__url && route(this.__url);
    if (!hit) return send.call(this, body);
    const [status, payload] = hit;
    const text = JSON.stringify(payload);
    const def = (k, v) => Object.defineProperty(this, k, { configurable: true, get: () => v });
    setTimeout(() => {
      def("readyState", 4);
      def("status", status);
      def("statusText", status < 400 ? "OK" : "Error");
      def("responseText", text);
      def("response", text);
      def("responseURL", new URL(this.__url, location.origin).href);
      this.getAllResponseHeaders = () => "content-type: application/json\r\n";
      this.onreadystatechange?.();
      this.onloadend?.();
      this.dispatchEvent(new Event("loadend"));
    }, 300);
  };
  return "installed";
})();
