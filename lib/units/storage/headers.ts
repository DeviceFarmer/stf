import type express from 'express'

// Stored files share the origin with the app, and what is in them is up to the uploader. Opened
// in a tab, they are only shown. The inline styles are those of the browser's own image viewer.
export function showOnly(res: express.Response) {
  res.set('Content-Security-Policy', 'default-src \'none\'; style-src \'unsafe-inline\'; sandbox')
}

export function setFileHeaders(res: express.Response) {
  showOnly(res)
  res.set('X-Content-Type-Options', 'nosniff')
}
