/**
* Copyright © 2026 Matan Baruch <matan.baruch@unity3d.com> - Licensed under the Apache license 2.0
**/

import dbapi from '../../../db/api.js'
import apiutil from '../../../util/apiutil.js'
import metrics from '../../../util/metrics.js'
import type {Response} from 'express'
import type {ApiRequest} from '../../../types/units-api.js'

// Counters are computed on scrape rather than on a timer, so that the returned values are always
// the ones of the very moment the Prometheus server asked for them
function getMetrics(req: ApiRequest, res: Response) {
  // The security handler already enforces the admin tag of the operation, for access tokens and
  // browser sessions alike. This is a second check, in case the tag is ever lost.
  if (req.user.privilege === apiutil.USER) {
    apiutil.respond(res, 403, 'Forbidden: privileged operation (admin)')
    return
  }

  Promise.all([
    dbapi.getDevices()
  , dbapi.getUsers()
  , dbapi.getGroups()
  ])
  .then(function(results) {
    metrics.update(results[0], results[1], results[2])
    return metrics.register.metrics()
  })
  .then(function(body) {
    res.set('Content-Type', metrics.register.contentType)
    res.status(200).send(body)
  })
  .catch(function(err) {
    apiutil.internalError(res, 'Failed to get metrics: ', err.stack)
  })
}

export {
  getMetrics
}
