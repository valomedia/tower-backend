[**tower-backend**](README.md)

***

[tower-backend](README.md) / handlers

# handlers

Lambda HTTP handlers and the Basic-authentication authorizer for the Tower backend.

Dependencies and environment configuration are captured when the module is loaded.

## Variables

### assistanceTokenHandler

> **assistanceTokenHandler**: `Handler`

Return a twelve-hour ACS calling token for the assistant identified by the HTTP authorizer.

***

### authHandler

> **authHandler**: `Handler`

Validate the request's Basic authorization token and return an API Gateway invocation policy.

***

### awaitAssistanceHandler

> **awaitAssistanceHandler**: `Handler`

Refresh the HTTP caller's queued assistance request and return its zero-based queue position.

***

### beginAssistanceHandler

> **beginAssistanceHandler**: `Handler`

Claim the oldest queued request for the authorized HTTP caller and return its meeting and user details.

***

### cancelAssistanceHandler

> **cancelAssistanceHandler**: `Handler`

Cancel the HTTP caller's queued assistance request and record its abandonment when found.

***

### createImageDownloadUrlHandler

> **createImageDownloadUrlHandler**: `Handler`

Return a two-hour presigned image download URL for the storage key supplied in the HTTP body.

***

### createImageUploadUrlHandler

> **createImageUploadUrlHandler**: `Handler`

Return a five-minute presigned JPEG upload URL, generated storage key, and expiry over HTTP.

***

### createVouchersHandler

> **createVouchersHandler**: `Handler`

Atomically create 1–100 vouchers with HTTP-supplied terms for an authenticated assistant.

***

### endAssistanceHandler

> **endAssistanceHandler**: `Handler`

End the authorized HTTP caller's open meeting and record whether the call is billable.

***

### getUserHandler

> **getUserHandler**: `Handler`

Return a stored user over HTTP to anyone supplying its userId, without additional authentication.

***

### indexHandler

> **indexHandler**: `Handler`

Return HTTP API metadata, advertised voucher presets, and the configured opening-hours schedule.

***

### offerAssistanceHandler

> **offerAssistanceHandler**: `Handler`

Return the oldest unexpired assistance request over HTTP without removing it from the queue.

***

### redeemVoucherHandler

> **redeemVoucherHandler**: `Handler`

Redeem an unexpired voucher once for the HTTP-supplied userId and return its terms and validity end.

***

### registerUserHandler

> **registerUserHandler**: `Handler`

Register a new UUID-backed user and ACS identity from an optional HTTP profile payload.

***

### requestAssistanceHandler

> **requestAssistanceHandler**: `Handler`

Queue the HTTP caller's user for assistance and return an ACS join token and keepalive interval.

***

### updateUserHandler

> **updateUserHandler**: `Handler`

Replace an existing user's stored profile from an HTTP payload, checking any supplied e-mail address.
