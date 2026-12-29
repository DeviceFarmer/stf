/**
* Copyright © 2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

// One-shot AAB to APK conversion: keystore generation, tool lookups and temp file cleanup all have to finish before the next step runs.
/* eslint-disable no-sync */

import cp from 'child_process'
import {randomUUID} from 'crypto'
import fs from 'fs'
import path from 'path'
import {pipeline} from 'stream/promises'

import yauzl from 'yauzl'

import logger from './logger.js'

interface Keystore {
  ksPath: string
  ksKeyAlias: string
  ksPass: string
  ksKeyPass: string
  ksKeyalg: string
  ksValidity: string | number
  ksKeysize: string | number
  ksDname: string
}

interface BundleFile {
  path: string
  isAab?: boolean | undefined
}

interface BundletoolOptions<F extends BundleFile> {
  bundletoolPath: string
  keystore: Keystore
  file: F
}

export default function<F extends BundleFile>(options: BundletoolOptions<F>) {
  return new Promise<typeof options.file>(function(resolve, reject) {
    var log = logger.createLogger('util:bundletool')
    var bundletoolFilePath = options.bundletoolPath
    var bundle = options.file
    var bundlePath = bundle.path
    var keystore = options.keystore

    function checkIfJava() {
      return new Promise<string>(function(resolve, reject) {
        var check = cp.spawn('java', ['-version'])
        var stderrChunks: Buffer[] = []
        check.on('error', function(err) {
            reject(err)
        })
        check.stderr.on('data', function(data: Buffer) {
          stderrChunks = stderrChunks.concat(data)
        })
        check.stderr.on('end', function() {
          var data = Buffer.concat(stderrChunks).toString().split('\n')[0]!
          var regex = new RegExp('(openjdk|java) version')
          var javaVersion = regex.test(data) ? data.split(' ')[2]!.replace(/"/g, '') : false
          if (javaVersion !== false) {
            resolve(javaVersion)
          }
          else {
            reject(new Error('Java not found'))
          }
        })
      })
    }

    function buildApks(outputPath: string) {
      return new Promise<void>(function(resolve, reject) {
        var proc = cp.spawn('java', [
          '-jar'
        , bundletoolFilePath
        , 'build-apks'
        , `--bundle=${bundlePath}`
        , `--output=${outputPath}`
        , `--ks=${keystore.ksPath}`
        , `--ks-pass=pass:${keystore.ksPass}`
        , `--ks-key-alias=${keystore.ksKeyAlias}`
        , `--key-pass=pass:${keystore.ksKeyPass}`
        , '--overwrite'
        , '--mode=universal'
        ])

        proc.on('error', reject)
        proc.on('exit', function(code, signal) {
          if (signal) {
            reject(new Error('Exited with signal ' + signal))
          }
          else if (code === 0) {
            resolve()
          }
          else {
            reject(new Error('Exited with status ' + code))
          }
        })
      })
    }

    function extractApk(apksPath: string, apkPath: string) {
      return new Promise<void>(function(resolve, reject) {
        yauzl.open(apksPath, {lazyEntries: true}, function(err, zipfile) {
          if (err) {
            reject(err)
            return
          }
          zipfile.on('entry', function(entry) {
            if (entry.fileName !== 'universal.apk') {
              zipfile.readEntry()
              return
            }
            zipfile.openReadStream(entry, function(err, readStream) {
              if (err) {
                zipfile.close()
                reject(err)
                return
              }
              pipeline(readStream, fs.createWriteStream(apkPath))
                .finally(() => zipfile.close())
                .then(resolve, reject)
            })
          })
          zipfile.on('error', reject)
          zipfile.on('end', function() {
            reject(new Error('bundletool made no universal.apk'))
          })
          zipfile.readEntry()
        })
      })
    }

    // Conversions can run at the same time, so each one has its own folder. It is next to
    // the bundle, so that the APK can replace the bundle in one step.
    async function convert() {
      var directory = await fs.promises.mkdtemp(bundlePath + '-')
      try {
        var apksPath = path.join(directory, 'bundle.apks')
        var apkPath = path.join(directory, 'universal.apk')
        await buildApks(apksPath)
        await extractApk(apksPath, apkPath)
        await fs.promises.rename(apkPath, bundlePath)
        log.info('AAB -> APK')
      }
      finally {
        await fs.promises.rm(directory, {recursive: true, force: true})
      }
    }

    // A failed keytool can leave an empty file, and another unit may use the same keystore.
    // So the file only gets its name once it is complete.
    function createKeystore() {
      var newPath = `${keystore.ksPath}.${randomUUID()}`
      try {
        var result = cp.spawnSync('keytool', [
          '-genkey'
        , '-noprompt'
        , '-keystore', newPath
        , '-alias', keystore.ksKeyAlias
        , '-keyalg', keystore.ksKeyalg
        , '-keysize', keystore.ksKeysize
        , '-storepass', keystore.ksPass
        , '-keypass', keystore.ksKeyPass
        , '-dname', keystore.ksDname
        , '-validity', keystore.ksValidity
        ] as string[])
        if (result.status === 0) {
          fs.renameSync(newPath, keystore.ksPath)
        }
      }
      finally {
        fs.rmSync(newPath, {force: true})
      }
    }

    if (bundle.isAab === true) {
      log.info('AAB detected')
      checkIfJava()
      .then(function() {
        if (!fs.existsSync(keystore.ksPath)) {
          createKeystore()
        }
      })
      .then(function() {
        if(!fs.existsSync(keystore.ksPath)) {
          throw new Error('Keystore not found')
        }
        if(!fs.existsSync(bundletoolFilePath)) {
          throw new Error('bundletool not found')
        }
        return convert()
      })
      .then(function() {
        resolve(bundle)
      })
      .catch(function(err) {
        reject(err)
      })
    }
    else {
      resolve(bundle)
    }
  })
}
