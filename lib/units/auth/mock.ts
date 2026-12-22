/**
* Copyright © 2019-2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import http from 'http'

import express from 'express'
import cookieSession from 'cookie-session'
import bodyParser from 'body-parser'
import serveStatic from 'serve-static'
// csurf exports the middleware factory directly up to 1.15.0 and as an ESM
// default from 1.16.1 on. Accept both, the declared range allows both.
import * as csurf from '@dr.pogodin/csurf'
var csrf = csurf.default || (csurf as unknown as typeof csurf.default)
import * as basicAuth from 'basic-auth'

import logger from '../../util/logger.js'
import requtil from '../../util/requtil.js'
import jwtutil from '../../util/jwtutil.js'
import pathutil from '../../util/pathutil.js'
import urlutil from '../../util/urlutil.js'
import lifecycle from '../../util/lifecycle.js'
import cookieutil, {type CookieUnitOptions} from '../../util/cookieutil.js'

import dbapi from '../../db/api.js'

interface MockAuthOptions extends CookieUnitOptions {
  port: number
  secret: string
  ssid: string
  appUrl: string
  mock: {
    useBasicAuth?: boolean
    basicAuth: {
      username?: string
      password?: string
    }
  }
}

export default function(options: MockAuthOptions) {
  var log = logger.createLogger('auth-mock')
  var app = express()
  var server = http.createServer(app)

  cookieutil.warnIfInsecureSameSiteNone(options, log)

  lifecycle.observe(function() {
    log.info('Waiting for client connections to end')
    return new Promise<void>(function(resolve) {
      // Fails only if the server is closed already, which is fine here
      server.close(function() {
        resolve()
      })
    })
  })

  // BasicAuth Middleware
  var basicAuthMiddleware = function(
    req: express.Request
  , res: express.Response
  , next: express.NextFunction
  ) {
    function unauthorized(res: express.Response) {
      res.set('WWW-Authenticate', 'Basic realm=Authorization Required')
      return res.sendStatus(401)
    }

    var header = req.headers.authorization
    var user = header ? basicAuth.parse(header) : null

    if (!user || !user.name || !user.pass) {
      return unauthorized(res)
    }

    if (user.name === options.mock.basicAuth.username &&
        user.pass === options.mock.basicAuth.password) {
      return next()
    }
    else {
      return unauthorized(res)
    }
  }

  app.set('view engine', 'pug')
  app.set('views', pathutil.resource('auth/mock/views'))
  app.set('strict routing', true)
  app.set('case sensitive routing', true)
  if (cookieutil.needsProxyTrust(options)) {
    app.set('trust proxy', true)
  }

  app.use(cookieSession(cookieutil.sessionOptions({
    ssid: options.ssid
  , secret: options.secret
  , cookieSameSite: options.cookieSameSite
  , cookieSecure: options.cookieSecure
  })))
  app.use(bodyParser.json())
  app.use(csrf())
  app.use('/static/auth/mock', serveStatic(pathutil.resource('auth/mock')))
  app.use('/static/logo', serveStatic(pathutil.resource('common/logo')))

  app.use(function(req, res, next) {
    res.cookie('XSRF-TOKEN', req.csrfToken(), cookieutil.xsrfCookieOptions(options, req))
    next()
  })

  if (options.mock.useBasicAuth) {
    app.use(basicAuthMiddleware)
  }

  app.disable('x-powered-by')

  app.get('/', function(req, res) {
    res.redirect('/auth/mock/')
  })

  app.get('/auth/contact', function(req, res) {
    dbapi.getRootGroup().then(function(group) {
      res.status(200)
        .json({
          success: true
        , contact: group.owner
        })
    })
    .catch(function(err) {
      log.error('Unexpected error', err.stack)
      res.status(500)
        .json({
          success: false
        , error: 'ServerError'
        })
      })
  })

  app.get('/auth/mock/', function(req, res) {
    res.render('index')
  })

  app.post('/auth/api/v1/mock', requtil.validators.mockLoginValidator, function(
    req: express.Request
  , res: express.Response
  ) {
    var log = logger.createLogger('auth-mock')
    log.setLocalIdentifier(req.ip)
    switch (req.accepts(['json'])) {
      case 'json':
        requtil.validate(req)
          .then(function() {
            return dbapi.checkUserBeforeLogin(req.body)
          })
          .then(function(isValidCredential) {
            if (!isValidCredential) {
              return Promise.reject('InvalidCredentialsError')
            }
            return isValidCredential
          })
          .then(function() {
            log.info('Authenticated "%s"', req.body.email)
            var token = jwtutil.encode({
              payload: {
                email: req.body.email
              , name: req.body.name
              }
            , secret: options.secret
            , header: {
                exp: Date.now() + 24 * 3600 * 1000
              }
            })
            res.status(200)
              .json({
                success: true
              , redirect: urlutil.addParams(options.appUrl, {
                  jwt: token
                })
              })
          })
          .catch(function(err) {
            if (!(err instanceof requtil.ValidationError)) {
              throw err
            }
            res.status(400)
              .json({
                success: false
              , error: 'ValidationError'
              , validationErrors: err.errors
              })
          })
          // Separate, as the handler above can fail too
          .catch(function(err) {
            if (err === 'InvalidCredentialsError') {
              log.warn('Authentication failure for "%s"', req.body.email)
              res.status(400)
                .json({
                  success: false
                , error: 'InvalidCredentialsError'
                })
            }
            else {
              log.error('Unexpected error', err.stack)
              res.status(500)
                .json({
                  success: false
                , error: 'ServerError'
                })
            }
          })
        break
      default:
        res.sendStatus(406)
        break
    }
  })

  server.listen(options.port)
  log.info('Listening on port %d', options.port)
}
