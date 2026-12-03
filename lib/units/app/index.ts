/**
* Copyright © 2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import {createRequire} from 'module'
import http from 'http'
import url from 'url'
import fs from 'fs'

import express from 'express'
import cookieSession from 'cookie-session'
import bodyParser from 'body-parser'
import serveFavicon from 'serve-favicon'
import serveStatic from 'serve-static'
// csurf exports the middleware factory directly up to 1.15.0 and as an ESM
// default from 1.16.1 on. Accept both, the declared range allows both.
import * as csurf from '@dr.pogodin/csurf'
var csrf = csurf.default || (csurf as unknown as typeof csurf.default)
import compression from 'compression'

import logger from '../../util/logger.js'
import pathutil from '../../util/pathutil.js'
import cookieutil, {type CookieUnitOptions} from '../../util/cookieutil.js'

import adbTunnelStatus from './middleware/adb-tunnel-status.js'
import auth from './middleware/auth.js'
import deviceIconMiddleware from './middleware/device-icons.js'
import browserIconMiddleware from './middleware/browser-icons.js'
import appstoreIconMiddleware from './middleware/appstore-icons.js'
import buildInfo from './middleware/build-info.js'
import entryStatic from './middleware/entry-static.js'

import markdownServe from 'markdown-serve'

var require = createRequire(import.meta.url)
var packageJson = require('../../../package.json')

interface AppOptions extends CookieUnitOptions {
  port: number
  secret: string
  ssid: string
  authUrl: string
  websocketUrl: string
  userProfileUrl?: string
  adbTunnelGatewayUrl?: string
  adbTunnelGatewayToken?: string
}

interface AppState {
  config: {
    websocketUrl: string
    stfVersion: string
    userProfileUrl?: string
    adbTunnelStatusEnabled?: boolean
  }
  user: unknown
}

export default function(options: AppOptions) {
  var log = logger.createLogger('app')
  var app = express()
  var server = http.createServer(app)
  const adbGatewayUrl = options.adbTunnelGatewayUrl ?? process.env.STF_ADB_TUNNEL_GATEWAY_URL
  const adbGatewayToken = options.adbTunnelGatewayToken ?? process.env.STF_ADB_TUNNEL_GATEWAY_TOKEN
  let adbStatus: ReturnType<typeof adbTunnelStatus> | undefined
  if (adbGatewayUrl) {
    if (adbGatewayToken && adbGatewayToken.length <= 4096 - 'Bearer '.length &&
        adbGatewayToken.trim() === adbGatewayToken &&
        /^[A-Za-z0-9._~+/-]+=*$/.test(adbGatewayToken)) {
      adbStatus = adbTunnelStatus(adbGatewayUrl, adbGatewayToken)
    }
    else {
      log.warn('ADB tunnel status disabled. Configure a valid STF_ADB_TUNNEL_GATEWAY_TOKEN.')
    }
  }

  cookieutil.warnIfInsecureSameSiteNone(options, log)

  app.use('/static/wiki', markdownServe.middleware({
    rootDirectory: pathutil.resource('wiki')
  , view: 'docs'
  }))

  app.set('view engine', 'pug')
  app.set('views', pathutil.resource('app/views'))
  app.set('strict routing', true)
  app.set('case sensitive routing', true)
  app.set('trust proxy', true)

  // one-shot startup check for a prebuilt bundle
  // eslint-disable-next-line no-sync
  if (fs.existsSync(pathutil.resource('build'))) {
    log.info('Using pre-built resources')
    app.use(compression())
    // Before the session and auth middleware: the build hash is public, and an expired session
    // must not turn the check into a redirect
    app.get('/app/api/v1/build', buildInfo(pathutil.resource('build/build.json')))
    app.use('/static/app/build/entry', entryStatic(pathutil.resource('build/entry')))
    app.use('/static/app/build', serveStatic(pathutil.resource('build'), {
      maxAge: '10d'
    }))
  }
  else {
    log.info('Using webpack')
    // Keep webpack-related requires here, as our prebuilt package won't
    // have them at all.
    var webpackServerConfig = require('./../../../webpack.config.mts').webpackServer
    app.use('/static/app/build',
      require('./middleware/webpack.js').default(webpackServerConfig))
  }

  app.use('/static/app/data', serveStatic(pathutil.resource('data')))
  app.use('/static/app/status', serveStatic(pathutil.resource('common/status')))
  app.use('/static/app/browsers/icon', browserIconMiddleware())
  app.use('/static/app/browser-icons', browserIconMiddleware())
  app.use('/static/app/appstores/icon', appstoreIconMiddleware())
  app.use('/static/app/devices', deviceIconMiddleware())
  app.use('/static/app', serveStatic(pathutil.resource('app')))

  app.use('/static/logo',
    serveStatic(pathutil.resource('common/logo')))
  app.use(serveFavicon(pathutil.resource('common/logo/exports/favicon.ico')))

  app.use(cookieSession(cookieutil.sessionOptions({
    ssid: options.ssid
  , secret: options.secret
  , httpOnly: false
  , cookieSameSite: options.cookieSameSite
  , cookieSecure: options.cookieSecure
  })))

  app.use(auth({
    secret: options.secret
  , authUrl: options.authUrl
  }))

  if (adbStatus) {
    app.get('/app/api/v1/adb-tunnel/active', adbStatus)
  }

  // This needs to be before the csrf() middleware or we'll get nasty
  // errors in the logs. The dummy endpoint is a hack used to enable
  // autocomplete on some text fields.
  app.all('/app/api/v1/dummy', function(req, res) {
    res.send('OK')
  })

  app.use(bodyParser.json())
  app.use(csrf())

  app.use(function(req, res, next) {
    res.cookie('XSRF-TOKEN', req.csrfToken(), cookieutil.xsrfCookieOptions(options, req))
    next()
  })

  app.disable('x-powered-by')

  app.get('/', function(req, res) {
    res.render('index')
  })

  app.get('/app/api/v1/state.js', function(req, res) {
    var state: AppState = {
      config: {
        websocketUrl: (function() {
          var wsUrl = url.parse(options.websocketUrl, true)
          wsUrl.query.uip = req.ip
          return url.format(wsUrl)
        })()
      , stfVersion: packageJson.version
      }
    , user: req.user
    }

    if (options.userProfileUrl) {
      state.config.userProfileUrl = (function() {
        return options.userProfileUrl
      })()
    }
    if (adbStatus) {
      state.config.adbTunnelStatusEnabled = true
    }

    res.type('application/javascript')
    res.send('var GLOBAL_APPSTATE = ' + JSON.stringify(state))
  })

  server.listen(options.port)
  log.info('Listening on port %d', options.port)
  return server
}
