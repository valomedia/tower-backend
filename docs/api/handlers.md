[**tower-backend**](README.md)

***

[tower-backend](README.md) / handlers

# handlers

Lambda HTTP handlers and the Basic-authentication authorizer for the Tower backend.

Dependencies and environment configuration are captured when the module is loaded.

## Variables

### assistanceTokenHandler

> **assistanceTokenHandler**: `Handler`

Request an access token for providing assistance.

Issues an ACS token for the authenticated assistant, creating an identity if none exists.
Unlike end-user tokens, this token has the scope to initiate calls when accepting a request.
It lasts twelve hours because assistants typically stay online across multiple calls.

#### Param

**event**

The event object containing the requestContext, used to associate the request with an identity.

#### Returns

A 200-response with the ACS user id, access token, and expiry time.

***

### authHandler

> **authHandler**: `Handler`

Authorize the request based on Basic authentication and return an API Gateway invocation policy.

The injected authenticator returns the principal or rejects unauthorized requests.

#### Param

**event**

The event object containing the authorization token from the request.

***

### awaitAssistanceHandler

> **awaitAssistanceHandler**: `Handler`

Keep an assistance request active.

Updates the request's time-to-live so it is not cleaned up while the user waits.
Requests that are not kept active are removed to avoid offering disconnected users to assistants.

#### Param

**event**

The event containing the request body with the userId parameter needed for the request.

#### Returns

A 200-response with the zero-based queue position, or 404 if the request was not found.

***

### beginAssistanceHandler

> **beginAssistanceHandler**: `Handler`

Answer an assistance request.

Retrieves the oldest open request and removes it from the queue.

#### Param

**event**

The event object containing the requestContext, used to log which assistant answered the request.

#### Returns

A 200-response with the meeting and request including user details, or 404 if no request is available.

***

### cancelAssistanceHandler

> **cancelAssistanceHandler**: `Handler`

Cancel an assistance request and record its abandonment when found.

Used by the client to clean up the request when the user hangs up while waiting.

#### Param

**event**

The event containing the request body with the userId parameter needed for the request.

#### Returns

200 if the request was successfully deleted, or 404 if it was not found.

***

### createImageDownloadUrlHandler

> **createImageDownloadUrlHandler**: `Handler`

Create a two-hour presigned image download URL for the supplied storage key.

#### Param

**event**

The event object containing the request body with the key parameter needed for the request.

#### Returns

A 200-response with the signed URL and expiration timestamp.

***

### createImageUploadUrlHandler

> **createImageUploadUrlHandler**: `Handler`

Create a five-minute presigned JPEG upload URL with a random storage key.

Allows the end-user app to upload an image.

#### Param

**\_**

Unused Lambda event; this endpoint does not inspect the request.

#### Returns

A 200-response with the new file key, signed URL, and expiration timestamp.

***

### createVouchersHandler

> **createVouchersHandler**: `Handler`

Create an atomic batch of 1–100 vouchers for an authenticated assistant.

The API authorizer protects this endpoint.
Terms are independent of advertised presets; expiration is 1460 fixed days from creation.
Returns codes and their shared expiresOn timestamp, or 400 for invalid terms or quantity.

#### Param

**event**

The event containing the request body with quantity, name, minutes, and validityDays.

***

### endAssistanceHandler

> **endAssistanceHandler**: `Handler`

End an assistance call.

Records when the call ended and whether it should count towards billable usage.
The staff app passes the meeting id returned by /beginAssistance.
Calls are scoped to the authenticated assistant, so one assistant cannot end another's call record.

#### Param

**event**

The event containing the request body with the meeting id and optional nonBillable flag.

#### Returns

A 200-response if the call was ended, or 404 if no matching open call exists.

***

### getUserHandler

> **getUserHandler**: `Handler`

Get user profile information.

No authentication is required; anyone with the userId can retrieve the profile.

#### Param

**event**

The event containing the request body with userId parameter.

#### Returns

A 200-response with the user data, 404 if the user was not found, or 400 if userId is missing.

***

### indexHandler

> **indexHandler**: `Handler`

Return API metadata, voucher presets, and the configured opening-hours schedule.

#### Param

**\_**

Unused Lambda event; this endpoint does not inspect the request.

***

### offerAssistanceHandler

> **offerAssistanceHandler**: `Handler`

Get the oldest unexpired assistance request without removing it from the queue.

Allows assistants to check for an incoming request before answering it.

#### Param

**\_**

Unused Lambda event; this endpoint does not inspect the request.

#### Returns

A 200-response with the assistance request, or an empty object if none is available.

***

### redeemVoucherHandler

> **redeemVoucherHandler**: `Handler`

Redeem an unexpired voucher once for the caller identified by a UUID.

A conditional update atomically stores the username and validity end and resets the TTL.
Each update gets a random RedemptionAttempt ID.
If DynamoDB saves the update but its response is lost, the AWS SDK can resend that same update.
The condition accepts the same attempt ID again, keeping the original username, validity end and TTL.
This only permits SDK retries within this handler invocation:
a separate HTTP request cannot reuse the ID and returns 404 for an already redeemed voucher.
Returns the voucher terms and validUntil, 400 for invalid input,
or 404 for unknown, expired or already redeemed codes, including concurrent attempts.

#### Param

**event**

The event containing the request body with the userId and canonical voucher code.

***

### registerUserHandler

> **registerUserHandler**: `Handler`

Register a new UUID-backed user and ACS identity from an optional HTTP profile payload.

This creates an identity in Azure Communication Services under a username derived from a random UUID
and returns that UUID to the client.
Clients can instead generate their own UUID and use it consistently across requests;
the other endpoints create user identifiers on demand.
Registering ahead of time lets the identity propagate within ACS,
which may improve first-call reliability and reduce ACS errors while establishing the call.

#### Param

**event**

The event containing the optional request body with profile information (name, email, gender).

#### Returns

A 200-response with the userId of the new user or a 400-response if the email is taken.

***

### requestAssistanceHandler

> **requestAssistanceHandler**: `Handler`

Request a new assistance session.

Issues an ACS join token to the requesting user, creating an identity if none exists,
and adds that identity to the queue for an assistant to pick up.

#### Param

**event**

The event containing the request body with the userId parameter needed for the request.

#### Returns

A 200-response with the ACS user id, access token, expiry time, and keepalive interval.

***

### updateUserHandler

> **updateUserHandler**: `Handler`

Replace an existing user's stored profile, checking any supplied email address.

No authentication is required; anyone with the userId can update the profile.
The user must already exist, and any supplied email must not be registered to another user.

#### Param

**event**

The event containing the request body with userId and profile fields to update.

#### Returns

A 200-response on success, 404 if the user was not found, or 400 with validation error details.
