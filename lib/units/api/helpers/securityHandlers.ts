/**
* Copyright © 2019 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import dbapi from '../../../db/api.js'
import jwtutil from '../../../util/jwtutil.js'
import logger from '../../../util/logger.js'
import apiutil from '../../../util/apiutil.js'
import type {Response} from 'express'
import type {SecurityRequest} from '../../../types/units-api.js'
import {IssuerUnavailableError, TokenRejectedError} from '../trusted-issuers/errors.js'
import {isJwtShaped} from '../trusted-issuers/verifier.js'
import type {TrustedIssuerVerifier, VerifiedToken} from '../trusted-issuers/verifier.js'

var log = logger.createLogger('api:helpers:securityHandlers')

// Specifications: https://tools.ietf.org/html/rfc6750#section-2.1

// A user may only invoke an operation that the swagger spec tags as "admin"
// when they are an administrator, regardless of which authentication path
// (bearer token or browser session) they came in through. This is an
// allowlist (fail closed): any non-admin privilege, including a missing or
// unexpected one, is denied. An operation without tags is not an admin one.
function isAdminForbidden(req: SecurityRequest, user: {privilege?: string}) {
  var tags = req.swagger.operation.definition.tags || []
  return tags.indexOf('admin') > -1 &&
    user.privilege !== apiutil.ADMIN
}

function forbidAdmin(res: Response) {
  return res.status(403).json({
    success: false
  , description: 'Forbidden: privileged operation (admin)'
  })
}

// Operations that a request authenticated with an ID token may not use, whatever the method:
// they read or manage the user's STF access tokens, which would outlive the ID token
// (/user/fullAccessTokens returns each token's id, which is the bearer value). The
// /users/{email}/accessTokens operations are admin-only, so isAdminForbidden covers them.
var ACCESS_TOKEN_PATH = /^\/user\/(accessTokens|fullAccessTokens)(\/|$)/

function isAccessTokenRoute(req: SecurityRequest) {
  return ACCESS_TOKEN_PATH.test(req.swagger.operation.pathObject.path)
}

function badCredentials(res: Response) {
  return res.status(401).json({
    success: false
  , description: 'Bad Credentials'
  })
}

// Authenticates a request with an OIDC ID token from a trusted issuer. Only reached when
// --trusted-issuers-config is set and the bearer value is JWT-shaped. Every refusal is
// logged or counted by the verifier, without the token.
async function idTokenAuth(
  req: SecurityRequest
, res: Response
, next: (err?: unknown) => void
, verifier: TrustedIssuerVerifier
, bearer: string
) {
  let token: VerifiedToken, user
  try {
    token = await verifier.verify(bearer)
  }
  catch (err) {
    if (err instanceof TokenRejectedError) {
      return badCredentials(res)
    }
    if (err instanceof IssuerUnavailableError) {
      res.set('Retry-After', String(err.retryAfter))
      return res.status(503).json({
        success: false
      , description: 'Service Unavailable: the token cannot be checked now; try again later'
      })
    }
    return next(err)
  }

  try {
    user = await dbapi.loadUser(token.email)
  }
  catch (err) {
    log.error('Failed to load user: ', (err as Error).stack)
    return next(err)
  }
  // Tokens only ever act as an existing user, and never as an administrator: some code reads
  // the privilege again from the database by email, so it can't be lowered for the request.
  if (!user) {
    verifier.refused(token, 401, 'unknown_user')
    return badCredentials(res)
  }
  if (user.privilege === apiutil.ADMIN) {
    verifier.refused(token, 401, 'admin_user')
    return badCredentials(res)
  }
  if (isAccessTokenRoute(req)) {
    verifier.refused(token, 403, 'access_token_route')
    return res.status(403).json({
      success: false
    , description: 'Forbidden: access-token routes aren\'t available to ID-token requests'
    })
  }
  if (isAdminForbidden(req, user)) {
    verifier.refused(token, 403, 'admin_operation')
    return forbidAdmin(res)
  }
  req.user = user
  verifier.accepted(token)
  return next()
}

function accessTokenAuth(req: SecurityRequest, res: Response, next: (err?: unknown) => void) {
  if (req.headers.authorization) {
    var authHeader = req.headers.authorization.split(' ')
    var format = authHeader[0]
    var tokenId = authHeader[1]

    if (format !== 'Bearer') {
      return res.status(401).json({
        success: false
      , description: 'Authorization header should be in "Bearer $AUTH_TOKEN" format'
      })
    }

    if (!tokenId) {
      log.error('Bad Access Token Header')
      return res.status(401).json({
        success: false
      , description: 'Bad Credentials'
      })
    }

    // STF's own access tokens are 64 hex characters, never JWT-shaped, so they always take
    // the path below, as does everything when no trusted issuers are configured.
    var verifier = req.options.trustedIssuers
    if (verifier && isJwtShaped(tokenId)) {
      return idTokenAuth(req, res, next, verifier, tokenId).catch(next)
    }

    return dbapi.loadAccessToken(tokenId)
      .then(function(token) {
        if (!token) {
          return res.status(401).json({
            success: false
          , description: 'Bad Credentials'
          })
        }

        var jwt = token.jwt
        var data = jwtutil.decode(jwt, req.options.secret)

        if (!data) {
          return res.status(500).json({
            success: false
          , description: 'Internal Server Error'
          })
        }

        return dbapi.loadUser(data.email)
          .then(function(user) {
            if (user) {
              if (isAdminForbidden(req, user)) {
                return forbidAdmin(res)
              }
              req.user = user
              return next()
            }
            else {
              return res.status(500).json({
                success: false
              , description: 'Internal Server Error'
              })
            }
          })
          .catch(function(err) {
            log.error('Failed to load user: ', err.stack)
            return next(err)
          })
      })
      .catch(function(err) {
        log.error('Failed to load token: ', err.stack)
        return res.status(401).json({
          success: false
        , description: 'Bad Credentials'
        })
      })
  }
  // Request is coming from browser app
  // TODO: Remove this once frontend become stateless
  //       and start sending request without session
  else if (req.session && req.session.jwt) {
    return dbapi.loadUser(req.session.jwt.email)
      .then(function(user) {
        if (user) {
          if (isAdminForbidden(req, user)) {
            return forbidAdmin(res)
          }
          req.user = user
          return next()
        }
        else {
          return res.status(500).json({
            success: false
          , description: 'Internal Server Error'
          })
        }
      })
      .catch(next)
  }
  else {
    return res.status(401).json({
      success: false
    , description: 'Requires Authentication'
    })
  }
}

export {
  accessTokenAuth
}
