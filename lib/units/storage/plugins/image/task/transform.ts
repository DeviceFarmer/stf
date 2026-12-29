import gm from 'gm'
import type {Readable} from 'stream'

interface TransformOptions {
  crop: {width: number, height: number} | null
  gravity: string | null
}

export default function(stream: Readable, options: TransformOptions) {
  return new Promise<Readable>(function(resolve, reject) {
    // Screens are opaque, and GraphicsMagick 1.3.48 garbles the RGBA PNGs iOS devices capture
    var transform = gm(stream).out('+matte')

    // GraphicsMagick would wait for the rest of the image forever. Missing from the types.
    ;(transform as unknown as {options(options: object): void})
      .options({disposers: [{emitter: stream, events: ['error']}]})

    if (options.gravity) {
      transform.gravity(options.gravity)
    }

    if (options.crop) {
      transform.geometry(options.crop.width, options.crop.height, '^')
      transform.crop(options.crop.width, options.crop.height, 0, 0)
    }

    transform.stream(function(err, stdout) {
      if (err) {
        reject(err)
      }
      else {
        resolve(stdout)
      }
    })
  })
}
