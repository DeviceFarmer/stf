import util from 'util'

import * as ldapts from 'ldapts'

interface InvalidCredentialsError extends Error {
  user: string
}

type InvalidCredentialsErrorCtor = new(user: string) => InvalidCredentialsError

type LdapAttribute = ldapts.Entry[string]

interface LdapEmailFields {
  [attribute: string]: LdapAttribute | undefined
  mail?: LdapAttribute
  email?: LdapAttribute
  userPrincipalName?: LdapAttribute
}

interface LdapOptions {
  url: string
  timeout: number
  bind: {
    dn?: string
    credentials?: string
  }
  search: {
    dn: string
    scope: NonNullable<ldapts.SearchOptions['scope']>
    objectClass: string
    field: string
    filter?: string
  }
}

function InvalidCredentialsError(this: InvalidCredentialsError, user: string) {
  Error.call(this)
  this.message = util.format('Invalid credentials for user "%s"', user)
  this.name = 'InvalidCredentialsError'
  this.user = user
  Error.captureStackTrace(this, InvalidCredentialsError)
}

util.inherits(InvalidCredentialsError, Error)

// The answers of a server that checked the user and turned the login down. Servers use the ones
// after the first for users without a password and for locked or disabled accounts.
const refusals = [
  ldapts.InvalidCredentialsError
, ldapts.InappropriateAuthError
, ldapts.ConstraintViolationError
, ldapts.UnwillingToPerformError
]

// Export
var login = async function(options: LdapOptions, username: string, password: string) {
  function tryFind(client: ldapts.Client) {
    var filter = new ldapts.AndFilter({
          filters: [
            new ldapts.EqualityFilter({
              attribute: 'objectClass'
            , value: options.search.objectClass
            })
          , new ldapts.EqualityFilter({
              attribute: options.search.field
            , value: username
            })
          ]
        })

    if (options.search.filter) {
      filter.filters.push(ldapts.FilterParser.parseString(options.search.filter))
    }

    return client.search(options.search.dn, {
        scope: options.search.scope
      , filter: filter
      })
      .then(function(result) {
        if (!result.searchEntries.length) {
          throw new (InvalidCredentialsError as unknown as InvalidCredentialsErrorCtor)(username)
        }

        return result.searchEntries[0]!
      })
  }

  function tryBind(client: ldapts.Client, user: ldapts.Entry) {
    return client.bind(user.dn, password)
      .then(function() {
        return user
      }, function(err) {
        if (refusals.some(refusal => err instanceof refusal)) {
          throw new (InvalidCredentialsError as unknown as InvalidCredentialsErrorCtor)(username)
        }
        // The server is unreachable, too slow or busy, which says nothing about the password
        throw err
      })
  }

  var client = new ldapts.Client({
    url: options.url
  , timeout: options.timeout
  , connectTimeout: options.timeout
  })

  try {
    if (options.bind.dn) {
      await client.bind(options.bind.dn, options.bind.credentials)
    }

    const user = await tryFind(client)
    return await tryBind(client, user)
  }
  finally {
    // The connection is closed either way, and the outcome of the login is what the caller needs
    await client.unbind().catch(function() {})
  }
}

// Export
var email = function(user: LdapEmailFields) {
  return user.mail || user.email || user.userPrincipalName
}

interface LdapUtil {
  InvalidCredentialsError: InvalidCredentialsErrorCtor
  login: typeof login
  email: typeof email
}

export default {InvalidCredentialsError, login, email} as unknown as LdapUtil
