/**
 * FusionAuth LDAP Connector reconcile lambda.
 *
 * Maps LDAP directory attributes onto a FusionAuth user.
 *
 * IMPORTANT: user.id must be a stable, unique UUID. We use OpenLDAP's
 * built-in `entryUUID` operational attribute for this. You MUST add
 * `entryUUID` to the connector's "Requested attributes" list, otherwise
 * LDAP will not return it and FusionAuth will discard the user with:
 *   "Warning, discarding user because it was missing a unique id in the
 *    [user.id] property."
 *
 * The attribute keys below (mail, givenName, sn, uid, entryUUID) must each
 * appear in the connector's "Requested attributes" list.
 */
function reconcile(user, userAttributes) {
  // Some attributes may arrive as single values or arrays depending on the
  // directory. This helper normalizes to a single value.
  var first = function (v) {
    return Array.isArray(v) ? v[0] : v;
  };

  // Required: stable unique id.
  user.id = first(userAttributes.entryUUID);

  user.email = first(userAttributes.mail);
  user.firstName = first(userAttributes.givenName);
  user.lastName = first(userAttributes.sn);
  user.username = first(userAttributes.uid);
  user.active = true;
}
