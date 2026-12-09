const MAX_BUFFERED = 1024 * 1024
const MAX_IN_FLIGHT = 3

export type H264ViewerIo = {
  send(data: string | Buffer): Promise<void>
  bufferedAmount(): number
  requestKeyframe(): void
}

export type H264FrameKind = 0 | 1 | 2

// Wire format: text `h264 <json>`; binary [kind][Annex B], kind 0 = key,
// 1 = delta, 2 = key after a discontinuity (browser resets its decoder).
export function createH264Viewer(io: H264ViewerIo) {
  let waitingForKey = true
  let inFlight = 0

  function send(data: string | Buffer) {
    inFlight++
    const settled = () => {
      inFlight--
    }
    try {
      io.send(data).then(settled, settled)
    }
    catch {
      settled()
    }
  }

  io.requestKeyframe()

  return {
    header(json: string) {
      waitingForKey = true
      send(`h264 ${json}`)
    }
    , frame(kind: H264FrameKind, data: Buffer) {
      if (waitingForKey && kind === 1) {
        return
      }
      if ((inFlight > 0 && io.bufferedAmount() > MAX_BUFFERED) || inFlight > MAX_IN_FLIGHT) {
        waitingForKey = true
        return
      }
      const sendKind = waitingForKey ? 2 : kind
      waitingForKey = false
      send(Buffer.concat([Buffer.from([sendKind]), data]))
    }
    , reset() {
      waitingForKey = true
    }
  }
}
