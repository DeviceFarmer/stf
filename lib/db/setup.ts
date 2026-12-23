import {setTimeout as delay} from 'timers/promises'

import r from 'rethinkdb'

import logger from '../util/logger.js'
import tables from './tables.js'
import type {DbIndexSpec, DbTableSpec} from '../types/stf.js'

type IndexCreate = (...args: unknown[]) => r.Operation<r.CreateResult>

export default function(conn: r.Connection) {
  var log = logger.createLogger('db:setup')

  function alreadyExistsError(err: {msg?: string}) {
    return err.msg && err.msg.indexOf('already exists') !== -1
  }

  function noMasterAvailableError(err: {msg?: string}) {
    return err.msg && err.msg.indexOf('No master available') !== -1
  }

  async function createDatabase() {
    try {
      await r.dbCreate(conn.db!).run(conn)
      log.info('Database "%s" created', conn.db)
    }
    catch (err) {
      if (!alreadyExistsError(err as {msg?: string})) {
        throw err
      }
      log.info('Database "%s" already exists', conn.db)
    }
  }

  async function createIndex(table: string, index: string, options: DbIndexSpec): Promise<void> {
    var args: unknown[] = [index]
    var rTable = r.table(table)

    if (options) {
      if (options.indexFunction) {
        args.push(options.indexFunction)
      }
      if (options.options) {
        args.push(options.options)
      }
    }

    try {
      try {
        await (rTable.indexCreate as IndexCreate).apply(rTable, args).run(conn)
        log.info('Index "%s"."%s" created', table, index)
      }
      catch (err) {
        if (!alreadyExistsError(err as {msg?: string})) {
          throw err
        }
        log.info('Index "%s"."%s" already exists', table, index)
      }
      log.info('Waiting for index "%s"."%s"', table, index)
      await r.table(table).indexWait(index).run(conn)
      log.info('Index "%s"."%s" is ready', table, index)
    }
    catch (err) {
      if (!noMasterAvailableError(err as {msg?: string})) {
        throw err
      }
      await delay(1000)
      return createIndex(table, index, options)
    }
  }

  async function createTable(table: string, options: DbTableSpec): Promise<void> {
    var tableOptions = {
      primaryKey: options.primaryKey
    }
    try {
      await r.tableCreate(table, tableOptions).run(conn)
      log.info('Table "%s" created', table)
    }
    catch (err) {
      if (alreadyExistsError(err as {msg?: string})) {
        log.info('Table "%s" already exists', table)
      }
      else if (noMasterAvailableError(err as {msg?: string})) {
        await delay(1000)
        await createTable(table, options)
      }
      else {
        throw err
      }
    }
    if (options.indexes) {
      await Promise.all(Object.keys(options.indexes).map(function(index) {
        return createIndex(table, index, options.indexes![index]!)
      }))
    }
  }

  return createDatabase()
    .then(function() {
      return Promise.all(Object.keys(tables).map(function(table) {
        return createTable(table, tables[table]!)
      }))
    })
    .then(function() {
      return conn
    })
}
