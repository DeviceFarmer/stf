import fs from 'fs'
import type {Request, Response} from 'express'

// Serves the hash of the deployed UI build (`build.json`, written by webpack) so open tabs can
// offer a reload after a deploy. Read per request: the file is tiny and a rebuild in place
// replaces it.
export default function buildInfo(file: string) {
  return function(req: Request, res: Response) {
    res.setHeader('Cache-Control', 'no-store')
    fs.readFile(file, 'utf8', function(err, data) {
      let hash: unknown = null
      if (!err) {
        try {
          hash = (JSON.parse(data) as {hash?: unknown} | null)?.hash
        }
        catch {
          hash = null
        }
      }
      if (typeof hash === 'string' && hash) {
        res.json({hash})
      }
      else {
        res.status(404).json({})
      }
    })
  }
}
