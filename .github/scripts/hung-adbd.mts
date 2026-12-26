// Asks an emulator whose adbd does not answer what adbd is doing, through the shell
// that android-leg.sh started on the serial console. The emulator option -shell-serial
// puts that console on a local TCP port.
//
// usage: hung-adbd.mts <port>      (prints what it finds, never fails)

import net from 'node:net'

const TIME_LIMIT = 40000

// The last one may itself wait for something that hangs.
const COMMANDS = [
  'uptime; id; getenforce'
, 'getprop | grep -E "adb|usb|debuggable|qemu"'
, 'ps -A -o USER,PID,PPID,S,WCHAN,NAME | grep -v "\\[" | head -n 150'
, 'for t in /proc/$(pidof adbd)/task/*; do echo "== $t"; ' +
    'for f in comm wchan syscall stack; do echo "$f: $(cat $t/$f)"; done; ' +
    'grep -E "State|Sig|ctxt" $t/status; done'
, 'ls -l /proc/$(pidof adbd)/fd'
  // A process that outlives the adbd it came from and still has its pipe to the emulator
  // keeps the next adbd from connecting. Services have a cgroup of their own.
, 'for p in /proc/[0-9]*; do ls -l $p/fd | grep -q goldfish_pipe && ' +
    'echo "$p $(grep -E "PPid|Uid" $p/status | xargs) $(grep acct $p/cgroup)' +
    ' $(xargs -0 < $p/cmdline)"; done'
, 'cat /proc/net/unix | grep -i adb; cat /proc/net/tcp /proc/net/tcp6 | head -n 40'
, 'dmesg | tail -n 150'
, 'logcat -d -t 300 -v threadtime'
, 'debuggerd -b $(pidof adbd)'
]

const socket = net.connect({host: '127.0.0.1', port: Number(process.argv[2])})
let output = ''
let next = 0

function finish(reason: string) {
  // The console is a terminal, with its carriage returns
  process.stdout.write(output.replace(/\r/g, '') + '\n' + reason + '\n')
  process.exit(0)
}

function sendNext() {
  if (next === COMMANDS.length) {
    finish('done')
  }
  // In two pieces, so that the echo of the command does not look like its end
  socket.write(COMMANDS[next] + ' 2>&1; echo "end-""of-' + next + '"\n')
  next++
}

setTimeout(() => finish('gave up after ' + TIME_LIMIT / 1000 + ' s'), TIME_LIMIT)
socket.on('error', err => finish('no console: ' + err.message))
socket.on('close', () => finish('the emulator closed the console'))
socket.on('data', function(chunk) {
  output += chunk.toString()
  if (output.includes('end-of-' + (next - 1))) {
    sendNext()
  }
})
socket.on('connect', function() {
  // Root, and without the line editor, which wraps and repeats long commands
  socket.write('\nsu 0\nset +o emacs +o vi\n')
  sendNext()
})
