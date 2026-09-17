# Vendored third-party scripts

`qrcode.min.js` — [davidshimjs/qrcodejs](https://github.com/davidshimjs/qrcodejs)
v0.0.2 (MIT), used by the lobby to render the join QR code.

It was previously loaded from jsDelivr. It lives here so the lobby's QR code
still renders on networks that block or throttle CDNs, and so the service worker
can precache it as part of the app shell.

To update: re-download the pinned version from
`https://cdn.jsdelivr.net/npm/davidshimjs-qrcodejs@<version>/qrcode.min.js`.
