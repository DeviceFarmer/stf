// node-saml fills profile.email from the email and mail attributes and the mail OID only. Microsoft
// Entra ID sends the email under this claim by default.
export const entraEmailClaim = 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress'

// The only NameID format in which the identity provider vouches for an email address. Others,
// such as unspecified, can carry a username that merely looks like someone else's email.
export const emailNameIdFormat = 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress'

export type EmailSource = 'email' | 'entra' | 'nameID'

// node-saml gives a multi-valued attribute as an array, with empty values as undefined.
function firstString(value: unknown): string | null {
  var found = ([] as unknown[]).concat(value)
    .find(item => typeof item === 'string' && item.trim() !== '')
  return found as string | undefined ?? null
}

export function looksLikeEmail(value: string) {
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)
}

// The user's email from a SAML profile, or null. The email attribute comes first, as it always
// has, so an identity provider that sends one keeps the same user records. The others are only
// tried when it is missing, which used to mean the login was refused: Entra ID's email claim if it
// is an email address (synced directories can hold placeholders), then the NameID if its format is
// emailAddress.
export function profileEmail(
  profile: Record<string, unknown>
): {email: string, source: EmailSource} | null {
  var email = firstString(profile.email)
  if (email) {
    return {email, source: 'email'}
  }
  // The fallbacks are new, so they can trim; the email attribute stays as it always was.
  email = firstString(profile[entraEmailClaim])?.trim() ?? null
  if (email && looksLikeEmail(email)) {
    return {email, source: 'entra'}
  }
  var nameID = firstString(profile.nameID)?.trim() ?? null
  if (nameID && profile.nameIDFormat === emailNameIdFormat && looksLikeEmail(nameID)) {
    return {email: nameID, source: 'nameID'}
  }
  return null
}
